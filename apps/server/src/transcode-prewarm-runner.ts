import { type HumDatabase, MAX_PAGE_SIZE } from "@hum/db";
import {
  type AudioQualityTier,
  type CleanVariant,
  type StreamAudioVariant,
  type Track,
  type TranscodePrewarmQuality,
  type TranscodePrewarmState,
  type TranscodePrewarmStatus,
  TranscodePrewarmStatusSchema,
} from "@hum/domain";
import type {
  CleanVariantStreamSource,
  MediaStreamer,
  PrewarmTrackInput,
} from "@hum/media-streamer";

export const DEFAULT_TRANSCODE_PREWARM_CONCURRENCY = 2;

export interface TranscodePrewarmRunnerOptions {
  readonly db: HumDatabase;
  readonly mediaStreamer: MediaStreamer;
  /** Maximum concurrent background FFmpeg workers. Defaults to 2. */
  readonly concurrency?: number | undefined;
}

export interface StartTranscodePrewarmOptions {
  readonly quality?: TranscodePrewarmQuality | undefined;
}

export interface TranscodePrewarmRunner {
  start(options?: StartTranscodePrewarmOptions): Promise<TranscodePrewarmStatus>;
  getStatus(quality?: TranscodePrewarmQuality): Promise<TranscodePrewarmStatus>;
  cancel(): Promise<TranscodePrewarmStatus>;
  prewarmNewlyAdded(quality?: TranscodePrewarmQuality): Promise<void>;
  waitForIdle(): Promise<void>;
}

interface PrewarmTarget {
  readonly input: PrewarmTrackInput;
  readonly audioVariant: StreamAudioVariant;
}

function listAllActiveTracks(db: HumDatabase): readonly Track[] {
  const all: Track[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = db.tracks.list({
      limit: MAX_PAGE_SIZE,
      cursor,
      includeMissing: false,
      hideLiveRecordings: false,
      familyMode: false,
    });
    all.push(...page.items);
    if (!page.nextCursor || page.items.length === 0) {
      break;
    }
    cursor = page.nextCursor;
  }
  return all;
}

function resolveRequestedQualityForBatch(quality: TranscodePrewarmQuality): AudioQualityTier {
  // For 'high' (default 256k AAC), match iOS direct-with-fallback negotiation so iOS-native
  // lossless/MP3/M4A/WAV files stay passthrough while .opus/.ogg/.wma pre-warm at 256k AAC.
  return quality === "high" ? "direct" : "compact";
}

function resolveActiveCleanVariantSource(
  variant: CleanVariant,
  tracksById: ReadonlyMap<string, Track>,
): CleanVariantStreamSource | null {
  if (variant.kind === "generated_audio") {
    return {
      kind: "generated_audio",
      generatedAudioPath: variant.generatedAudioPath,
    };
  }
  const linkedTrack = tracksById.get(variant.linkedTrackId);
  if (!linkedTrack || linkedTrack.missing || linkedTrack.contentRating === "explicit") {
    return null;
  }
  return {
    kind: "linked_track",
    track: linkedTrack,
  };
}

function buildPrewarmTargets(
  db: HumDatabase,
  quality: TranscodePrewarmQuality,
): readonly PrewarmTarget[] {
  const activeTracks = listAllActiveTracks(db);
  const tracksById = new Map<string, Track>();
  for (const track of activeTracks) {
    tracksById.set(track.id, track);
  }

  const cleanVariantsByTrackId = new Map<string, CleanVariant>();
  for (const variant of db.cleanVariants.listAll()) {
    cleanVariantsByTrackId.set(variant.trackId, variant);
  }

  const requestedQuality = resolveRequestedQualityForBatch(quality);
  const targets: PrewarmTarget[] = [];

  for (const track of activeTracks) {
    targets.push({
      audioVariant: "original",
      input: {
        track,
        cleanVariant: null,
        audioVariant: "original",
        requestedQuality,
        iosClient: true,
      },
    });

    const cleanVariantRow = cleanVariantsByTrackId.get(track.id);
    if (cleanVariantRow) {
      const cleanSource = resolveActiveCleanVariantSource(cleanVariantRow, tracksById);
      if (cleanSource !== null) {
        targets.push({
          audioVariant: "clean",
          input: {
            track,
            cleanVariant: cleanSource,
            audioVariant: "clean",
            requestedQuality,
            iosClient: true,
          },
        });
      }
    }
  }

  return targets;
}

