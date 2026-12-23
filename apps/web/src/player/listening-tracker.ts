import {
  PLAY_EVENT_CLIENT_MAX_DURATION_MULTIPLIER,
  PLAY_EVENT_MIN_FLUSH_SECONDS,
  type RecordPlayEventInput,
  type Track,
  clampPlayEventListenedSeconds,
} from "@hum/domain";
import {
  HumApiError,
  type RecordPlayEventOptions,
  type RecordPlayEventResponse,
} from "../api/client";

export interface FlushedPlayEvent {
  readonly trackId: string;
  readonly listenedSeconds: number;
  readonly completed: boolean;
  readonly playedAt: string;
}

export interface ListeningTrackerOptions {
  readonly now?: (() => number) | undefined;
  readonly minFlushSeconds?: number | undefined;
}

export interface ListeningTracker {
  getActiveTrackId(): string | null;
  getAccumulatedSeconds(): number;
  selectTrack(trackId: string | null, durationSeconds?: number | null): FlushedPlayEvent | null;
  setTrackDuration(durationSeconds: number | null): void;
  onPlay(mediaCurrentTimeSeconds?: number): void;
  onPlaying(mediaCurrentTimeSeconds?: number): void;
  onPause(mediaCurrentTimeSeconds?: number): void;
  onWaiting(mediaCurrentTimeSeconds?: number): void;
  onCanPlay(mediaCurrentTimeSeconds?: number): void;
  onVolumeChange(muted: boolean, volume: number, mediaCurrentTimeSeconds?: number): void;
  onTimeUpdate(mediaCurrentTimeSeconds: number, paused?: boolean, playbackRate?: number): void;
  flush(options: {
    readonly completed: boolean;
    readonly resetTrack?: boolean | undefined;
    readonly mediaCurrentTimeSeconds?: number | undefined;
  }): FlushedPlayEvent | null;
}

function roundToTenth(seconds: number): number {
  return Math.round(seconds * 10) / 10;
}

