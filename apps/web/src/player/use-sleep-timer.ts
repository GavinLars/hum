import { type MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isIosWebKit } from "./web-audio-eq";

export const SLEEP_TIMER_FADE_DURATION_MS = 5_000;
const SLEEP_TIMER_TICK_MS = 200;

export const SLEEP_TIMER_PRESETS = ["off", 15, 30, 45, 60, "end_of_track"] as const;
export type SleepTimerPreset = (typeof SLEEP_TIMER_PRESETS)[number];
export type SleepTimerMode = "off" | "countdown" | "end_of_track";

export interface SleepTimerState {
  readonly mode: SleepTimerMode;
  readonly preset: SleepTimerPreset;
  readonly remainingSeconds: number | null;
  readonly isFadingOut: boolean;
  readonly label: string | null;
}

export interface SleepTimerController {
  readonly state: SleepTimerState;
  setPreset(preset: SleepTimerPreset): void;
  cancel(): void;
}

export interface SleepTimerAudioTarget {
  volume: number;
  readonly paused: boolean;
  pause(): void;
}

export interface SleepTimerEngineOptions {
  readonly getAudio: () => SleepTimerAudioTarget | null;
  readonly getUserVolume: () => number;
  readonly onStateChange?: ((state: SleepTimerState) => void) | undefined;
  readonly onExpired?: ((notice: string) => void) | undefined;
  readonly onBeforeFadeOrExpire?: (() => void) | undefined;
  readonly isIos?: boolean | undefined;
  readonly now?: (() => number) | undefined;
}

export interface SleepTimerEngine {
  getState(): SleepTimerState;
  setPreset(preset: SleepTimerPreset): void;
  cancel(): void;
  consumeEndOfTrackExpiry(): boolean;
  syncNow(): void;
  notifyUserVolumeChanged(nextVolume: number): void;
  dispose(): void;
}

export interface UseSleepTimerParams {
  readonly audioRef: MutableRefObject<SleepTimerAudioTarget | null>;
  readonly getUserVolume: () => number;
  readonly onExpired?: ((notice: string) => void) | undefined;
  readonly onBeforeFadeOrExpire?: (() => void) | undefined;
  readonly isIos?: boolean | undefined;
  readonly now?: (() => number) | undefined;
}

export interface UseSleepTimerResult {
  readonly controller: SleepTimerController;
  readonly consumeEndOfTrackExpiry: () => boolean;
  readonly notifyUserVolumeChanged: (nextVolume: number) => void;
}

export function formatSleepTimerLabel(
  mode: SleepTimerMode,
  remainingSeconds: number | null,
): string | null {
  if (mode === "off") {
    return null;
  }
  if (mode === "end_of_track") {
    return "End";
  }
  if (remainingSeconds === null || !Number.isFinite(remainingSeconds)) {
    return null;
  }
  const clamped = Math.max(0, Math.ceil(remainingSeconds));
  if (clamped >= 60) {
    return `${Math.ceil(clamped / 60)}m`;
  }
  return `${Math.max(1, clamped)}s`;
}

export const OFF_SLEEP_TIMER_STATE: SleepTimerState = {
  mode: "off",
  preset: "off",
  remainingSeconds: null,
  isFadingOut: false,
  label: null,
};

/**
 * Headless cross-platform `SleepTimer` engine.
 * - Desktop (`!isIosWebKit()`): smoothly ramps `<audio>.volume` down over the final 5s,
 *   pauses, and restores the user's volume for the next session.
 * - iOS WebKit: pauses cleanly at timer expiry (or synchronously on `ended` in
 *   `end_of_track` mode) without touching `AudioContext` or `<audio>.volume`.
 */
