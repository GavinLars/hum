import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, realpath, rename, stat, utimes } from "node:fs/promises";
import path from "node:path";
import { AudioQualityTierSchema, StreamAudioVariantSchema } from "@hum/domain";
import { MediaStreamerError } from "./errors.js";
import { spawnFfmpegFileTranscode } from "./live-transcode-stream.js";
import { assertPathContained } from "./path-containment.js";
import { buildFfmpegTranscodeArgs, getTranscodeExtension } from "./profile.js";
import {
  type CachedArtifactHit,
  type PrewarmArtifactResult,
  type PrewarmCachedArtifactResult,
  type PrewarmWarmingArtifactResult,
  type TranscodeArtifactRequest,
  type TranscodeArtifactResult,
  type TranscodeCacheOptions,
  type TranscodeCacheStats,
  type TranscodeCacheUsage,
  TranscodeLruIndex,
  safeUnlinkCacheFile,
} from "./transcode-lru-index.js";

export type {
  CachedArtifactHit,
  PrewarmArtifactResult,
  PrewarmCachedArtifactResult,
  PrewarmWarmingArtifactResult,
  TranscodeArtifactRequest,
  TranscodeArtifactResult,
  TranscodeCacheOptions,
  TranscodeCacheStats,
};

export const DEFAULT_MAX_TRANSCODE_CACHE_BYTES = 25 * 1024 * 1024 * 1024; // 25 GiB
export const DEFAULT_TRANSCODE_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_CONCURRENT_PREWARMS = 2;
const DEFAULT_MAX_QUEUED_PREWARMS = 8;
const UTIMES_DEBOUNCE_MS = 60_000;
const CACHE_SCHEMA_VERSION = "v2";

interface CompletedJobResult {
  readonly filePath: string;
  readonly sizeBytes: number;
}

interface ResolvedArtifactTarget {
  readonly cacheRootRealPath: string;
  readonly cacheKey: string;
  readonly ext: "m4a" | "mp3";
  readonly finalFileName: string;
  readonly finalPath: string;
  readonly request: TranscodeArtifactRequest;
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

function validateCacheOptions(options: TranscodeCacheOptions): void {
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
}

export class TranscodeCache {
  private readonly cacheDir: string;
  private readonly ffmpegPath: string;
  private readonly transcodeTimeoutMs: number;
  private readonly lruIndex: TranscodeLruIndex;
  private readonly inFlight = new Map<string, Promise<CompletedJobResult>>();
  private readonly activePrewarms = new Set<Promise<void>>();
  private readonly activePrewarmKeys = new Set<string>();
  private readonly pendingPrewarmQueue: ResolvedArtifactTarget[] = [];
  private readonly pendingPrewarmKeys = new Set<string>();
  private readonly lastUtimesWriteMs = new Map<string, number>();
  private cachedRootRealPath: string | null = null;
  private rootInitPromise: Promise<string> | null = null;
  private totalTranscodeSpawnsCount = 0;

  constructor(options: TranscodeCacheOptions) {
    validateCacheOptions(options);
    this.cacheDir = options.cacheDir;
    this.ffmpegPath = options.ffmpegPath;
    this.transcodeTimeoutMs = options.transcodeTimeoutMs;
    this.lruIndex = new TranscodeLruIndex(options.maxCacheBytes);
  }

  private ensureCacheRoot(): Promise<string> {
    if (this.cachedRootRealPath !== null) {
      return Promise.resolve(this.cachedRootRealPath);
    }
    if (this.rootInitPromise !== null) {
      return this.rootInitPromise;
    }

    const init = (async (): Promise<string> => {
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
        this.cachedRootRealPath = rootRealPath;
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
    })().finally(() => {
      if (this.rootInitPromise === init) {
        this.rootInitPromise = null;
      }
    });

    this.rootInitPromise = init;
    return init;
  }

  private async resolveArtifactTarget(
    request: TranscodeArtifactRequest,
  ): Promise<ResolvedArtifactTarget> {
    const cacheRootRealPath = await this.ensureCacheRoot();
    const cacheKey = computeTranscodeCacheKey(request);
    const ext = getTranscodeExtension(request.format);
    const finalFileName = `${cacheKey}.${ext}`;
    const finalPath = assertPathContained(
      cacheRootRealPath,
      path.join(cacheRootRealPath, finalFileName),
      false,
    );
    return { cacheRootRealPath, cacheKey, ext, finalFileName, finalPath, request };
  }

