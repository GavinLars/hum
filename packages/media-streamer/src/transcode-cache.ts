import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import type { Dirent } from "node:fs";
import { mkdir, readdir, realpath, rename, stat, unlink, utimes } from "node:fs/promises";
import path from "node:path";
import {
  type AudioQualityTier,
  AudioQualityTierSchema,
  type StreamAudioVariant,
  StreamAudioVariantSchema,
} from "@hum/domain";
import { MediaStreamerError } from "./errors.js";
import { assertPathContained } from "./path-containment.js";
import {
  type TranscodeFormat,
  buildFfmpegTranscodeArgs,
  getTranscodeExtension,
} from "./profile.js";

export const DEFAULT_MAX_TRANSCODE_CACHE_BYTES = 25 * 1024 * 1024 * 1024; // 25 GiB
export const DEFAULT_TRANSCODE_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_CONCURRENT_PREWARMS = 2;
const DEFAULT_MAX_QUEUED_PREWARMS = 8;

const CACHE_SCHEMA_VERSION = "v2";
const MAX_STDERR_BYTES = 4096;
const COMPLETED_CACHE_FILENAME = /^[0-9a-f]{64}\.(m4a|mp3)$/;
const TEMP_CACHE_FILENAME = /^\.[0-9a-f]{64}\.[0-9a-f]{12}\.tmp\.(m4a|mp3)$/;

export interface TranscodeCacheOptions {
  readonly cacheDir: string;
  readonly maxCacheBytes: number;
  readonly ffmpegPath: string;
  readonly transcodeTimeoutMs: number;
}

export interface TranscodeArtifactRequest {
  readonly trackId: string;
  readonly sourceFileRealPath: string;
  readonly contentHash: string;
  readonly variant: StreamAudioVariant;
  readonly qualityTier: AudioQualityTier;
  readonly sourceSizeBytes: number;
  readonly sourceMtimeMs: number;
  readonly format: TranscodeFormat;
  readonly bitrateKbps: number;
}

export interface TranscodeArtifactResult {
  readonly filePath: string;
  readonly sizeBytes: number;
  readonly cacheKey: string;
  readonly cacheHit: boolean;
}

export interface PrewarmCachedArtifactResult {
  readonly status: "cached";
  readonly cacheKey: string;
  readonly filePath: string;
  readonly sizeBytes: number;
}

export interface PrewarmWarmingArtifactResult {
  readonly status: "warming";
  readonly cacheKey: string;
}

export type PrewarmArtifactResult = PrewarmCachedArtifactResult | PrewarmWarmingArtifactResult;

interface CompletedJobResult {
  readonly filePath: string;
  readonly sizeBytes: number;
}

/**
 * Computes a deterministic SHA-256 cache key scoped by `(trackId, contentHash, variant, qualityTier)`
 * plus source file dimensions and FFmpeg target parameters so `FamilyMode` variants (`original` vs
 * `clean`) and `AudioQualityTier`s (`high` vs `compact`) can never collide on disk.
 */
export function computeTranscodeCacheKey(request: TranscodeArtifactRequest): string {
  if (request.trackId.trim().length === 0 || request.trackId.includes("\0")) {
    throw new MediaStreamerError("VALIDATION_ERROR", "trackId must be a non-empty valid string");
  }
  if (request.contentHash.trim().length === 0 || request.contentHash.includes("\0")) {
    throw new MediaStreamerError(
      "VALIDATION_ERROR",
      "contentHash must be a non-empty valid string",
    );
  }
  const parsedVariant = StreamAudioVariantSchema.safeParse(request.variant);
  if (!parsedVariant.success) {
    throw new MediaStreamerError(
      "VALIDATION_ERROR",
      `Unsupported TranscodeCache variant: "${String(request.variant)}"`,
    );
  }
  const parsedQuality = AudioQualityTierSchema.safeParse(request.qualityTier);
  if (!parsedQuality.success) {
    throw new MediaStreamerError(
      "VALIDATION_ERROR",
      `Unsupported TranscodeCache qualityTier: "${String(request.qualityTier)}"`,
    );
  }

  const payload = JSON.stringify([
    CACHE_SCHEMA_VERSION,
    request.trackId,
    request.contentHash,
    parsedVariant.data,
    parsedQuality.data,
    request.sourceSizeBytes,
    Math.trunc(request.sourceMtimeMs),
    request.format,
    request.bitrateKbps,
  ]);
  return createHash("sha256").update(payload).digest("hex");
}