function normalizeFiniteNonNegative(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function isAudioSilenced(muted: boolean, volume: number): boolean {
  return muted || (Number.isFinite(volume) && volume <= 0);
}

/**
 * Deterministic listening-time accumulator for `<audio>` playback.
 * Counts only active, unpaused, non-buffering playback elapsed time:
 * - When media `currentTime` is supplied, advances by `min(wallDelta, mediaDelta / playbackRate)`
 *   so pauses, OS/tab sleep, stalls, and forward/backward seeks can never inflate totals.
 * - Clamps each flushed `PlayEvent` cleanly to track duration + reasonable repeat bounds.
 */
export function createListeningTracker(options: ListeningTrackerOptions = {}): ListeningTracker {
  const now = options.now ?? (() => Date.now());
  const minFlushSeconds = options.minFlushSeconds ?? PLAY_EVENT_MIN_FLUSH_SECONDS;

  let activeTrackId: string | null = null;
  let activeTrackDurationSeconds = 0;
  let accumulatedSeconds = 0;
  let playingSinceMs: number | null = null;
  let lastMediaTimeSeconds: number | null = null;
  let hasObservedMediaTime = false;
  let isPlaying = false;
  let isBuffering = false;
  let isSilenced = false;

  function accumulateActiveDelta(mediaCurrentTimeSeconds?: number, playbackRate = 1): void {
    const validMediaTime = normalizeFiniteNonNegative(mediaCurrentTimeSeconds);
    if (playingSinceMs !== null) {
      const wallDeltaSec = Math.max(0, (now() - playingSinceMs) / 1000);
      if (validMediaTime !== null) {
        if (lastMediaTimeSeconds !== null) {
          const mediaDeltaSec = validMediaTime - lastMediaTimeSeconds;
          if (mediaDeltaSec > 0) {
            const safeRate =
              Number.isFinite(playbackRate) && playbackRate > 0
                ? Math.min(4, Math.max(0.25, playbackRate))
                : 1;
            accumulatedSeconds += Math.min(wallDeltaSec, mediaDeltaSec / safeRate);
          }
        } else {
          accumulatedSeconds += wallDeltaSec;
        }
        lastMediaTimeSeconds = validMediaTime;
        hasObservedMediaTime = true;
      } else if (!hasObservedMediaTime) {
        // Pure wall-clock fallback for callers/tests that never supply media timestamps.
        accumulatedSeconds += wallDeltaSec;
      }
      playingSinceMs = null;
    } else if (validMediaTime !== null) {
      lastMediaTimeSeconds = validMediaTime;
      hasObservedMediaTime = true;
    }
  }

  function resumeTimerIfActive(mediaCurrentTimeSeconds?: number): void {
    const validMediaTime = normalizeFiniteNonNegative(mediaCurrentTimeSeconds);
    if (validMediaTime !== null) {
      lastMediaTimeSeconds = validMediaTime;
      hasObservedMediaTime = true;
    }
    if (
      activeTrackId !== null &&
      isPlaying &&
      !isBuffering &&
      !isSilenced &&
      playingSinceMs === null
    ) {
      playingSinceMs = now();
    }
  }

  function flush(flushOptions: {
    readonly completed: boolean;
    readonly resetTrack?: boolean | undefined;
    readonly mediaCurrentTimeSeconds?: number | undefined;
  }): FlushedPlayEvent | null {
    accumulateActiveDelta(flushOptions.mediaCurrentTimeSeconds);

    const trackId = activeTrackId;
    const clampedSeconds = clampPlayEventListenedSeconds(
      accumulatedSeconds,
      activeTrackDurationSeconds,
      { maxDurationMultiplier: PLAY_EVENT_CLIENT_MAX_DURATION_MULTIPLIER },
    );
    const listenedSeconds = roundToTenth(clampedSeconds);
    accumulatedSeconds = 0;

    if (flushOptions.resetTrack) {
      activeTrackId = null;
      activeTrackDurationSeconds = 0;
      lastMediaTimeSeconds = null;
      hasObservedMediaTime = false;
      isPlaying = false;
      isBuffering = false;
    } else if (flushOptions.completed) {
      isPlaying = false;
      lastMediaTimeSeconds = 0;
    }

    if (trackId === null) {
      return null;
    }

    const meetsMin =
      listenedSeconds >= minFlushSeconds || (flushOptions.completed && listenedSeconds > 0);
    if (!meetsMin) {
      return null;
    }

    return {
      trackId,
      listenedSeconds,
      completed: flushOptions.completed,
      playedAt: new Date(now()).toISOString(),
    };
  }

  return {
    getActiveTrackId(): string | null {
      return activeTrackId;
    },

    getAccumulatedSeconds(): number {
      const liveDelta =
        playingSinceMs !== null && !hasObservedMediaTime
          ? Math.max(0, (now() - playingSinceMs) / 1000)
          : 0;
      return roundToTenth(accumulatedSeconds + liveDelta);
    },

    selectTrack(trackId: string | null, durationSeconds?: number | null): FlushedPlayEvent | null {
      const flushed = activeTrackId !== null ? flush({ completed: false, resetTrack: true }) : null;
      activeTrackId = trackId;
      activeTrackDurationSeconds = normalizeFiniteNonNegative(durationSeconds) ?? 0;
      accumulatedSeconds = 0;
      playingSinceMs = null;
      lastMediaTimeSeconds = null;
      hasObservedMediaTime = false;
      isPlaying = false;
      isBuffering = false;
      return flushed;
    },

    setTrackDuration(durationSeconds: number | null): void {
      const valid = normalizeFiniteNonNegative(durationSeconds);
      if (valid !== null && valid > 0) {
        activeTrackDurationSeconds = valid;
      }
    },

    onPlay(mediaCurrentTimeSeconds?: number): void {
      isPlaying = true;
      resumeTimerIfActive(mediaCurrentTimeSeconds);
    },

    onPlaying(mediaCurrentTimeSeconds?: number): void {
      isPlaying = true;
      isBuffering = false;
      resumeTimerIfActive(mediaCurrentTimeSeconds);
    },

    onPause(mediaCurrentTimeSeconds?: number): void {
      accumulateActiveDelta(mediaCurrentTimeSeconds);
      isPlaying = false;
    },

    onWaiting(mediaCurrentTimeSeconds?: number): void {
      accumulateActiveDelta(mediaCurrentTimeSeconds);
      isBuffering = true;
    },

    onCanPlay(mediaCurrentTimeSeconds?: number): void {
      isBuffering = false;
      resumeTimerIfActive(mediaCurrentTimeSeconds);
    },

    onVolumeChange(muted: boolean, volume: number, mediaCurrentTimeSeconds?: number): void {
      const nextSilenced = isAudioSilenced(muted, volume);
      if (nextSilenced === isSilenced) {
        if (isSilenced) {
          const validMediaTime = normalizeFiniteNonNegative(mediaCurrentTimeSeconds);
          if (validMediaTime !== null) {
            lastMediaTimeSeconds = validMediaTime;
            hasObservedMediaTime = true;
          }
        }
        return;
      }
      if (nextSilenced) {
        accumulateActiveDelta(mediaCurrentTimeSeconds);
        isSilenced = true;
        return;
      }
      isSilenced = false;
      resumeTimerIfActive(mediaCurrentTimeSeconds);
    },

    onTimeUpdate(mediaCurrentTimeSeconds: number, paused = false, playbackRate = 1): void {
      const validMediaTime = normalizeFiniteNonNegative(mediaCurrentTimeSeconds);
      if (paused) {
        accumulateActiveDelta(validMediaTime ?? undefined, playbackRate);
        isPlaying = false;
        return;
      }
      if (!isPlaying || isBuffering || isSilenced) {
        if (validMediaTime !== null) {
          lastMediaTimeSeconds = validMediaTime;
          hasObservedMediaTime = true;
        }
        return;
      }
      if (validMediaTime === null) {
        return;
      }
      accumulateActiveDelta(validMediaTime, playbackRate);
      if (activeTrackId !== null && isPlaying && !isBuffering && !isSilenced) {
        playingSinceMs = now();
      }
    },

    flush,
  };
}

export interface DispatchPlayEventDeps {
  readonly recordTrackPlayEvent: (
    trackId: string,
    input: RecordPlayEventInput,
    options?: RecordPlayEventOptions,
  ) => Promise<RecordPlayEventResponse>;
  readonly isOnline?: (() => boolean) | undefined;
  readonly onTrackUpdated?: ((track: Track) => void) | undefined;
  readonly onQueueOffline?: ((event: FlushedPlayEvent) => Promise<void> | void) | undefined;
  readonly keepalive?: boolean | undefined;
}

function shouldQueueAfterError(err: unknown): boolean {
  if (!(err instanceof HumApiError)) {
    return true;
  }
  return err.status >= 500 || err.status === 401 || err.status === 408 || err.status === 429;
}

/**
 * Sends a flushed PlayEvent to the server when online, or queues it into offline storage
 * when offline or encountering a transient network/server error.
 */
export async function dispatchPlayEvent(
  event: FlushedPlayEvent,
  deps: DispatchPlayEventDeps,
): Promise<"sent" | "queued" | "dropped"> {
  const online =
    deps.isOnline !== undefined
      ? deps.isOnline()
      : typeof navigator === "undefined" || navigator.onLine;

  if (!online) {
    await deps.onQueueOffline?.(event);
    return "queued";
  }

  try {
    const result = await deps.recordTrackPlayEvent(
      event.trackId,
      {
        listenedSeconds: event.listenedSeconds,
        completed: event.completed,
        playedAt: event.playedAt,
      },
      deps.keepalive ? { keepalive: true } : undefined,
    );
    deps.onTrackUpdated?.(result.track);
    return "sent";
  } catch (err: unknown) {
    if (shouldQueueAfterError(err)) {
      await deps.onQueueOffline?.(event);
      return "queued";
    }
    return "dropped";
  }
}