export function createSleepTimerEngine(options: SleepTimerEngineOptions): SleepTimerEngine {
  const isIos = options.isIos ?? isIosWebKit();
  const now = options.now ?? (() => Date.now());

  let state: SleepTimerState = OFF_SLEEP_TIMER_STATE;
  let expiresAtMs: number | null = null;
  let fadeBaseVolume: number | null = null;
  let intervalId: ReturnType<typeof setInterval> | null = null;

  function emitState(next: SleepTimerState): void {
    if (
      state.mode === next.mode &&
      state.preset === next.preset &&
      state.remainingSeconds === next.remainingSeconds &&
      state.isFadingOut === next.isFadingOut &&
      state.label === next.label
    ) {
      return;
    }
    state = next;
    options.onStateChange?.(state);
  }

  function clearTick(): void {
    if (intervalId !== null) {
      clearInterval(intervalId);
      intervalId = null;
    }
  }

  function restoreFadeVolumeIfNeeded(): void {
    if (isIos || fadeBaseVolume === null) {
      fadeBaseVolume = null;
      return;
    }
    const audio = options.getAudio();
    if (audio) {
      audio.volume = Math.max(0, Math.min(1, fadeBaseVolume));
    }
    fadeBaseVolume = null;
  }

  function tick(): void {
    if (state.mode !== "countdown" || expiresAtMs === null) {
      clearTick();
      return;
    }

    const remainingMs = expiresAtMs - now();
    if (remainingMs <= 0) {
      clearTick();
      options.onBeforeFadeOrExpire?.();
      const audio = options.getAudio();
      const restoreVol = fadeBaseVolume ?? options.getUserVolume();
      if (audio) {
        audio.pause();
        if (!isIos) {
          audio.volume = Math.max(0, Math.min(1, restoreVol));
        }
      }
      fadeBaseVolume = null;
      expiresAtMs = null;
      emitState(OFF_SLEEP_TIMER_STATE);
      options.onExpired?.("Sleep timer paused playback");
      return;
    }

    const isFadingOut = !isIos && remainingMs <= SLEEP_TIMER_FADE_DURATION_MS;
    if (isFadingOut) {
      if (fadeBaseVolume === null) {
        options.onBeforeFadeOrExpire?.();
        fadeBaseVolume = Math.max(0, Math.min(1, options.getUserVolume()));
      }
      const audio = options.getAudio();
      if (audio && !audio.paused) {
        const factor = Math.max(0, Math.min(1, remainingMs / SLEEP_TIMER_FADE_DURATION_MS));
        audio.volume = fadeBaseVolume * factor;
      }
    }

    const remainingSeconds = Math.ceil(remainingMs / 1000);
    emitState({
      ...state,
      remainingSeconds,
      isFadingOut,
      label: formatSleepTimerLabel("countdown", remainingSeconds),
    });
  }

  function cancel(): void {
    clearTick();
    restoreFadeVolumeIfNeeded();
    expiresAtMs = null;
    emitState(OFF_SLEEP_TIMER_STATE);
  }

  function setPreset(preset: SleepTimerPreset): void {
    clearTick();
    restoreFadeVolumeIfNeeded();
    if (preset === "off") {
      expiresAtMs = null;
      emitState(OFF_SLEEP_TIMER_STATE);
      return;
    }
    if (preset === "end_of_track") {
      options.onBeforeFadeOrExpire?.();
      expiresAtMs = null;
      emitState({
        mode: "end_of_track",
        preset: "end_of_track",
        remainingSeconds: null,
        isFadingOut: false,
        label: formatSleepTimerLabel("end_of_track", null),
      });
      return;
    }

    const durationSeconds = preset * 60;
    expiresAtMs = now() + durationSeconds * 1000;
    emitState({
      mode: "countdown",
      preset,
      remainingSeconds: durationSeconds,
      isFadingOut: false,
      label: formatSleepTimerLabel("countdown", durationSeconds),
    });
    intervalId = setInterval(tick, SLEEP_TIMER_TICK_MS);
  }

  function consumeEndOfTrackExpiry(): boolean {
    if (state.mode === "end_of_track") {
      clearTick();
      options.onBeforeFadeOrExpire?.();
      fadeBaseVolume = null;
      expiresAtMs = null;
      emitState(OFF_SLEEP_TIMER_STATE);
      options.onExpired?.("Sleep timer paused at end of track");
      return true;
    }
    // On iOS WebKit background/lock-screen, `setInterval` may be suspended past timer expiry;
    // catch expired countdowns synchronously inside `<audio>` `ended` so playback pauses cleanly.
    if (state.mode === "countdown" && expiresAtMs !== null && now() >= expiresAtMs) {
      clearTick();
      options.onBeforeFadeOrExpire?.();
      restoreFadeVolumeIfNeeded();
      expiresAtMs = null;
      emitState(OFF_SLEEP_TIMER_STATE);
      options.onExpired?.("Sleep timer paused playback");
      return true;
    }
    return false;
  }

  function syncNow(): void {
    if (state.mode === "countdown") {
      tick();
    }
  }

  function notifyUserVolumeChanged(nextVolume: number): void {
    if (fadeBaseVolume !== null) {
      fadeBaseVolume = Math.max(0, Math.min(1, nextVolume));
    }
  }

  function dispose(): void {
    clearTick();
    restoreFadeVolumeIfNeeded();
  }

  return {
    getState: () => state,
    setPreset,
    cancel,
    consumeEndOfTrackExpiry,
    syncNow,
    notifyUserVolumeChanged,
    dispose,
  };
}

export function useSleepTimer(params: UseSleepTimerParams): UseSleepTimerResult {
  const { audioRef, getUserVolume, onExpired, onBeforeFadeOrExpire, isIos, now } = params;
  const getUserVolumeRef = useRef(getUserVolume);
  getUserVolumeRef.current = getUserVolume;
  const onExpiredRef = useRef(onExpired);
  onExpiredRef.current = onExpired;
  const onBeforeFadeOrExpireRef = useRef(onBeforeFadeOrExpire);
  onBeforeFadeOrExpireRef.current = onBeforeFadeOrExpire;

  const [state, setState] = useState<SleepTimerState>(OFF_SLEEP_TIMER_STATE);

  const engineRef = useRef<SleepTimerEngine | null>(null);
  if (engineRef.current === null) {
    engineRef.current = createSleepTimerEngine({
      getAudio: () => audioRef.current,
      getUserVolume: () => getUserVolumeRef.current(),
      onStateChange: setState,
      onExpired: (notice) => onExpiredRef.current?.(notice),
      onBeforeFadeOrExpire: () => onBeforeFadeOrExpireRef.current?.(),
      isIos,
      now,
    });
  }

  useEffect(() => {
    const engine = engineRef.current;
    const handleVisibilityChange = (): void => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        engine?.syncNow();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    return () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      engine?.dispose();
    };
  }, []);

  const setPreset = useCallback((preset: SleepTimerPreset): void => {
    engineRef.current?.setPreset(preset);
  }, []);

  const cancel = useCallback((): void => {
    engineRef.current?.cancel();
  }, []);

  const consumeEndOfTrackExpiry = useCallback((): boolean => {
    return engineRef.current?.consumeEndOfTrackExpiry() ?? false;
  }, []);

  const notifyUserVolumeChanged = useCallback((nextVolume: number): void => {
    engineRef.current?.notifyUserVolumeChanged(nextVolume);
  }, []);

  const controller = useMemo<SleepTimerController>(
    () => ({
      state,
      setPreset,
      cancel,
    }),
    [cancel, setPreset, state],
  );

  return {
    controller,
    consumeEndOfTrackExpiry,
    notifyUserVolumeChanged,
  };
}
