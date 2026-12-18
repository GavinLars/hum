import { spawn } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  type ComputedAutoEq,
  type EqBandKey,
  type EqBands,
  computeAutoEqFromMeasurements,
} from "@hum/domain";
import { MediaStreamerError } from "./errors.js";
import { FFMPEG_ALLOWED_INPUT_FORMATS } from "./profile.js";

export const DEFAULT_AUDIO_ANALYSIS_TIMEOUT_MS = 60_000;

const MAX_LINE_BUFFER_CHARS = 4096;
const MAX_ERROR_TAIL_CHARS = 4096;

const AUDIO_ANALYSIS_FILTER_COMPLEX = [
  "[0:a]aresample=48000,asplit=6[a0][a1][a2][a3][a4][a5]",
  "[a0]ebur128=framelog=quiet[o0]",
  "[a1]bandpass=f=60:width_type=o:w=1.5,volumedetect@hz60[o1]",
  "[a2]bandpass=f=230:width_type=o:w=1.5,volumedetect@hz230[o2]",
  "[a3]bandpass=f=910:width_type=o:w=1.5,volumedetect@hz910[o3]",
  "[a4]bandpass=f=3600:width_type=o:w=1.5,volumedetect@hz3600[o4]",
  "[a5]bandpass=f=14000:width_type=o:w=1.5,volumedetect@hz14000[o5]",
].join(";");

const EBUR128_SUMMARY_RE = /\[Parsed_ebur128_[^\]]*\]\s*Summary:/;
const EBUR128_INTEGRATED_RE = /^\s*I:\s*(-?\d+(?:\.\d+)?)\s*LUFS\b/;
const VOLUMEDETECT_MEAN_RE =
  /^\[volumedetect@(hz60|hz230|hz910|hz3600|hz14000)\b[^\]]*\]\s*mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB\b/;

export interface AnalyzeTrackAudioOptions {
  /** FFmpeg executable name or path. Defaults to `"ffmpeg"`. */
  readonly ffmpegPath?: string | undefined;
  /** Maximum milliseconds allowed for FFmpeg analysis. Defaults to 60,000ms. */
  readonly timeoutMs?: number | undefined;
}

export interface TrackAudioAnalysisMeasurement extends ComputedAutoEq {
  readonly bandLevelsDb: EqBands;
}

function isErrnoWithCode(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === code;
}

function isEqBandKey(value: string): value is EqBandKey {
  return (
    value === "hz60" ||
    value === "hz230" ||
    value === "hz910" ||
    value === "hz3600" ||
    value === "hz14000"
  );
}

/**
 * Builds the strict read-only FFmpeg argv array for single-pass EBU R128 loudness and
 * 5-band spectral energy analysis (`-f null -`), sandboxing libavformat to the `file`
 * protocol and the explicit audio demuxer allowlist before `-i`.
 */
export function buildFfmpegAudioAnalysisArgs(inputPath: string): readonly string[] {
  if (!path.isAbsolute(inputPath) || inputPath.includes("\0")) {
    throw new MediaStreamerError(
      "VALIDATION_ERROR",
      `FFmpeg analysis inputPath must be an absolute path: "${inputPath}"`,
    );
  }

  return [
    "-hide_banner",
    "-nostdin",
    "-nostats",
    "-loglevel",
    "info",
    "-protocol_whitelist",
    "file",
    "-format_whitelist",
    FFMPEG_ALLOWED_INPUT_FORMATS.join(","),
    "-i",
    inputPath,
    "-vn",
    "-sn",
    "-dn",
    "-filter_complex",
    AUDIO_ANALYSIS_FILTER_COMPLEX,
    "-map",
    "[o0]",
    "-map",
    "[o1]",
    "-map",
    "[o2]",
    "-map",
    "[o3]",
    "-map",
    "[o4]",
    "-map",
    "[o5]",
    "-f",
    "null",
    "-",
  ];
}

