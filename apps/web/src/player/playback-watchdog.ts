export const DEFAULT_WATCHDOG_INTERVAL_MS = 2500;
export const DEFAULT_WATCHDOG_MAX_STALL_TICKS = 2;
const PROGRESS_EPSILON_SECONDS = 0.05;

export interface WatchdogAudioElement {
  readonly src: string;
  readonly paused: boolean;
  readonly ended: boolean;
  currentTime: number;
  readonly duration: number;
  load(): void;
  addEventListener(
    type: "loadedmetadata",
    listener: () => void,
    options?: { readonly once?: boolean },
  ): void;
}

export interface PlaybackWatchdogOptions {
  readonly audio: WatchdogAudioElement;
  readonly isPlaying: () => boolean;
  readonly getLoadedTrackId: () => string | null;
  readonly getLoadNonce: () => number;
  readonly getLastKnownTime: () => number;
  readonly startPlayback: () => void;
  readonly onRecover?: ((restoreTime: number) => void) | undefined;
  readonly intervalMs?: number | undefined;
  readonly maxStallTicks?: number | undefined;
}

export interface PlaybackWatchdog {
  start(): void;
  stop(): void;
  onProgress(currentTime: number): void;
  dispose(): void;
}

/**
 * Lightweight playback-progress watchdog that detects silent stalls (e.g. iOS WebKit
 * silent-start or suspended audio session where `isPlaying && !paused && !ended` yet
 * `currentTime` stops advancing) and performs at most one clean recovery per track load.
 */
export function createPlaybackWatchdog(options: PlaybackWatchdogOptions): PlaybackWatchdog {
  const intervalMs = options.intervalMs ?? DEFAULT_WATCHDOG_INTERVAL_MS;
  const maxStallTicks = Math.max(1, options.maxStallTicks ?? DEFAULT_WATCHDOG_MAX_STALL_TICKS);

  let timerId: ReturnType<typeof setInterval> | null = null;
  let lastObservedNonce: number | null = null;
  let lastObservedTime: number | null = null;
  let stalledTicks = 0;
  let recoveredLoadNonce: number | null = null;

  function resetObservation(): void {
    lastObservedNonce = options.getLoadNonce();
    lastObservedTime = Number.isFinite(options.audio.currentTime) ? options.audio.currentTime : 0;
    stalledTicks = 0;
  }

  function stop(): void {
    if (timerId !== null) {
      clearInterval(timerId);
      timerId = null;
    }
    stalledTicks = 0;
    lastObservedTime = null;
  }

  function attemptRecovery(expectedNonce: number): void {
    const { audio } = options;
    if (audio.src.length === 0) {
      return;
    }
    const restoreTime =
      Number.isFinite(audio.currentTime) && audio.currentTime > 0
        ? audio.currentTime
        : Math.max(0, options.getLastKnownTime());

    recoveredLoadNonce = expectedNonce;
    stalledTicks = 0;
    options.onRecover?.(restoreTime);

    if (restoreTime > 0) {
      const restorePosition = (): void => {
        if (options.getLoadNonce() !== expectedNonce) {
          return;
        }
        const maxDur =
          Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : restoreTime;
        audio.currentTime = Math.min(restoreTime, maxDur);
      };
      audio.addEventListener("loadedmetadata", restorePosition, { once: true });
    }

    audio.load();
    options.startPlayback();
  }

  function tick(): void {
    const { audio } = options;
    const loadedTrackId = options.getLoadedTrackId();
    if (!options.isPlaying() || audio.paused || audio.ended || loadedTrackId === null) {
      stop();
      return;
    }

    const currentNonce = options.getLoadNonce();
    const currentTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;

    if (lastObservedNonce !== currentNonce || lastObservedTime === null) {
      lastObservedNonce = currentNonce;
      lastObservedTime = currentTime;
      stalledTicks = 0;
      return;
    }

    if (Math.abs(currentTime - lastObservedTime) >= PROGRESS_EPSILON_SECONDS) {
      lastObservedTime = currentTime;
      stalledTicks = 0;
      return;
    }

    stalledTicks += 1;
    if (stalledTicks >= maxStallTicks && recoveredLoadNonce !== currentNonce) {
      attemptRecovery(currentNonce);
    }
  }

  return {
    start(): void {
      const currentNonce = options.getLoadNonce();
      if (timerId !== null) {
        if (lastObservedNonce !== currentNonce) {
          resetObservation();
        }
        return;
      }
      resetObservation();
      timerId = setInterval(tick, intervalMs);
    },

    stop,

    onProgress(currentTime: number): void {
      if (!Number.isFinite(currentTime)) {
        return;
      }
      const currentNonce = options.getLoadNonce();
      if (
        lastObservedNonce !== currentNonce ||
        lastObservedTime === null ||
        Math.abs(currentTime - lastObservedTime) >= PROGRESS_EPSILON_SECONDS
      ) {
        lastObservedNonce = currentNonce;
        lastObservedTime = currentTime;
        stalledTicks = 0;
      }
    },

    dispose(): void {
      stop();
      recoveredLoadNonce = null;
      lastObservedNonce = null;
    },
  };
}
