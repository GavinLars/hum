import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { realpath, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { ArtworkHashSchema } from "@hum/domain";
import { MediaStreamerError } from "./errors.js";
import { assertPathContained } from "./path-containment.js";

export const SQUARE_ARTWORK_SIZE_PX = 512;
export const DEFAULT_SQUARE_ARTWORK_TIMEOUT_MS = 30_000;
const MAX_STDERR_BYTES = 4096;

/**
 * Explicit libavformat image demuxer allowlist passed to FFmpeg via `-format_whitelist`.
 * Prevents playlist/polyglot demuxers (e.g., `concat`, `hls`) from being auto-probed on
 * untrusted files masquerading as artwork images.
 */
export const FFMPEG_ALLOWED_IMAGE_INPUT_FORMATS = [
  "image2",
  "jpeg_pipe",
  "png_pipe",
  "webp_pipe",
] as const;

export interface OpenSquareArtworkInput {
  readonly hash: string;
  readonly sourceFileRealPath: string;
  readonly cacheDirRealPath: string;
}

export interface OpenSquareArtworkResult {
  readonly hash: string;
  readonly mimeType: "image/jpeg";
  readonly sizeBytes: number;
  readonly cacheHit: boolean;
  readonly stream: Readable;
}

interface CompletedSquareArtwork {
  readonly filePath: string;
  readonly sizeBytes: number;
}

export interface SquareArtworkCacheOptions {
  readonly ffmpegPath: string;
  readonly timeoutMs: number;
}

/**
 * Builds the strict FFmpeg argv array to center-crop any image to 1:1 and scale to 512×512 JPEG
 * without shell interpolation, sandboxing libavformat to `file` and an explicit image allowlist.
 */
export function buildFfmpegSquareArtworkArgs(
  inputPath: string,
  outputPath: string,
): readonly string[] {
  if (!path.isAbsolute(inputPath) || inputPath.includes("\0")) {
    throw new MediaStreamerError(
      "VALIDATION_ERROR",
      `FFmpeg inputPath must be an absolute path: "${inputPath}"`,
    );
  }
  if (!path.isAbsolute(outputPath) || outputPath.includes("\0")) {
    throw new MediaStreamerError(
      "VALIDATION_ERROR",
      `FFmpeg outputPath must be an absolute path: "${outputPath}"`,
    );
  }

  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    "-y",
    "-protocol_whitelist",
    "file",
    "-format_whitelist",
    FFMPEG_ALLOWED_IMAGE_INPUT_FORMATS.join(","),
    "-i",
    inputPath,
    "-vf",
    `crop=min(iw\\,ih):min(iw\\,ih),scale=${SQUARE_ARTWORK_SIZE_PX}:${SQUARE_ARTWORK_SIZE_PX},format=yuvj420p`,
    "-frames:v",
    "1",
    "-q:v",
    "2",
    "-f",
    "image2",
    outputPath,
  ];
}

function spawnFfmpegSquareCrop(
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
          `FFmpeg square artwork crop timed out after ${timeoutMs}ms`,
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
            ? `FFmpeg square artwork crop failed (${statusDetail}): ${detail}`
            : `FFmpeg square artwork crop failed (${statusDetail})`,
        ),
      );
    });
  });
}

async function safeUnlink(filePath: string): Promise<void> {
  try {
    await unlink(filePath);
  } catch {
    // Best-effort cleanup of temp cache files.
  }
}

export class SquareArtworkCache {
  private readonly ffmpegPath: string;
  private readonly timeoutMs: number;
  private readonly inFlight = new Map<string, Promise<CompletedSquareArtwork>>();