interface StreamingParserState {
  inEbur128Summary: boolean;
  integratedLufs: number | null;
  readonly bandLevels: Partial<Record<EqBandKey, number>>;
  lineRemainder: string;
  errorTail: string;
}

function createParserState(): StreamingParserState {
  return {
    inEbur128Summary: false,
    integratedLufs: null,
    bandLevels: {},
    lineRemainder: "",
    errorTail: "",
  };
}

function appendErrorTail(state: StreamingParserState, text: string): void {
  const combined = state.errorTail + text;
  state.errorTail =
    combined.length > MAX_ERROR_TAIL_CHARS
      ? combined.slice(combined.length - MAX_ERROR_TAIL_CHARS)
      : combined;
}

function consumeStderrLine(state: StreamingParserState, line: string): void {
  if (EBUR128_SUMMARY_RE.test(line)) {
    state.inEbur128Summary = true;
    return;
  }

  if (state.inEbur128Summary) {
    const integratedMatch = EBUR128_INTEGRATED_RE.exec(line);
    if (integratedMatch?.[1] !== undefined) {
      const value = Number.parseFloat(integratedMatch[1]);
      if (Number.isFinite(value)) {
        state.integratedLufs = value;
      }
      state.inEbur128Summary = false;
      return;
    }
  }

  const volumeMatch = VOLUMEDETECT_MEAN_RE.exec(line);
  if (volumeMatch?.[1] !== undefined && volumeMatch[2] !== undefined) {
    const bandKey = volumeMatch[1];
    const value = Number.parseFloat(volumeMatch[2]);
    if (isEqBandKey(bandKey) && Number.isFinite(value)) {
      state.bandLevels[bandKey] = value;
    }
  }
}

function feedStderrChunk(state: StreamingParserState, chunk: string): void {
  appendErrorTail(state, chunk);
  const text = state.lineRemainder + chunk;
  const lines = text.split(/\r?\n/);
  const tail = lines.pop() ?? "";
  state.lineRemainder =
    tail.length > MAX_LINE_BUFFER_CHARS ? tail.slice(tail.length - MAX_LINE_BUFFER_CHARS) : tail;
  for (const line of lines) {
    consumeStderrLine(state, line);
  }
}

function finalizeParserState(state: StreamingParserState): {
  readonly integratedLufs: number;
  readonly bandLevelsDb: EqBands;
} {
  if (state.lineRemainder.length > 0) {
    consumeStderrLine(state, state.lineRemainder);
    state.lineRemainder = "";
  }

  const { hz60, hz230, hz910, hz3600, hz14000 } = state.bandLevels;
  if (
    state.integratedLufs === null ||
    hz60 === undefined ||
    hz230 === undefined ||
    hz910 === undefined ||
    hz3600 === undefined ||
    hz14000 === undefined
  ) {
    const detail = state.errorTail.trim();
    throw new MediaStreamerError(
      "ANALYSIS_FAILED",
      detail.length > 0
        ? `FFmpeg audio analysis did not produce complete loudness and 5-band measurements: ${detail}`
        : "FFmpeg audio analysis did not produce complete loudness and 5-band measurements",
    );
  }

  return {
    integratedLufs: state.integratedLufs,
    bandLevelsDb: {
      hz60,
      hz230,
      hz910,
      hz3600,
      hz14000,
    },
  };
}