  private touchCacheEntryFireAndForget(
    fileName: string,
    filePath: string,
    sizeBytes: number,
  ): void {
    const accessMs = this.lruIndex.recordHit(fileName, sizeBytes);
    const prevDiskTouchMs = this.lastUtimesWriteMs.get(fileName) ?? 0;
    if (accessMs - prevDiskTouchMs < UTIMES_DEBOUNCE_MS) {
      return;
    }
    this.lastUtimesWriteMs.set(fileName, accessMs);
    const nowDate = new Date(accessMs);
    // Fire-and-forget mtime refresh for cross-restart LRU ordering; never block HTTP streaming.
    void utimes(filePath, nowDate, nowDate).catch(() => undefined);
  }

  private async tryReadCachedFile(
    cacheRootRealPath: string,
    fileName: string,
    finalPath: string,
  ): Promise<CompletedJobResult | null> {
    try {
      const containedPath = assertPathContained(cacheRootRealPath, finalPath, false);
      const fileStat = await lstat(containedPath);
      if (fileStat.isSymbolicLink()) {
        throw new MediaStreamerError(
          "PATH_TRAVERSAL",
          `Refusing symlink inside TranscodeCache: "${fileName}"`,
        );
      }
      if (!fileStat.isFile() || fileStat.size <= 0) {
        return null;
      }
      this.touchCacheEntryFireAndForget(fileName, containedPath, fileStat.size);
      return { filePath: containedPath, sizeBytes: fileStat.size };
    } catch (err) {
      if (err instanceof MediaStreamerError && err.code === "PATH_TRAVERSAL") {
        throw err;
      }
      this.lruIndex.remove(fileName);
      return null;
    }
  }

  private scheduleAsyncEviction(cacheRootRealPath: string, protectedFileName: string): void {
    this.lruIndex.scheduleEviction(
      cacheRootRealPath,
      protectedFileName,
      this.transcodeTimeoutMs,
      (key) => this.inFlight.has(key),
    );
  }

  getStats(): TranscodeCacheStats {
    const usage = this.lruIndex.getUsage();
    return {
      totalTranscodeSpawns: this.totalTranscodeSpawnsCount,
      inFlightCount: this.inFlight.size,
      readdirScanCount: this.lruIndex.getReaddirScanCount(),
      entryCount: usage.entryCount,
      totalCachedBytes: usage.totalBytes,
      maxCacheBytes: usage.maxCacheBytes,
    };
  }

  private async ensureHydratedIndex(): Promise<void> {
    const cacheRootRealPath = await this.ensureCacheRoot();
    await this.lruIndex.ensureHydrated(cacheRootRealPath, this.transcodeTimeoutMs, (key) =>
      this.inFlight.has(key),
    );
  }

  async getUsage(): Promise<TranscodeCacheUsage> {
    await this.ensureHydratedIndex();
    return this.lruIndex.getUsage();
  }

  async hasCachedEntry(request: TranscodeArtifactRequest): Promise<boolean> {
    await this.ensureHydratedIndex();
    const cacheKey = computeTranscodeCacheKey(request);
    return this.lruIndex.has(`${cacheKey}.${getTranscodeExtension(request.format)}`);
  }

  async tryGetCached(request: TranscodeArtifactRequest): Promise<CachedArtifactHit | null> {
    const target = await this.resolveArtifactTarget(request);
    const cached = await this.tryReadCachedFile(
      target.cacheRootRealPath,
      target.finalFileName,
      target.finalPath,
    );
    if (cached === null) {
      return null;
    }
    return { filePath: cached.filePath, sizeBytes: cached.sizeBytes, cacheKey: target.cacheKey };
  }

