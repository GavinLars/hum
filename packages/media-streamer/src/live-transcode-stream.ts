import { spawn } from "node:child_process";
import path from "node:path";
import { PassThrough, type Readable } from "node:stream";
import { MediaStreamerError } from "./errors.js";
import {
  FFMPEG_ALLOWED_INPUT_FORMATS,
  type TranscodeFormat,
  validateBitrateKbps,
} from "./profile.js";

const MAX_STDERR_BYTES = 4096;

export interface OpenLiveTranscodeStreamOptions {
  readonly ffmpegPath: string;
  readonly sourceFileRealPath: string;
  readonly format: TranscodeFormat;
  readonly bitrateKbps: number;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal | undefined;
  readonly onClose?: (() => void) | undefined;
}

export interface LiveTranscodeStreamHandle {
  readonly stream: Readable;
  readonly contentType: string;
  readonly abort: () => void;
}

export function getLiveTranscodeContentType(format: TranscodeFormat): string {
  switch (format) {
    case "aac":
      return "audio/aac";
    case "mp3":
      return "audio/mpeg";
  }
}

/**
 * Builds the strict shell-free FFmpeg argv array for live progressive streaming to stdout (`pipe:1`),
 * sandboxing libavformat to `-protocol_whitelist file` and the explicit audio `-format_whitelist`.
 */
export function buildFfmpegLiveTranscodeArgs(
  inputPath: string,
  format: TranscodeFormat,
  bitrateKbps: number,
): readonly string[] {
  if (!path.isAbsolute(inputPath) || inputPath.includes("\0")) {
    throw new MediaStreamerError(
      "VALIDATION_ERROR",
      `FFmpeg inputPath must be an absolute path: "${inputPath}"`,
    );
  }
  const safeBitrate = validateBitrateKbps(bitrateKbps, "bitrateKbps");
  const baseArgs = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    "-protocol_whitelist",
    "file",
    "-format_whitelist",
    FFMPEG_ALLOWED_INPUT_FORMATS.join(","),
    "-i",
    inputPath,
    "-vn",
    "-sn",
    "-dn",
    "-threads",
    "0",
  ];

  switch (format) {
    case "aac":
      return [...baseArgs, "-c:a", "aac", "-b:a", `${safeBitrate}k`, "-f", "adts", "pipe:1"];
    case "mp3":
      return [...baseArgs, "-c:a", "libmp3lame", "-b:a", `${safeBitrate}k`, "-f", "mp3", "pipe:1"];
  }
}

/**
 * Spawns FFmpeg to stream progressive ADTS AAC (or MP3) directly to stdout for sub-150ms TTFB.
 *
 * Waits for the first audio chunk before resolving so invalid/polyglot inputs (such as `ffconcat`
 * or `#EXTM3U`) fail closed with `TRANSCODE_FAILED` before HTTP 200 headers are committed,
 * and kills the FFmpeg subprocess promptly when the request aborts or the stream closes.
 */