function runFfmpegAudioAnalysis(
  ffmpegPath: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<{ readonly integratedLufs: number; readonly bandLevelsDb: EqBands }> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, [...args], {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    });

    const parser = createParserState();
    let settled = false;

    const finish = (
      err?: Error,
      result?: { readonly integratedLufs: number; readonly bandLevelsDb: EqBands },
    ): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (err) {
        reject(err);
      } else if (result) {
        resolve(result);
      }
    };

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(
        new MediaStreamerError(
          "ANALYSIS_FAILED",
          `FFmpeg audio analysis timed out after ${timeoutMs}ms`,
        ),
      );
    }, timeoutMs);

    child.stderr?.on("data", (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      feedStderrChunk(parser, text);
    });

    child.once("error", (err) => {
      finish(
        new MediaStreamerError(
          "ANALYSIS_FAILED",
          `Failed to spawn FFmpeg ("${ffmpegPath}"): ${err.message}`,
          { cause: err },
        ),
      );
    });

    child.once("close", (code, signal) => {
      if (code !== 0) {
        const detail = parser.errorTail.trim();
        const statusDetail = signal ? `signal ${signal}` : `exit code ${String(code)}`;
        finish(
          new MediaStreamerError(
            "ANALYSIS_FAILED",
            detail.length > 0
              ? `FFmpeg audio analysis failed (${statusDetail}): ${detail}`
              : `FFmpeg audio analysis failed (${statusDetail})`,
          ),
        );
        return;
      }

      try {
        const parsed = finalizeParserState(parser);
        finish(undefined, parsed);
      } catch (err) {
        finish(
          err instanceof Error
            ? err
            : new MediaStreamerError(
                "ANALYSIS_FAILED",
                `FFmpeg analysis parse error: ${String(err)}`,
              ),
        );
      }
    });
  });
}

/**
 * Runs a single fast read-only FFmpeg acoustic pass (`-f null -`) on an audio file to measure
 * EBU R128 integrated loudness (LUFS) and 5-band spectral energy (60Hz, 230Hz, 910Hz, 3.6kHz, 14kHz),
 * returning validated loudness normalization preamp and Auto-EQ band offsets.
 *
 * Invariant: never modifies the input audio file on disk.
 */
export async function analyzeTrackAudio(
  filePath: string,
  options?: AnalyzeTrackAudioOptions,
): Promise<TrackAudioAnalysisMeasurement> {
  if (!path.isAbsolute(filePath) || filePath.includes("\0")) {
    throw new MediaStreamerError(
      "VALIDATION_ERROR",
      `Audio analysis filePath must be an absolute path: "${filePath}"`,
    );
  }

  const ffmpegPath = options?.ffmpegPath ?? "ffmpeg";
  if (ffmpegPath.trim().length === 0 || ffmpegPath.includes("\0")) {
    throw new MediaStreamerError("VALIDATION_ERROR", "ffmpegPath must be a non-empty string");
  }

  const timeoutMs = options?.timeoutMs ?? DEFAULT_AUDIO_ANALYSIS_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new MediaStreamerError("VALIDATION_ERROR", "timeoutMs must be a positive safe integer");
  }

  let resolvedPath: string;
  try {
    resolvedPath = await realpath(filePath);
  } catch (err) {
    if (isErrnoWithCode(err, "ENOENT") || isErrnoWithCode(err, "ENOTDIR")) {
      throw new MediaStreamerError(
        "TRACK_FILE_NOT_FOUND",
        `Audio file does not exist: "${filePath}"`,
        { cause: err },
      );
    }
    throw new MediaStreamerError("IO_ERROR", `Failed to access audio file: "${filePath}"`, {
      cause: err,
    });
  }

  let fileStat: Awaited<ReturnType<typeof stat>>;
  try {
    fileStat = await stat(resolvedPath);
  } catch (err) {
    throw new MediaStreamerError("IO_ERROR", `Failed to stat audio file: "${filePath}"`, {
      cause: err,
    });
  }

  if (!fileStat.isFile()) {
    throw new MediaStreamerError(
      "VALIDATION_ERROR",
      `Audio analysis target is not a regular file: "${filePath}"`,
    );
  }

  const args = buildFfmpegAudioAnalysisArgs(resolvedPath);
  const raw = await runFfmpegAudioAnalysis(ffmpegPath, args, timeoutMs);
  const computed = computeAutoEqFromMeasurements({
    integratedLufs: raw.integratedLufs,
    bandLevelsDb: raw.bandLevelsDb,
  });

  return {
    integratedLufs: computed.integratedLufs,
    recommendedPreampDb: computed.recommendedPreampDb,
    autoEqBands: computed.autoEqBands,
    bandLevelsDb: raw.bandLevelsDb,
  };
}