/**
 * Coordinates a bounded, low-priority full-library background `TranscodeCache` pre-warmer.
 *
 * Runs up to 2 FFmpeg workers while yielding automatically whenever interactive live playback
 * or foreground cache-miss transcoding is active so foreground streams are never starved.
 */
export function createTranscodePrewarmRunner(
  options: TranscodePrewarmRunnerOptions,
): TranscodePrewarmRunner {
  const { db, mediaStreamer } = options;
  const concurrency = Math.max(
    1,
    Math.min(4, Math.trunc(options.concurrency ?? DEFAULT_TRANSCODE_PREWARM_CONCURRENCY)),
  );

  let state: TranscodePrewarmState = "idle";
  let activeQuality: TranscodePrewarmQuality = "high";
  let totalTracks = 0;
  let cachedTracks = 0;
  let processedInBatch = 0;
  let failedInBatch = 0;
  let startedAt: string | null = null;
  let finishedAt: string | null = null;
  let cancelRequested = false;
  let pendingQueue: PrewarmTarget[] = [];
  let activeAbortController: AbortController | null = null;
  let activeBatchPromise: Promise<void> | null = null;
  let startingPromise: Promise<TranscodePrewarmStatus> | null = null;

  async function inspectTargets(quality: TranscodePrewarmQuality): Promise<{
    readonly totalNeeded: number;
    readonly cachedCount: number;
    readonly uncached: PrewarmTarget[];
  }> {
    const candidates = buildPrewarmTargets(db, quality);
    let totalNeeded = 0;
    let cachedCount = 0;
    const uncached: PrewarmTarget[] = [];

    for (const candidate of candidates) {
      try {
        const check = await mediaStreamer.checkTrackTranscodeCached(candidate.input);
        if (!check.needsTranscode) {
          continue;
        }
        totalNeeded += 1;
        if (check.cached) {
          cachedCount += 1;
        } else {
          uncached.push(candidate);
        }
      } catch {
        // Missing/unreadable source files on disk are skipped during status enumeration.
      }
    }

    return { totalNeeded, cachedCount, uncached };
  }

  async function formatCurrentStatus(
    quality: TranscodePrewarmQuality,
    counts: { readonly total: number; readonly cached: number },
  ): Promise<TranscodePrewarmStatus> {
    const usage = await mediaStreamer.getTranscodeCacheUsage();
    const boundedCached = Math.min(counts.total, Math.max(0, counts.cached));
    return TranscodePrewarmStatusSchema.parse({
      state,
      qualityTier: quality,
      totalTracks: counts.total,
      cachedTracks: boundedCached,
      remainingTracks: Math.max(0, counts.total - boundedCached),
      processedInBatch,
      failedInBatch,
      cacheSizeBytes: usage.totalBytes,
      maxCacheBytes: usage.maxCacheBytes,
      startedAt,
      finishedAt,
    });
  }

  async function getStatus(quality?: TranscodePrewarmQuality): Promise<TranscodePrewarmStatus> {
    const targetQuality = quality ?? activeQuality;
    if (state === "running" && targetQuality === activeQuality) {
      return formatCurrentStatus(activeQuality, { total: totalTracks, cached: cachedTracks });
    }
    const snapshot = await inspectTargets(targetQuality);
    if (targetQuality === activeQuality) {
      totalTracks = snapshot.totalNeeded;
      cachedTracks = snapshot.cachedCount;
    }
    return formatCurrentStatus(targetQuality, {
      total: snapshot.totalNeeded,
      cached: snapshot.cachedCount,
    });
  }

  async function start(
    startOptions?: StartTranscodePrewarmOptions,
  ): Promise<TranscodePrewarmStatus> {
    if (startingPromise !== null) {
      return startingPromise;
    }
    const requestedQuality = startOptions?.quality ?? "high";
    if (state === "running") {
      return getStatus(activeQuality);
    }

    const runStart = (async (): Promise<TranscodePrewarmStatus> => {
      // If a previous cancelled run is still unwinding an active worker, wait cleanly first.
      if (activeBatchPromise !== null) {
        await activeBatchPromise;
      }

      activeQuality = requestedQuality;
      cancelRequested = false;
      processedInBatch = 0;
      failedInBatch = 0;

      const snapshot = await inspectTargets(activeQuality);
      totalTracks = snapshot.totalNeeded;
      cachedTracks = snapshot.cachedCount;

      const now = new Date().toISOString();
      startedAt = now;

      if (cancelRequested) {
        pendingQueue = [];
        state = "cancelled";
        finishedAt = now;
        return formatCurrentStatus(activeQuality, { total: totalTracks, cached: cachedTracks });
      }

      if (snapshot.uncached.length === 0) {
        pendingQueue = [];
        state = "completed";
        finishedAt = now;
        return formatCurrentStatus(activeQuality, { total: totalTracks, cached: cachedTracks });
      }

      pendingQueue = snapshot.uncached;
      state = "running";
      finishedAt = null;
      const abortController = new AbortController();
      activeAbortController = abortController;

      const workerCount = Math.min(concurrency, pendingQueue.length);

      const runWorker = async (): Promise<void> => {
        while (!cancelRequested && !abortController.signal.aborted) {
          // Yield automatically whenever foreground playback or an interactive cache miss is active.
          while (
            mediaStreamer.hasActiveInteractiveWork() &&
            !cancelRequested &&
            !abortController.signal.aborted
          ) {
            await mediaStreamer.waitForInteractiveIdle(abortController.signal);
          }
          if (cancelRequested || abortController.signal.aborted) {
            break;
          }
          const nextTarget = pendingQueue.shift();
          if (nextTarget === undefined) {
            break;
          }
          try {
            const result = await mediaStreamer.ensureTrackTranscoded(nextTarget.input);
            if (result.status === "cached") {
              processedInBatch += 1;
              cachedTracks = Math.min(totalTracks, cachedTracks + 1);
            }
          } catch {
            failedInBatch += 1;
          }
        }
      };

      const workers: Promise<void>[] = [];
      for (let i = 0; i < workerCount; i += 1) {
        workers.push(runWorker());
      }

      const batchPromise = Promise.all(workers)
        .then(() => {
          state = cancelRequested ? "cancelled" : "completed";
          finishedAt = new Date().toISOString();
          pendingQueue = [];
        })
        .finally(() => {
          if (activeBatchPromise === batchPromise) {
            activeBatchPromise = null;
          }
          if (activeAbortController === abortController) {
            activeAbortController = null;
          }
        });

      activeBatchPromise = batchPromise;
      return formatCurrentStatus(activeQuality, { total: totalTracks, cached: cachedTracks });
    })().finally(() => {
      if (startingPromise === runStart) {
        startingPromise = null;
      }
    });

    startingPromise = runStart;
    return runStart;
  }

  async function cancel(): Promise<TranscodePrewarmStatus> {
    if (state === "running" || startingPromise !== null) {
      cancelRequested = true;
      pendingQueue = [];
      state = "cancelled";
      finishedAt = new Date().toISOString();
      activeAbortController?.abort();
    }
    return formatCurrentStatus(activeQuality, { total: totalTracks, cached: cachedTracks });
  }

  async function prewarmNewlyAdded(quality: TranscodePrewarmQuality = "high"): Promise<void> {
    if (state === "running") {
      return;
    }
    try {
      await start({ quality });
    } catch {
      // Background post-scan prewarm is best-effort and never blocks library scanning.
    }
  }

  async function waitForIdle(): Promise<void> {
    if (activeBatchPromise !== null) {
      await activeBatchPromise;
    }
    await mediaStreamer.waitForPrewarms();
  }

  return {
    start,
    getStatus,
    cancel,
    prewarmNewlyAdded,
    waitForIdle,
  };
}
