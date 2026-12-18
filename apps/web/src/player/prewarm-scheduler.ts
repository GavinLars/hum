import type { PlaybackQueue } from "@hum/domain";
import { getUpcomingQueueTrackIds } from "./playback-queue";

export const DEFAULT_PREWARM_LOOKAHEAD_COUNT = 2;
export const DEFAULT_PREWARM_DEBOUNCE_MS = 150;
export const DEFAULT_PREWARM_DEDUPE_TTL_MS = 5 * 60 * 1000;
const MAX_DEDUPE_ENTRIES = 256;

export interface QueuePrewarmSchedulerOptions {
  readonly prewarmTrack: (trackId: string, signal?: AbortSignal) => Promise<unknown>;
  readonly lookaheadCount?: number | undefined;
  readonly debounceMs?: number | undefined;
  readonly dedupeTtlMs?: number | undefined;
  readonly isOnline?: (() => boolean) | undefined;
  readonly now?: (() => number) | undefined;
}

export interface QueuePrewarmScheduler {
  schedule(queue: PlaybackQueue): void;
  cancel(): void;
  dispose(): void;
}

function defaultIsOnline(): boolean {
  return typeof navigator === "undefined" ? true : navigator.onLine;
}

/**
 * Debounced, deduplicated fire-and-forget pre-warmer for the next 1–2 tracks in
 * `PlaybackQueue`. Never blocks playback or surfaces errors when offline.
 */
export function createQueuePrewarmScheduler(
  options: QueuePrewarmSchedulerOptions,
): QueuePrewarmScheduler {
  const lookaheadCount = options.lookaheadCount ?? DEFAULT_PREWARM_LOOKAHEAD_COUNT;
  const debounceMs = options.debounceMs ?? DEFAULT_PREWARM_DEBOUNCE_MS;
  const dedupeTtlMs = options.dedupeTtlMs ?? DEFAULT_PREWARM_DEDUPE_TTL_MS;
  const isOnline = options.isOnline ?? defaultIsOnline;
  const now = options.now ?? (() => Date.now());

  const warmedAt = new Map<string, number>();
  const inFlight = new Set<string>();
  const activeControllers = new Set<AbortController>();
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const isRecentlyWarmed = (trackId: string, currentMs: number): boolean => {
    const timestamp = warmedAt.get(trackId);
    if (timestamp === undefined) {
      return false;
    }
    if (currentMs - timestamp < dedupeTtlMs) {
      return true;
    }
    warmedAt.delete(trackId);
    return false;
  };

  const recordWarmed = (trackId: string): void => {
    warmedAt.set(trackId, now());
    if (warmedAt.size > MAX_DEDUPE_ENTRIES) {
      const oldestKey = warmedAt.keys().next().value;
      if (oldestKey !== undefined) {
        warmedAt.delete(oldestKey);
      }
    }
  };

  const clearPendingTimer = (): void => {
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
  };

  const dispatchPrewarm = (trackIds: readonly string[]): void => {
    if (disposed || !isOnline()) {
      return;
    }
    const currentMs = now();
    for (const trackId of trackIds) {
      if (inFlight.has(trackId) || isRecentlyWarmed(trackId, currentMs)) {
        continue;
      }
      inFlight.add(trackId);
      const controller = new AbortController();
      activeControllers.add(controller);

      void Promise.resolve()
        .then(() => options.prewarmTrack(trackId, controller.signal))
        .then(
          () => {
            if (!disposed) {
              recordWarmed(trackId);
            }
          },
          () => {
            // Pre-warming is strictly best-effort and must never interrupt playback or fail offline.
          },
        )
        .finally(() => {
          inFlight.delete(trackId);
          activeControllers.delete(controller);
        });
    }
  };

  const cancel = (): void => {
    clearPendingTimer();
    for (const controller of activeControllers) {
      controller.abort();
    }
    activeControllers.clear();
  };

  return {
    schedule(queue: PlaybackQueue): void {
      if (disposed) {
        return;
      }
      clearPendingTimer();
      if (!isOnline()) {
        return;
      }
      const upcoming = getUpcomingQueueTrackIds(queue, lookaheadCount);
      if (upcoming.length === 0) {
        return;
      }
      if (debounceMs <= 0) {
        dispatchPrewarm(upcoming);
        return;
      }
      pendingTimer = setTimeout(() => {
        pendingTimer = null;
        dispatchPrewarm(upcoming);
      }, debounceMs);
    },

    cancel,

    dispose(): void {
      disposed = true;
      cancel();
      inFlight.clear();
      warmedAt.clear();
    },
  };
}