function spawnFfmpegTranscode(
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

async function safeUnlink(filePath: string): Promise<void> {
  try {
    await unlink(filePath);
  } catch {
    // Best-effort cleanup of temp/evicted cache files.
  }
}

export interface TranscodeCacheStats {
  readonly totalTranscodeSpawns: number;
  readonly inFlightCount: number;
}

export class TranscodeCache {
  private readonly cacheDir: string;
  private readonly maxCacheBytes: number;
  private readonly ffmpegPath: string;
  private readonly transcodeTimeoutMs: number;
  private readonly inFlight = new Map<string, Promise<CompletedJobResult>>();
  private readonly activePrewarms = new Set<Promise<void>>();
  private readonly activePrewarmKeys = new Set<string>();
  private readonly pendingPrewarmQueue: Array<{
    readonly cacheRootRealPath: string;
    readonly cacheKey: string;
    readonly finalFileName: string;
    readonly finalPath: string;
    readonly ext: "m4a" | "mp3";
    readonly request: TranscodeArtifactRequest;
  }> = [];
  private readonly pendingPrewarmKeys = new Set<string>();
  private readonly accessOrderMs = new Map<string, number>();
  private lastAccessClockMs = 0;
  private totalTranscodeSpawnsCount = 0;
  private evictionQueue: Promise<void> = Promise.resolve();

  constructor(options: TranscodeCacheOptions) {
    if (options.cacheDir.trim().length === 0 || options.cacheDir.includes("\0")) {
      throw new MediaStreamerError("VALIDATION_ERROR", "cacheDir must be a non-empty valid path");
    }
    if (!Number.isSafeInteger(options.maxCacheBytes) || options.maxCacheBytes <= 0) {
      throw new MediaStreamerError(
        "VALIDATION_ERROR",
        "maxCacheBytes must be a positive safe integer",
      );
    }
    if (options.ffmpegPath.trim().length === 0 || options.ffmpegPath.includes("\0")) {
      throw new MediaStreamerError("VALIDATION_ERROR", "ffmpegPath must be a non-empty string");
    }
    if (!Number.isSafeInteger(options.transcodeTimeoutMs) || options.transcodeTimeoutMs <= 0) {
      throw new MediaStreamerError(
        "VALIDATION_ERROR",
        "transcodeTimeoutMs must be a positive safe integer",
      );
    }

    this.cacheDir = options.cacheDir;
    this.maxCacheBytes = options.maxCacheBytes;
    this.ffmpegPath = options.ffmpegPath;
    this.transcodeTimeoutMs = options.transcodeTimeoutMs;
  }

  private nextAccessTimestampMs(): number {
    const now = Date.now();
    this.lastAccessClockMs = now > this.lastAccessClockMs ? now : this.lastAccessClockMs + 1;
    return this.lastAccessClockMs;
  }

  private async ensureCacheRoot(): Promise<string> {
    try {
      await mkdir(this.cacheDir, { recursive: true });
      const rootRealPath = await realpath(this.cacheDir);
      const rootStat = await stat(rootRealPath);
      if (!rootStat.isDirectory()) {
        throw new MediaStreamerError(
          "VALIDATION_ERROR",
          `Transcode cacheDir is not a directory: "${rootRealPath}"`,
        );
      }
      return rootRealPath;
    } catch (err) {
      if (err instanceof MediaStreamerError) {
        throw err;
      }
      throw new MediaStreamerError(
        "IO_ERROR",
        `Failed to prepare transcode cache directory "${this.cacheDir}"`,
        { cause: err },
      );
    }
  }

  private async touchCacheEntry(fileName: string, filePath: string): Promise<void> {
    const accessMs = this.nextAccessTimestampMs();
    this.accessOrderMs.set(fileName, accessMs);
    const nowDate = new Date(accessMs);
    try {
      await utimes(filePath, nowDate, nowDate);
    } catch {
      // Best-effort mtime refresh for cross-restart LRU ordering.
    }
  }

  private async tryReadCachedFile(
    cacheRootRealPath: string,
    fileName: string,
    finalPath: string,
  ): Promise<CompletedJobResult | null> {
    try {
      const resolvedPath = await realpath(finalPath);
      assertPathContained(cacheRootRealPath, resolvedPath, false);
      const fileStat = await stat(resolvedPath);
      if (!fileStat.isFile() || fileStat.size <= 0) {
        return null;
      }
      await this.touchCacheEntry(fileName, resolvedPath);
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

  private enqueueEviction(cacheRootRealPath: string, protectedFileName: string): Promise<void> {
    const run = async (): Promise<void> => {
      let entries: Dirent[];
      try {
        entries = await readdir(cacheRootRealPath, { withFileTypes: true });
      } catch {
        return;
      }

      const files: Array<{
        readonly name: string;
        readonly fullPath: string;
        readonly sizeBytes: number;
        readonly effectiveAccessMs: number;
        readonly protectedEntry: boolean;
      }> = [];

      let totalBytes = 0;

      const nowMs = Date.now();
      for (const entry of entries) {
        if (!entry.isFile()) {
          continue;
        }
        if (TEMP_CACHE_FILENAME.test(entry.name)) {
          const tempKeyPrefix = entry.name.slice(1, 65);
          if (this.inFlight.has(tempKeyPrefix)) {
            continue;
          }
          const tempFullPath = assertPathContained(
            cacheRootRealPath,
            path.join(cacheRootRealPath, entry.name),
            false,
          );
          try {
            const tempStat = await stat(tempFullPath);
            if (tempStat.isFile() && nowMs - tempStat.mtimeMs > this.transcodeTimeoutMs) {
              await safeUnlink(tempFullPath);
            }
          } catch {
            // File may have been renamed or removed concurrently.
          }
          continue;
        }
        if (!COMPLETED_CACHE_FILENAME.test(entry.name)) {
          continue;
        }
        const fullPath = assertPathContained(
          cacheRootRealPath,
          path.join(cacheRootRealPath, entry.name),
          false,
        );
        let fileStat: Awaited<ReturnType<typeof stat>>;
        try {
          fileStat = await stat(fullPath);
        } catch {
          continue;
        }
        if (!fileStat.isFile()) {
          continue;
        }

        const keyPrefix = entry.name.slice(0, 64);
        const isProtected = entry.name === protectedFileName || this.inFlight.has(keyPrefix);
        totalBytes += fileStat.size;
        files.push({
          name: entry.name,
          fullPath,
          sizeBytes: fileStat.size,
          effectiveAccessMs: this.accessOrderMs.get(entry.name) ?? fileStat.mtimeMs,
          protectedEntry: isProtected,
        });
      }

      if (totalBytes <= this.maxCacheBytes) {
        return;
      }

      const evictable = files
        .filter((file) => !file.protectedEntry)
        .sort((a, b) => a.effectiveAccessMs - b.effectiveAccessMs);

      for (const candidate of evictable) {
        if (totalBytes <= this.maxCacheBytes) {
          break;
        }
        try {
          await unlink(candidate.fullPath);
          totalBytes -= candidate.sizeBytes;
          this.accessOrderMs.delete(candidate.name);
        } catch {
          // File may be open for reading (e.g., on Windows) or already deleted; skip cleanly.
        }
      }
    };

    const next = this.evictionQueue.then(run, run);
    this.evictionQueue = next;
    return next;
  }

  getStats(): TranscodeCacheStats {
    return {
      totalTranscodeSpawns: this.totalTranscodeSpawnsCount,
      inFlightCount: this.inFlight.size,
    };
  }

  private startOrJoinTranscodeJob(
    cacheRootRealPath: string,
    cacheKey: string,
    finalFileName: string,
    finalPath: string,
    ext: "m4a" | "mp3",
    request: TranscodeArtifactRequest,
  ): { readonly promise: Promise<CompletedJobResult>; readonly joinedExisting: boolean } {
    const existingJob = this.inFlight.get(cacheKey);
    if (existingJob !== undefined) {
      return { promise: existingJob, joinedExisting: true };
    }

    const jobPromise = (async (): Promise<CompletedJobResult> => {
      const tempFileName = `.${cacheKey}.${randomBytes(6).toString("hex")}.tmp.${ext}`;
      const tempPath = assertPathContained(
        cacheRootRealPath,
        path.join(cacheRootRealPath, tempFileName),
        false,
      );

      const args = buildFfmpegTranscodeArgs(
        request.sourceFileRealPath,
        tempPath,
        request.format,
        request.bitrateKbps,
      );

      try {
        // Re-check disk cache right before spawning FFmpeg so queued prewarm jobs never
        // re-transcode an artifact that was already materialized while waiting in line.
        const alreadyCached = await this.tryReadCachedFile(
          cacheRootRealPath,
          finalFileName,
          finalPath,
        );
        if (alreadyCached !== null) {
          return alreadyCached;
        }

        this.totalTranscodeSpawnsCount += 1;
        await spawnFfmpegTranscode(this.ffmpegPath, args, this.transcodeTimeoutMs);

        const tempStat = await stat(tempPath);
        if (!tempStat.isFile() || tempStat.size <= 0) {
          throw new MediaStreamerError(
            "TRANSCODE_FAILED",
            "FFmpeg produced an empty or invalid transcoded output file",
          );
        }

        try {
          await rename(tempPath, finalPath);
        } catch (renameErr) {
          // Another process may have concurrently written the same deterministic cache artifact.
          const concurrentHit = await this.tryReadCachedFile(
            cacheRootRealPath,
            finalFileName,
            finalPath,
          );
          if (concurrentHit !== null) {
            await safeUnlink(tempPath);
            return concurrentHit;
          }
          throw renameErr;
        }

        const verifiedRealPath = await realpath(finalPath);
        assertPathContained(cacheRootRealPath, verifiedRealPath, false);
        const finalStat = await stat(verifiedRealPath);

        await this.touchCacheEntry(finalFileName, verifiedRealPath);
        await this.enqueueEviction(cacheRootRealPath, finalFileName);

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
          `Transcode cache write failed: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err },
        );
      }
    })();

    const trackedPromise = jobPromise.finally(() => {
      if (this.inFlight.get(cacheKey) === trackedPromise) {
        this.inFlight.delete(cacheKey);
      }
    });
    // Guard against unhandledRejection when a background prewarm triggers a failing transcode.
    trackedPromise.catch(() => undefined);
    this.inFlight.set(cacheKey, trackedPromise);
    return { promise: trackedPromise, joinedExisting: false };
  }

  async getOrTranscode(request: TranscodeArtifactRequest): Promise<TranscodeArtifactResult> {
    const cacheRootRealPath = await this.ensureCacheRoot();
    const cacheKey = computeTranscodeCacheKey(request);
    const ext = getTranscodeExtension(request.format);
    const finalFileName = `${cacheKey}.${ext}`;
    const finalPath = assertPathContained(
      cacheRootRealPath,
      path.join(cacheRootRealPath, finalFileName),
      false,
    );

    const cached = await this.tryReadCachedFile(cacheRootRealPath, finalFileName, finalPath);
    if (cached !== null) {
      return {
        filePath: cached.filePath,
        sizeBytes: cached.sizeBytes,
        cacheKey,
        cacheHit: true,
      };
    }

    const { promise, joinedExisting } = this.startOrJoinTranscodeJob(
      cacheRootRealPath,
      cacheKey,
      finalFileName,
      finalPath,
      ext,
      request,
    );
    const produced = await promise;
    if (joinedExisting) {
      await this.touchCacheEntry(finalFileName, produced.filePath);
    }
    return {
      filePath: produced.filePath,
      sizeBytes: produced.sizeBytes,
      cacheKey,
      cacheHit: false,
    };
  }

  private launchBackgroundPrewarm(
    cacheRootRealPath: string,
    cacheKey: string,
    finalFileName: string,
    finalPath: string,
    ext: "m4a" | "mp3",
    request: TranscodeArtifactRequest,
  ): void {
    this.activePrewarmKeys.add(cacheKey);
    const { promise } = this.startOrJoinTranscodeJob(
      cacheRootRealPath,
      cacheKey,
      finalFileName,
      finalPath,
      ext,
      request,
    );
    const task = promise
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        this.activePrewarmKeys.delete(cacheKey);
        this.activePrewarms.delete(task);
        this.pumpPrewarmQueue();
      });
    this.activePrewarms.add(task);
  }

  private pumpPrewarmQueue(): void {
    while (
      this.activePrewarms.size < DEFAULT_MAX_CONCURRENT_PREWARMS &&
      this.pendingPrewarmQueue.length > 0
    ) {
      const next = this.pendingPrewarmQueue.shift();
      if (!next) {
        break;
      }
      this.pendingPrewarmKeys.delete(next.cacheKey);
      if (this.inFlight.has(next.cacheKey) || this.activePrewarmKeys.has(next.cacheKey)) {
        continue;
      }
      this.launchBackgroundPrewarm(
        next.cacheRootRealPath,
        next.cacheKey,
        next.finalFileName,
        next.finalPath,
        next.ext,
        next.request,
      );
    }
  }

  async prewarm(request: TranscodeArtifactRequest): Promise<PrewarmArtifactResult> {
    const cacheRootRealPath = await this.ensureCacheRoot();
    const cacheKey = computeTranscodeCacheKey(request);
    const ext = getTranscodeExtension(request.format);
    const finalFileName = `${cacheKey}.${ext}`;
    const finalPath = assertPathContained(
      cacheRootRealPath,
      path.join(cacheRootRealPath, finalFileName),
      false,
    );

    const cached = await this.tryReadCachedFile(cacheRootRealPath, finalFileName, finalPath);
    if (cached !== null) {
      return {
        status: "cached",
        cacheKey,
        filePath: cached.filePath,
        sizeBytes: cached.sizeBytes,
      };
    }

    if (
      this.inFlight.has(cacheKey) ||
      this.activePrewarmKeys.has(cacheKey) ||
      this.pendingPrewarmKeys.has(cacheKey)
    ) {
      return {
        status: "warming",
        cacheKey,
      };
    }

    if (this.activePrewarms.size < DEFAULT_MAX_CONCURRENT_PREWARMS) {
      this.launchBackgroundPrewarm(
        cacheRootRealPath,
        cacheKey,
        finalFileName,
        finalPath,
        ext,
        request,
      );
    } else {
      if (this.pendingPrewarmQueue.length >= DEFAULT_MAX_QUEUED_PREWARMS) {
        const dropped = this.pendingPrewarmQueue.shift();
        if (dropped) {
          this.pendingPrewarmKeys.delete(dropped.cacheKey);
        }
      }
      this.pendingPrewarmKeys.add(cacheKey);
      this.pendingPrewarmQueue.push({
        cacheRootRealPath,
        cacheKey,
        finalFileName,
        finalPath,
        ext,
        request,
      });
    }

    return {
      status: "warming",
      cacheKey,
    };
  }

  async waitForPrewarms(): Promise<void> {
    while (this.activePrewarms.size > 0) {
      await Promise.allSettled([...this.activePrewarms]);
    }
  }
}
