import type { HumDatabase } from "@hum/db";
import {
  type AudioAnalysisBatchState,
  type AudioAnalysisBatchStatus,
  AudioAnalysisBatchStatusSchema,
  type TrackAudioAnalysis,
  estimateHeuristicAudioFeatures,
} from "@hum/domain";
import type { MediaStreamer } from "@hum/media-streamer";
import { ApiError } from "./errors.js";

export const DEFAULT_AUDIO_ANALYSIS_BATCH_CONCURRENCY = 2;

export interface AudioAnalysisRunnerOptions {
  readonly db: HumDatabase;
  readonly mediaStreamer: MediaStreamer;
  /** Maximum concurrent FFmpeg analysis workers during library batch runs. Defaults to 2. */
  readonly batchConcurrency?: number | undefined;
}

export interface AnalyzeTrackOptions {
  readonly force?: boolean | undefined;
}

export interface AudioAnalysisRunner {
  analyzeTrack(trackId: string, options?: AnalyzeTrackOptions): Promise<TrackAudioAnalysis>;
  startLibraryBatch(): AudioAnalysisBatchStatus;
  getLibraryBatchStatus(): AudioAnalysisBatchStatus;
  waitForIdle(): Promise<void>;
}

/**
 * Coordinates cached, deduplicated per-track FFmpeg acoustic analysis and a bounded
 * concurrency-2 background batch analyzer for warming unanalyzed library tracks.
 */