  constructor(options: SquareArtworkCacheOptions) {
    if (options.ffmpegPath.trim().length === 0 || options.ffmpegPath.includes("\0")) {
      throw new MediaStreamerError("VALIDATION_ERROR", "ffmpegPath must be a non-empty string");
    }
    if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0) {
      throw new MediaStreamerError("VALIDATION_ERROR", "timeoutMs must be a positive safe integer");
    }
    this.ffmpegPath = options.ffmpegPath;
    this.timeoutMs = options.timeoutMs;
  }

  private async tryReadExisting(
    cacheRootRealPath: string,
    finalPath: string,
  ): Promise<CompletedSquareArtwork | null> {
    try {
      const resolvedPath = await realpath(finalPath);
      assertPathContained(cacheRootRealPath, resolvedPath, false);
      const fileStat = await stat(resolvedPath);
      if (!fileStat.isFile() || fileStat.size <= 0) {
        return null;
      }
      return {
        filePath: resolvedPath,
        sizeBytes: fileStat.size,
      };
    } catch (err) {
      if (err instanceof MediaStreamerError && err.code === "PATH_TRAVERSAL") {
        throw err;
      }
      return null;
    }
  }

  async openSquareArtwork(input: OpenSquareArtworkInput): Promise<OpenSquareArtworkResult> {
    const parsedHash = ArtworkHashSchema.safeParse(input.hash);
    if (!parsedHash.success) {
      throw new MediaStreamerError(
        "VALIDATION_ERROR",
        `Invalid artwork hash: ${parsedHash.error.issues.map((i) => i.message).join("; ")}`,
      );
    }
    const hash = parsedHash.data;

    let cacheRootRealPath: string;
    let sourceRealPath: string;
    try {
      cacheRootRealPath = await realpath(input.cacheDirRealPath);
      sourceRealPath = await realpath(input.sourceFileRealPath);
    } catch (err) {
      throw new MediaStreamerError(
        "IO_ERROR",
        `Failed to resolve artwork path: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }

    assertPathContained(cacheRootRealPath, sourceRealPath, false);

    const finalFileName = `${hash}.square.jpg`;
    const finalPath = assertPathContained(
      cacheRootRealPath,
      path.join(cacheRootRealPath, finalFileName),
      false,
    );

    const cached = await this.tryReadExisting(cacheRootRealPath, finalPath);
    if (cached !== null) {
      return {
        hash,
        mimeType: "image/jpeg",
        sizeBytes: cached.sizeBytes,
        cacheHit: true,
        stream: createReadStream(cached.filePath),
      };
    }

    const inFlightKey = `${cacheRootRealPath}:${hash}`;
    const existingJob = this.inFlight.get(inFlightKey);
    if (existingJob !== undefined) {
      const joined = await existingJob;
      return {
        hash,
        mimeType: "image/jpeg",
        sizeBytes: joined.sizeBytes,
        cacheHit: false,
        stream: createReadStream(joined.filePath),
      };
    }

    const jobPromise = (async (): Promise<CompletedSquareArtwork> => {
      const tempFileName = `.${hash}.${randomBytes(6).toString("hex")}.square.tmp.jpg`;
      const tempPath = assertPathContained(
        cacheRootRealPath,
        path.join(cacheRootRealPath, tempFileName),
        false,
      );

      const args = buildFfmpegSquareArtworkArgs(sourceRealPath, tempPath);

      try {
        await spawnFfmpegSquareCrop(this.ffmpegPath, args, this.timeoutMs);

        const tempStat = await stat(tempPath);
        if (!tempStat.isFile() || tempStat.size <= 0) {
          throw new MediaStreamerError(
            "TRANSCODE_FAILED",
            "FFmpeg produced an empty or invalid square artwork output file",
          );
        }

        try {
          await rename(tempPath, finalPath);
        } catch (renameErr) {
          const concurrentHit = await this.tryReadExisting(cacheRootRealPath, finalPath);
          if (concurrentHit !== null) {
            await safeUnlink(tempPath);
            return concurrentHit;
          }
          throw renameErr;
        }

        const verifiedRealPath = await realpath(finalPath);
        assertPathContained(cacheRootRealPath, verifiedRealPath, false);
        const finalStat = await stat(verifiedRealPath);

        return {
          filePath: verifiedRealPath,
          sizeBytes: finalStat.size,
        };
      } catch (err) {
        await safeUnlink(tempPath);
        if (err instanceof MediaStreamerError) {
          throw err;
        }
        throw new MediaStreamerError(
          "TRANSCODE_FAILED",
          `Square artwork cache write failed: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err },
        );
      }
    })();

    this.inFlight.set(inFlightKey, jobPromise);
    try {
      const produced = await jobPromise;
      return {
        hash,
        mimeType: "image/jpeg",
        sizeBytes: produced.sizeBytes,
        cacheHit: false,
        stream: createReadStream(produced.filePath),
      };
    } finally {
      this.inFlight.delete(inFlightKey);
    }
  }
}