  private startOrJoinTranscodeJob(target: ResolvedArtifactTarget): {
    readonly promise: Promise<CompletedJobResult>;
    readonly joinedExisting: boolean;
  } {
    const existingJob = this.inFlight.get(target.cacheKey);
    if (existingJob !== undefined) {
      return { promise: existingJob, joinedExisting: true };
    }

    const jobPromise = (async (): Promise<CompletedJobResult> => {
      const tempFileName = `.${target.cacheKey}.${randomBytes(6).toString("hex")}.tmp.${target.ext}`;
      const tempPath = assertPathContained(
        target.cacheRootRealPath,
        path.join(target.cacheRootRealPath, tempFileName),
        false,
      );
      const args = buildFfmpegTranscodeArgs(
        target.request.sourceFileRealPath,
        tempPath,
        target.request.format,
        target.request.bitrateKbps,
      );

      try {
        const alreadyCached = await this.tryReadCachedFile(
          target.cacheRootRealPath,
          target.finalFileName,
          target.finalPath,
        );
        if (alreadyCached !== null) {
          return alreadyCached;
        }

        this.totalTranscodeSpawnsCount += 1;
        await spawnFfmpegFileTranscode(this.ffmpegPath, args, this.transcodeTimeoutMs);

        const tempStat = await stat(tempPath);
        if (!tempStat.isFile() || tempStat.size <= 0) {
          throw new MediaStreamerError(
            "TRANSCODE_FAILED",
            "FFmpeg produced an empty or invalid transcoded output file",
          );
        }

        try {
          await rename(tempPath, target.finalPath);
        } catch (renameErr) {
          const concurrentHit = await this.tryReadCachedFile(
            target.cacheRootRealPath,
            target.finalFileName,
            target.finalPath,
          );
          if (concurrentHit !== null) {
            await safeUnlinkCacheFile(tempPath);
            return concurrentHit;
          }
          throw renameErr;
        }

        const containedFinal = assertPathContained(
          target.cacheRootRealPath,
          target.finalPath,
          false,
        );
        const finalStat = await lstat(containedFinal);
        if (finalStat.isSymbolicLink() || !finalStat.isFile() || finalStat.size <= 0) {
          throw new MediaStreamerError(
            "PATH_TRAVERSAL",
            `Invalid finalized TranscodeCache artifact: "${target.finalFileName}"`,
          );
        }

        this.lruIndex.recordWrite(target.finalFileName, finalStat.size);
        this.lastUtimesWriteMs.set(target.finalFileName, Date.now());
        this.scheduleAsyncEviction(target.cacheRootRealPath, target.finalFileName);

        return { filePath: containedFinal, sizeBytes: finalStat.size };
      } catch (err) {
        await safeUnlinkCacheFile(tempPath);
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
      if (this.inFlight.get(target.cacheKey) === trackedPromise) {
        this.inFlight.delete(target.cacheKey);
      }
    });
    // Guard against unhandledRejection when a background prewarm triggers a failing transcode.
    trackedPromise.catch(() => undefined);
    this.inFlight.set(target.cacheKey, trackedPromise);
    return { promise: trackedPromise, joinedExisting: false };
  }

  async getOrTranscode(request: TranscodeArtifactRequest): Promise<TranscodeArtifactResult> {
    const target = await this.resolveArtifactTarget(request);
    const cached = await this.tryReadCachedFile(
      target.cacheRootRealPath,
      target.finalFileName,
      target.finalPath,
    );
    if (cached !== null) {
      return {
        filePath: cached.filePath,
        sizeBytes: cached.sizeBytes,
        cacheKey: target.cacheKey,
        cacheHit: true,
      };
    }

    const { promise, joinedExisting } = this.startOrJoinTranscodeJob(target);
    const produced = await promise;
    if (joinedExisting) {
      this.touchCacheEntryFireAndForget(
        target.finalFileName,
        produced.filePath,
        produced.sizeBytes,
      );
    }
    return {
      filePath: produced.filePath,
      sizeBytes: produced.sizeBytes,
      cacheKey: target.cacheKey,
      cacheHit: false,
    };
  }

  private launchBackgroundPrewarm(target: ResolvedArtifactTarget): void {
    this.activePrewarmKeys.add(target.cacheKey);
    const { promise } = this.startOrJoinTranscodeJob(target);
    const task = promise
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        this.activePrewarmKeys.delete(target.cacheKey);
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
      this.launchBackgroundPrewarm(next);
    }
  }

  async prewarm(request: TranscodeArtifactRequest): Promise<PrewarmArtifactResult> {
    const target = await this.resolveArtifactTarget(request);
    const cached = await this.tryReadCachedFile(
      target.cacheRootRealPath,
      target.finalFileName,
      target.finalPath,
    );
    if (cached !== null) {
      return {
        status: "cached",
        cacheKey: target.cacheKey,
        filePath: cached.filePath,
        sizeBytes: cached.sizeBytes,
      };
    }

    if (
      this.inFlight.has(target.cacheKey) ||
      this.activePrewarmKeys.has(target.cacheKey) ||
      this.pendingPrewarmKeys.has(target.cacheKey)
    ) {
      return { status: "warming", cacheKey: target.cacheKey };
    }

    if (this.activePrewarms.size < DEFAULT_MAX_CONCURRENT_PREWARMS) {
      this.launchBackgroundPrewarm(target);
    } else {
      if (this.pendingPrewarmQueue.length >= DEFAULT_MAX_QUEUED_PREWARMS) {
        const dropped = this.pendingPrewarmQueue.shift();
        if (dropped) {
          this.pendingPrewarmKeys.delete(dropped.cacheKey);
        }
      }
      this.pendingPrewarmKeys.add(target.cacheKey);
      this.pendingPrewarmQueue.push(target);
    }

    return { status: "warming", cacheKey: target.cacheKey };
  }

  waitForEviction(): Promise<void> {
    return this.lruIndex.waitForEviction();
  }

  async waitForPrewarms(): Promise<void> {
    while (this.activePrewarms.size > 0) {
      await Promise.allSettled([...this.activePrewarms]);
    }
    await this.lruIndex.waitForEviction();
  }
}