export function openLiveTranscodeStream(
  options: OpenLiveTranscodeStreamOptions,
): Promise<LiveTranscodeStreamHandle> {
  let closedNotified = false;
  const notifyClosed = (): void => {
    if (closedNotified) {
      return;
    }
    closedNotified = true;
    options.onClose?.();
  };

  if (options.signal?.aborted) {
    notifyClosed();
    return Promise.reject(
      new MediaStreamerError("TRANSCODE_FAILED", "Live transcode aborted before start"),
    );
  }

  let args: readonly string[];
  try {
    args = buildFfmpegLiveTranscodeArgs(
      options.sourceFileRealPath,
      options.format,
      options.bitrateKbps,
    );
  } catch (err) {
    notifyClosed();
    return Promise.reject(err);
  }

  const contentType = getLiveTranscodeContentType(options.format);

  return new Promise<LiveTranscodeStreamHandle>((resolve, reject) => {
    const child = spawn(options.ffmpegPath, [...args], {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const output = new PassThrough();
    let stderrText = "";
    let startupSettled = false;
    let aborted = false;

    const terminateChild = (): void => {
      clearTimeout(timer);
      if (options.signal) {
        options.signal.removeEventListener("abort", onSignalAbort);
      }
      if (child.exitCode === null && child.signalCode === null && !child.killed) {
        try {
          child.kill("SIGKILL");
        } catch {
          // Process may have exited between check and kill.
        }
      }
      child.stdout?.destroy();
      child.stderr?.destroy();
    };

    const abortStream = (): void => {
      aborted = true;
      terminateChild();
      if (!output.destroyed) {
        output.destroy();
      }
      notifyClosed();
    };

    const onSignalAbort = (): void => {
      aborted = true;
      terminateChild();
      if (!startupSettled) {
        startupSettled = true;
        if (!output.destroyed) {
          output.destroy();
        }
        notifyClosed();
        reject(new MediaStreamerError("TRANSCODE_FAILED", "Live transcode aborted by client"));
        return;
      }
      if (!output.destroyed) {
        output.destroy();
      }
      notifyClosed();
    };

    const timer = setTimeout(() => {
      aborted = true;
      terminateChild();
      const timeoutErr = new MediaStreamerError(
        "TRANSCODE_FAILED",
        `Live FFmpeg transcode timed out after ${options.timeoutMs}ms`,
      );
      if (!startupSettled) {
        startupSettled = true;
        if (!output.destroyed) {
          output.destroy();
        }
        notifyClosed();
        reject(timeoutErr);
        return;
      }
      if (!output.destroyed) {
        output.destroy(timeoutErr);
      }
      notifyClosed();
    }, options.timeoutMs);

    if (options.signal) {
      options.signal.addEventListener("abort", onSignalAbort, { once: true });
    }

    // Prevent unhandled stream errors when aborted/destroyed cleanly.
    output.on("error", () => undefined);
    output.once("close", () => {
      if (child.exitCode === null && child.signalCode === null) {
        aborted = true;
        terminateChild();
      }
      notifyClosed();
    });

    child.stderr?.on("data", (chunk: Buffer | string) => {
      if (stderrText.length >= MAX_STDERR_BYTES) {
        return;
      }
      const piece = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      stderrText += piece.slice(0, MAX_STDERR_BYTES - stderrText.length);
    });

    const stdout = child.stdout;
    if (!stdout) {
      terminateChild();
      startupSettled = true;
      notifyClosed();
      reject(new MediaStreamerError("TRANSCODE_FAILED", "FFmpeg stdout pipe is unavailable"));
      return;
    }

    stdout.on("error", () => undefined);
    stdout.on("data", (chunk: Buffer) => {
      if (aborted || chunk.byteLength === 0) {
        return;
      }
      if (!startupSettled) {
        startupSettled = true;
        const canContinue = output.write(chunk);
        if (!canContinue) {
          stdout.pause();
          output.once("drain", () => {
            if (!aborted && !output.destroyed) {
              stdout.resume();
            }
          });
        }
        resolve({
          stream: output,
          contentType,
          abort: abortStream,
        });
        return;
      }
      if (output.destroyed) {
        aborted = true;
        terminateChild();
        return;
      }
      const canContinue = output.write(chunk);
      if (!canContinue) {
        stdout.pause();
        output.once("drain", () => {
          if (!aborted && !output.destroyed) {
            stdout.resume();
          }
        });
      }
    });

    stdout.once("end", () => {
      if (startupSettled && !aborted && !output.destroyed && !output.writableEnded) {
        output.end();
      }
    });

    child.once("error", (err) => {
      clearTimeout(timer);
      if (options.signal) {
        options.signal.removeEventListener("abort", onSignalAbort);
      }
      const wrapped = new MediaStreamerError(
        "TRANSCODE_FAILED",
        `Failed to spawn FFmpeg ("${options.ffmpegPath}"): ${err.message}`,
        { cause: err },
      );
      if (!startupSettled) {
        startupSettled = true;
        if (!output.destroyed) {
          output.destroy();
        }
        notifyClosed();
        reject(wrapped);
        return;
      }
      if (!aborted && !output.destroyed) {
        output.destroy(wrapped);
      }
      notifyClosed();
    });

    child.once("close", (code, signal) => {
      clearTimeout(timer);
      if (options.signal) {
        options.signal.removeEventListener("abort", onSignalAbort);
      }
      if (!startupSettled) {
        startupSettled = true;
        if (!output.destroyed) {
          output.destroy();
        }
        notifyClosed();
        if (aborted) {
          reject(new MediaStreamerError("TRANSCODE_FAILED", "Live transcode aborted"));
          return;
        }
        const detail = stderrText.trim();
        const statusDetail = signal ? `signal ${signal}` : `exit code ${String(code)}`;
        reject(
          new MediaStreamerError(
            "TRANSCODE_FAILED",
            detail.length > 0
              ? `Live FFmpeg transcode failed (${statusDetail}): ${detail}`
              : code === 0
                ? "Live FFmpeg transcode produced an empty audio stream"
                : `Live FFmpeg transcode failed (${statusDetail})`,
          ),
        );
        return;
      }

      if (code !== 0 && !aborted && !output.destroyed) {
        const detail = stderrText.trim();
        const statusDetail = signal ? `signal ${signal}` : `exit code ${String(code)}`;
        output.destroy(
          new MediaStreamerError(
            "TRANSCODE_FAILED",
            detail.length > 0
              ? `Live FFmpeg transcode failed (${statusDetail}): ${detail}`
              : `Live FFmpeg transcode failed (${statusDetail})`,
          ),
        );
      } else if (!output.destroyed && !output.writableEnded) {
        output.end();
      }
      notifyClosed();
    });
  });
}

/**
 * Spawns FFmpeg with explicit `shell: false` to transcode a source file into a destination path
 * on disk (used by `TranscodeCache` for atomic `.tmp` -> rename `+faststart` M4A writes).
 */
export function spawnFfmpegFileTranscode(
  ffmpegPath: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpegPath, [...args], {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    });

    let stderrText = "";
    let settled = false;

    const finish = (err?: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    };

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(
        new MediaStreamerError(
          "TRANSCODE_FAILED",
          `FFmpeg transcode timed out after ${timeoutMs}ms`,
        ),
      );
    }, timeoutMs);

    child.stderr?.on("data", (chunk: Buffer | string) => {
      if (stderrText.length >= MAX_STDERR_BYTES) {
        return;
      }
      const piece = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      stderrText += piece.slice(0, MAX_STDERR_BYTES - stderrText.length);
    });

    child.once("error", (err) => {
      finish(
        new MediaStreamerError(
          "TRANSCODE_FAILED",
          `Failed to spawn FFmpeg ("${ffmpegPath}"): ${err.message}`,
          { cause: err },
        ),
      );
    });

    child.once("close", (code, signal) => {
      if (code === 0) {
        finish();
        return;
      }
      const detail = stderrText.trim();
      const statusDetail = signal ? `signal ${signal}` : `exit code ${String(code)}`;
      finish(
        new MediaStreamerError(
          "TRANSCODE_FAILED",
          detail.length > 0
            ? `FFmpeg transcode failed (${statusDetail}): ${detail}`
            : `FFmpeg transcode failed (${statusDetail})`,
        ),
      );
    });
  });
}
