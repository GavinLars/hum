import type { Dirent } from "node:fs";
import { readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import type { AudioQualityTier, StreamAudioVariant } from "@hum/domain";
import { assertPathContained } from "./path-containment.js";
import type { TranscodeFormat } from "./profile.js";

export const COMPLETED_CACHE_FILENAME = /^[0-9a-f]{64}\.(m4a|mp3)$/;
export const TEMP_CACHE_FILENAME = /^\.[0-9a-f]{64}\.[0-9a-f]{12}\.tmp\.(m4a|mp3)$/;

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

export interface CachedArtifactHit {
  readonly filePath: string;
  readonly sizeBytes: number;
  readonly cacheKey: string;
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

export interface TranscodeCacheStats {
  readonly totalTranscodeSpawns: number;
  readonly inFlightCount: number;
  readonly readdirScanCount: number;
  readonly entryCount: number;
  readonly totalCachedBytes: number;
  readonly maxCacheBytes: number;
}

export interface TranscodeLruEntry {
  readonly sizeBytes: number;
  readonly accessMs: number;
}

export interface TranscodeCacheUsage {
  readonly entryCount: number;
  readonly totalBytes: number;
  readonly maxCacheBytes: number;
}

export async function safeUnlinkCacheFile(filePath: string): Promise<void> {
  try {
    await unlink(filePath);
  } catch {
    // Best-effort cleanup of stale temp or evicted cache files.
  }
}

/**
 * In-memory LRU index for `TranscodeCache` artifacts.
 *
 * Hydrates lazily at most once per process lifetime (cleaning stale `.tmp` files)
 * and runs eviction asynchronously off the HTTP/playback critical path so cache hits
 * never trigger blocking `readdir`/`stat` scans.
 */
export class TranscodeLruIndex {
  private readonly maxCacheBytes: number;
  private readonly entries = new Map<string, TranscodeLruEntry>();
  private totalBytes = 0;
  private lastAccessClockMs = 0;
  private hydrated = false;
  private hydratePromise: Promise<void> | null = null;
  private evictionQueue: Promise<void> = Promise.resolve();
  private readdirScanCount = 0;

  constructor(maxCacheBytes: number) {
    this.maxCacheBytes = maxCacheBytes;
  }

  nextAccessTimestampMs(): number {
    const now = Date.now();
    this.lastAccessClockMs = now > this.lastAccessClockMs ? now : this.lastAccessClockMs + 1;
    return this.lastAccessClockMs;
  }

  has(fileName: string): boolean {
    return this.entries.has(fileName);
  }

  get(fileName: string): TranscodeLruEntry | undefined {
    return this.entries.get(fileName);
  }

  getUsage(): TranscodeCacheUsage {
    return {
      entryCount: this.entries.size,
      totalBytes: this.totalBytes,
      maxCacheBytes: this.maxCacheBytes,
    };
  }

  getReaddirScanCount(): number {
    return this.readdirScanCount;
  }

  recordHit(fileName: string, sizeBytes: number): number {
    const accessMs = this.nextAccessTimestampMs();
    const existing = this.entries.get(fileName);
    if (existing !== undefined) {
      this.totalBytes = Math.max(0, this.totalBytes + (sizeBytes - existing.sizeBytes));
    } else {
      this.totalBytes += sizeBytes;
    }
    this.entries.set(fileName, { sizeBytes, accessMs });
    return accessMs;
  }

  recordWrite(fileName: string, sizeBytes: number): number {
    return this.recordHit(fileName, sizeBytes);
  }

  remove(fileName: string): void {
    const existing = this.entries.get(fileName);
    if (existing === undefined) {
      return;
    }
    this.entries.delete(fileName);
    this.totalBytes = Math.max(0, this.totalBytes - existing.sizeBytes);
  }

  ensureHydrated(
    cacheRootRealPath: string,
    transcodeTimeoutMs: number,
    isKeyInFlight: (key: string) => boolean,
  ): Promise<void> {
    if (this.hydrated) {
      return Promise.resolve();
    }
    if (this.hydratePromise !== null) {
      return this.hydratePromise;
    }

    const work = (async (): Promise<void> => {
      let dirEntries: Dirent[];
      try {
        this.readdirScanCount += 1;
        dirEntries = await readdir(cacheRootRealPath, { withFileTypes: true });
      } catch {
        return;
      }

      const nowMs = Date.now();
      for (const entry of dirEntries) {
        if (!entry.isFile()) {
          continue;
        }
        if (TEMP_CACHE_FILENAME.test(entry.name)) {
          const tempKeyPrefix = entry.name.slice(1, 65);
          if (isKeyInFlight(tempKeyPrefix)) {
            continue;
          }
          const tempFullPath = assertPathContained(
            cacheRootRealPath,
            path.join(cacheRootRealPath, entry.name),
            false,
          );
          try {
            const tempStat = await stat(tempFullPath);
            if (tempStat.isFile() && nowMs - tempStat.mtimeMs > transcodeTimeoutMs) {
              await safeUnlinkCacheFile(tempFullPath);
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
        if (!fileStat.isFile() || fileStat.size <= 0) {
          continue;
        }

        const existing = this.entries.get(entry.name);
        if (existing !== undefined) {
          // Preserve fresher in-memory access time and reconcile byte delta without double-counting.
          this.totalBytes = Math.max(0, this.totalBytes + (fileStat.size - existing.sizeBytes));
          this.entries.set(entry.name, {
            sizeBytes: fileStat.size,
            accessMs: Math.max(existing.accessMs, fileStat.mtimeMs),
          });
        } else {
          this.totalBytes += fileStat.size;
          this.entries.set(entry.name, {
            sizeBytes: fileStat.size,
            accessMs: fileStat.mtimeMs,
          });
        }
      }

      this.hydrated = true;
    })().finally(() => {
      if (this.hydratePromise === work) {
        this.hydratePromise = null;
      }
    });

    this.hydratePromise = work;
    return work;
  }

  /**
   * Schedules asynchronous LRU eviction without blocking the caller.
   * Hydrates from disk at most once per process lifetime, then evicts strictly
   * from the in-memory index.
   */
  scheduleEviction(
    cacheRootRealPath: string,
    protectedFileName: string,
    transcodeTimeoutMs: number,
    isKeyInFlight: (key: string) => boolean,
  ): void {
    const run = async (): Promise<void> => {
      await this.ensureHydrated(cacheRootRealPath, transcodeTimeoutMs, isKeyInFlight);

      if (this.totalBytes <= this.maxCacheBytes) {
        return;
      }

      const evictable: Array<{
        readonly name: string;
        readonly sizeBytes: number;
        readonly accessMs: number;
      }> = [];

      for (const [name, entry] of this.entries.entries()) {
        const keyPrefix = name.slice(0, 64);
        if (name === protectedFileName || isKeyInFlight(keyPrefix)) {
          continue;
        }
        evictable.push({
          name,
          sizeBytes: entry.sizeBytes,
          accessMs: entry.accessMs,
        });
      }

      evictable.sort((a, b) => a.accessMs - b.accessMs);

      for (const candidate of evictable) {
        if (this.totalBytes <= this.maxCacheBytes) {
          break;
        }
        const fullPath = assertPathContained(
          cacheRootRealPath,
          path.join(cacheRootRealPath, candidate.name),
          false,
        );
        try {
          await unlink(fullPath);
          this.remove(candidate.name);
        } catch (err) {
          if (typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT") {
            this.remove(candidate.name);
          }
          // File may still be open for reading (e.g., on Windows); skip cleanly.
        }
      }
    };

    const next = this.evictionQueue.then(run, run);
    this.evictionQueue = next;
    next.catch(() => undefined);
  }

  waitForEviction(): Promise<void> {
    return this.evictionQueue;
  }
}
