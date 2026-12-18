import {
  MAX_PLAY_EVENT_SECONDS,
  PLAY_EVENT_MIN_FLUSH_SECONDS,
  type RecordPlayEventInput,
  type Track,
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
  selectTrack(trackId: string | null): FlushedPlayEvent | null;
  onPlay(): void;
  onPlaying(): void;
  onPause(): void;
  onWaiting(): void;
  onCanPlay(): void;
  flush(options: {
    readonly completed: boolean;
    readonly resetTrack?: boolean | undefined;
  }): FlushedPlayEvent | null;
}

function roundToTenth(seconds: number): number {
  return Math.round(seconds * 10) / 10;
}

/**
 * Deterministic listening-time accumulator for `<audio>` playback.
 * Counts only active wall-clock playback (excluding paused and buffering intervals)
 * so seeking never double-counts listening time.
 */
export function createListeningTracker(options: ListeningTrackerOptions = {}): ListeningTracker {
  const now = options.now ?? (() => Date.now());
  const minFlushSeconds = options.minFlushSeconds ?? PLAY_EVENT_MIN_FLUSH_SECONDS;

  let activeTrackId: string | null = null;
  let accumulatedSeconds = 0;
  let playingSinceMs: number | null = null;
  let isPlaying = false;
  let isBuffering = false;

  function snapshotElapsed(): void {
    if (playingSinceMs !== null) {
      const deltaMs = now() - playingSinceMs;
      if (deltaMs > 0) {
        accumulatedSeconds += deltaMs / 1000;
      }
      playingSinceMs = null;
    }
  }

  function resumeTimerIfActive(): void {
    if (activeTrackId !== null && isPlaying && !isBuffering && playingSinceMs === null) {
      playingSinceMs = now();
    }
  }

  function flush(flushOptions: {
    readonly completed: boolean;
    readonly resetTrack?: boolean | undefined;
  }): FlushedPlayEvent | null {
    snapshotElapsed();

    const trackId = activeTrackId;
    const rawSeconds = Math.min(accumulatedSeconds, MAX_PLAY_EVENT_SECONDS);
    const listenedSeconds = roundToTenth(rawSeconds);
    accumulatedSeconds = 0;

    if (flushOptions.resetTrack) {
      activeTrackId = null;
      isPlaying = false;
      isBuffering = false;
    } else if (flushOptions.completed) {
      isPlaying = false;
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
      const liveDelta = playingSinceMs !== null ? Math.max(0, (now() - playingSinceMs) / 1000) : 0;
      return roundToTenth(accumulatedSeconds + liveDelta);
    },

    selectTrack(trackId: string | null): FlushedPlayEvent | null {
      const flushed = activeTrackId !== null ? flush({ completed: false, resetTrack: true }) : null;
      activeTrackId = trackId;
      accumulatedSeconds = 0;
      playingSinceMs = null;
      isPlaying = false;
      isBuffering = false;
      return flushed;
    },

    onPlay(): void {
      isPlaying = true;
      resumeTimerIfActive();
    },

    onPlaying(): void {
      isPlaying = true;
      isBuffering = false;
      resumeTimerIfActive();
    },

    onPause(): void {
      snapshotElapsed();
      isPlaying = false;
    },

    onWaiting(): void {
      snapshotElapsed();
      isBuffering = true;
    },

    onCanPlay(): void {
      isBuffering = false;
      resumeTimerIfActive();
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