export function createAudioAnalysisRunner(
  options: AudioAnalysisRunnerOptions,
): AudioAnalysisRunner {
  const { db, mediaStreamer } = options;
  const concurrency = Math.max(
    1,
    Math.min(4, Math.trunc(options.batchConcurrency ?? DEFAULT_AUDIO_ANALYSIS_BATCH_CONCURRENCY)),
  );

  const inFlightByTrackId = new Map<string, Promise<TrackAudioAnalysis>>();
  let activeFfmpegSlots = 0;
  const highPrioritySlotWaiters: Array<() => void> = [];
  const batchSlotWaiters: Array<() => void> = [];

  function acquireAnalysisSlot(priority: "interactive" | "batch"): Promise<void> {
    if (activeFfmpegSlots < concurrency) {
      activeFfmpegSlots += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const targetQueue = priority === "interactive" ? highPrioritySlotWaiters : batchSlotWaiters;
      targetQueue.push(() => {
        activeFfmpegSlots += 1;
        resolve();
      });
    });
  }

  function releaseAnalysisSlot(): void {
    activeFfmpegSlots = Math.max(0, activeFfmpegSlots - 1);
    const next = highPrioritySlotWaiters.shift() ?? batchSlotWaiters.shift();
    if (next) {
      next();
    }
  }

  let batchState: AudioAnalysisBatchState = "idle";
  let pendingQueue: string[] = [];
  let activeTracks = 0;
  let processedInBatch = 0;
  let failedInBatch = 0;
  let startedAt: string | null = null;
  let finishedAt: string | null = null;
  let activeBatchPromise: Promise<void> | null = null;

  async function runAnalyzeTrack(
    trackId: string,
    priority: "interactive" | "batch",
    analyzeOptions?: AnalyzeTrackOptions,
  ): Promise<TrackAudioAnalysis> {
    const track = db.tracks.getById(trackId);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${trackId}" not found`);
    }

    const force = analyzeOptions?.force === true;
    if (!force) {
      const cached = db.eq.getTrackAudioAnalysis(track.id);
      if (cached !== null && cached.loudnessAnalyzed !== false) {
        return cached;
      }
    }

    const existing = inFlightByTrackId.get(track.id);
    if (existing !== undefined) {
      return existing;
    }

    const work = (async (): Promise<TrackAudioAnalysis> => {
      await acquireAnalysisSlot(priority);
      try {
        // Re-check cache after waiting for a slot in case another request completed it.
        if (!force) {
          const cachedAfterWait = db.eq.getTrackAudioAnalysis(track.id);
          if (cachedAfterWait !== null && cachedAfterWait.loudnessAnalyzed !== false) {
            return cachedAfterWait;
          }
        }
        const measurement = await mediaStreamer.analyzeTrackAudio(track);
        const heuristicFeatures = estimateHeuristicAudioFeatures(
          {
            durationSeconds: track.durationSeconds,
            genres: track.metadata.genres,
          },
          {
            integratedLufs: measurement.integratedLufs,
            autoEqBands: measurement.autoEqBands,
          },
        );
        return db.eq.upsertTrackAudioAnalysis(track.id, {
          integratedLufs: measurement.integratedLufs,
          recommendedPreampDb: measurement.recommendedPreampDb,
          autoEqBands: measurement.autoEqBands,
          audioFeatures: heuristicFeatures,
        });
      } finally {
        releaseAnalysisSlot();
      }
    })();

    inFlightByTrackId.set(track.id, work);
    try {
      return await work;
    } finally {
      inFlightByTrackId.delete(track.id);
    }
  }

  function analyzeTrack(
    trackId: string,
    analyzeOptions?: AnalyzeTrackOptions,
  ): Promise<TrackAudioAnalysis> {
    return runAnalyzeTrack(trackId, "interactive", analyzeOptions);
  }

  function getLibraryBatchStatus(): AudioAnalysisBatchStatus {
    const counts = db.eq.getAudioAnalysisCounts();
    return AudioAnalysisBatchStatusSchema.parse({
      state: batchState,
      totalTracks: counts.totalTracks,
      analyzedTracks: counts.analyzedTracks,
      unanalyzedTracks: counts.unanalyzedTracks,
      queuedTracks: pendingQueue.length,
      activeTracks,
      processedInBatch,
      failedInBatch,
      startedAt,
      finishedAt,
    });
  }

  function startLibraryBatch(): AudioAnalysisBatchStatus {
    if (batchState === "running") {
      return getLibraryBatchStatus();
    }

    const unanalyzedIds = [...db.eq.listUnanalyzedTrackIds()];
    const now = new Date().toISOString();
    processedInBatch = 0;
    failedInBatch = 0;
    startedAt = now;

    if (unanalyzedIds.length === 0) {
      pendingQueue = [];
      activeTracks = 0;
      batchState = "completed";
      finishedAt = now;
      return getLibraryBatchStatus();
    }

    pendingQueue = unanalyzedIds;
    activeTracks = 0;
    batchState = "running";
    finishedAt = null;

    const workerCount = Math.min(concurrency, pendingQueue.length);

    const runWorker = async (): Promise<void> => {
      while (pendingQueue.length > 0) {
        const nextTrackId = pendingQueue.shift();
        if (nextTrackId === undefined) {
          break;
        }
        activeTracks += 1;
        try {
          await runAnalyzeTrack(nextTrackId, "batch");
          processedInBatch += 1;
        } catch {
          failedInBatch += 1;
        } finally {
          activeTracks = Math.max(0, activeTracks - 1);
        }
      }
    };

    const workers: Promise<void>[] = [];
    for (let i = 0; i < workerCount; i += 1) {
      workers.push(runWorker());
    }

    const batchPromise = Promise.all(workers)
      .then(() => {
        batchState = "completed";
        finishedAt = new Date().toISOString();
      })
      .finally(() => {
        if (activeBatchPromise === batchPromise) {
          activeBatchPromise = null;
        }
      });

    activeBatchPromise = batchPromise;
    return getLibraryBatchStatus();
  }

  async function waitForIdle(): Promise<void> {
    if (activeBatchPromise !== null) {
      await activeBatchPromise;
    }
    while (inFlightByTrackId.size > 0) {
      await Promise.allSettled([...inFlightByTrackId.values()]);
    }
  }

  return {
    analyzeTrack,
    startLibraryBatch,
    getLibraryBatchStatus,
    waitForIdle,
  };
}
