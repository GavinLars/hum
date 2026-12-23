import {
  type StreamAudioVariant,
  type Track,
  type TrackAudioAnalysis,
  clampEqDb,
  computeEffectiveEq,
  dbToLinearGain,
  isTrackHiddenInFamilyMode,
} from "@hum/domain";
import type { AudioElementLike } from "./audio-events";
import { resolveStreamVariantForPlayer } from "./family-mode-queue";
import type { PlaybackAudioSource } from "./playback-log";
import { type PlaybackQueueState, advancePlaybackQueue, getCurrentTrackId } from "./playback-queue";
import type { SleepTimerMode } from "./use-sleep-timer";
import type { ScheduleCrossfadeOptions } from "./web-audio-eq";

export const MAX_CROSSFADE_TRACK_RATIO = 0.35;
export const MIN_EFFECTIVE_CROSSFADE_SECONDS = 0.5;
export const MAX_SMART_SILENCE_TRIM_SECONDS = 15;
export const PRE_STAGE_LEAD_SECONDS = 12;

export interface CrossfadeAudioElement extends AudioElementLike {
  volume: number;
  muted: boolean;
  preload?: string;
  removeAttribute?(qualifiedName: string): void;
}

export type CrossfadePhase = "idle" | "staging" | "crossfading";

export interface CrossfadeConfigSnapshot {
  readonly crossfadeSeconds: number;
  readonly smartCrossfade: boolean;
  readonly eqEnabled: boolean;
  readonly loudnessNormalizationEnabled: boolean;
}

export interface CrossfadeDeckPromotion<
  TAudio extends CrossfadeAudioElement = CrossfadeAudioElement,
> {
  readonly oldAudio: TAudio;
  readonly newAudio: TAudio;
  readonly nextQueueState: PlaybackQueueState;
  readonly nextTrack: Track;
  readonly nextVariant: StreamAudioVariant;
  readonly nextSource: PlaybackAudioSource;
  readonly nextBlobUrl: string | null;
  readonly outgoingEndedTimeSeconds: number;
}

export interface CrossfadeWebAudioBridge<
  TAudio extends CrossfadeAudioElement = CrossfadeAudioElement,
> {
  attachDualDecks(primaryAudio: TAudio, secondaryAudio: TAudio): boolean;
  scheduleCrossfade(
    fromAudio: TAudio,
    toAudio: TAudio,
    durationSeconds: number,
    options?: ScheduleCrossfadeOptions,
  ): boolean;
  completeCrossfade(activeAudio: TAudio, inactiveAudio: TAudio): void;
  cancelCrossfade(activeAudio: TAudio, inactiveAudio: TAudio): void;
}

export interface DesktopCrossfadeEngineOptions<
  TAudio extends CrossfadeAudioElement = CrossfadeAudioElement,
> {
  readonly webAudioEngine: CrossfadeWebAudioBridge<TAudio>;
  readonly createStagingAudio: () => TAudio;
  readonly getActiveAudio: () => TAudio | null;
  readonly getQueueState: () => PlaybackQueueState;
  readonly getTrackById: (trackId: string) => Track | null;
  readonly getLoadedTrackId: () => string | null;
  readonly getFamilyMode: () => boolean;
  readonly getSleepTimerState: () => {
    readonly mode: SleepTimerMode;
    readonly isFadingOut: boolean;
  };
  readonly getConfig: () => CrossfadeConfigSnapshot;
  readonly getVolumeAndMuted: () => { readonly volume: number; readonly muted: boolean };
  readonly getTrackStreamUrl: (
    trackId: string,
    streamOptions?: { readonly variant: StreamAudioVariant },
  ) => string;
  readonly resolveOfflineAudioUrl?:
    | ((trackId: string, variant: StreamAudioVariant) => Promise<string | null>)
    | undefined;
  readonly isOfflineWithoutSwController?: (() => boolean) | undefined;
  readonly getTrackAudioAnalysis?:
    | ((trackId: string, signal?: AbortSignal) => Promise<TrackAudioAnalysis | null>)
    | undefined;
  readonly onPromoteDeck: (promotion: CrossfadeDeckPromotion<TAudio>) => void;
  readonly isIosWebKit?: (() => boolean) | undefined;
}

export interface DesktopCrossfadeEngine<
  TAudio extends CrossfadeAudioElement = CrossfadeAudioElement,
> {
  getPhase(): CrossfadePhase;
  getStagingAudio(): TAudio | null;
  onTimeUpdate(currentTimeSeconds: number, durationSeconds: number): void;
  syncVolumeAndMuted(volume: number, muted: boolean): void;
  completeIfInFlight(): boolean;
  cancel(): void;
  dispose(): void;
}

export interface CrossfadePlanInput {
  readonly requestedCrossfadeSeconds: number;
  readonly smartCrossfade: boolean;
  readonly outgoingDurationSeconds: number;
  readonly incomingDurationSeconds: number;
  readonly outgoingOutroSilenceMs?: number | null | undefined;
  readonly incomingIntroSilenceMs?: number | null | undefined;
}

export type CrossfadePlan =
  | {
      readonly enabled: false;
      readonly reason: "disabled" | "unknown-duration" | "track-too-short";
    }
  | {
      readonly enabled: true;
      readonly effectiveCrossfadeSeconds: number;
      readonly outroTrimSeconds: number;
      readonly incomingCueSeconds: number;
      readonly fadeStartTimeSeconds: number;
      readonly preStageTimeSeconds: number;
    };

function normalizePositiveSecondsFromMs(ms: number | null | undefined): number {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) {
    return 0;
  }
  return ms / 1000;
}

/**
 * Pure deterministic crossfade cue planner.
 * Enforces the 35% short-track safety ceiling on both outgoing and incoming tracks
 * (including smart `outroSilenceMs`/`introSilenceMs` trimming) so short interludes
 * are never overlapped or trimmed past 35% of their duration.
 */
export function computeCrossfadePlan(input: CrossfadePlanInput): CrossfadePlan {
  const {
    requestedCrossfadeSeconds,
    smartCrossfade,
    outgoingDurationSeconds,
    incomingDurationSeconds,
  } = input;

  if (!Number.isFinite(requestedCrossfadeSeconds) || requestedCrossfadeSeconds <= 0) {
    return { enabled: false, reason: "disabled" };
  }
  if (
    !Number.isFinite(outgoingDurationSeconds) ||
    outgoingDurationSeconds <= 0 ||
    !Number.isFinite(incomingDurationSeconds) ||
    incomingDurationSeconds <= 0
  ) {
    return { enabled: false, reason: "unknown-duration" };
  }

  const maxOutgoingBudget = outgoingDurationSeconds * MAX_CROSSFADE_TRACK_RATIO;
  const maxIncomingBudget = incomingDurationSeconds * MAX_CROSSFADE_TRACK_RATIO;
  const effectiveCrossfadeSeconds = Math.min(
    requestedCrossfadeSeconds,
    maxOutgoingBudget,
    maxIncomingBudget,
  );

  if (effectiveCrossfadeSeconds < MIN_EFFECTIVE_CROSSFADE_SECONDS) {
    return { enabled: false, reason: "track-too-short" };
  }

  let outroTrimSeconds = 0;
  let incomingCueSeconds = 0;

  if (smartCrossfade) {
    const rawOutroSec = normalizePositiveSecondsFromMs(input.outgoingOutroSilenceMs);
    const remainingOutgoingBudget = Math.max(0, maxOutgoingBudget - effectiveCrossfadeSeconds);
    outroTrimSeconds = Math.min(
      rawOutroSec,
      MAX_SMART_SILENCE_TRIM_SECONDS,
      remainingOutgoingBudget,
    );

    const rawIntroSec = normalizePositiveSecondsFromMs(input.incomingIntroSilenceMs);
    const remainingIncomingBudget = Math.max(0, maxIncomingBudget - effectiveCrossfadeSeconds);
    incomingCueSeconds = Math.min(
      rawIntroSec,
      MAX_SMART_SILENCE_TRIM_SECONDS,
      remainingIncomingBudget,
    );
  }

  const fadeStartTimeSeconds = Math.max(
    0,
    outgoingDurationSeconds - outroTrimSeconds - effectiveCrossfadeSeconds,
  );
  const preStageLead = Math.max(PRE_STAGE_LEAD_SECONDS, effectiveCrossfadeSeconds + 4);
  const preStageTimeSeconds = Math.max(0, fadeStartTimeSeconds - preStageLead);

  return {
    enabled: true,
    effectiveCrossfadeSeconds,
    outroTrimSeconds,
    incomingCueSeconds,
    fadeStartTimeSeconds,
    preStageTimeSeconds,
  };
}

export interface CrossfadeNextCandidate {
  readonly nextQueueState: PlaybackQueueState;
  readonly nextTrack: Track;
  readonly variant: StreamAudioVariant;
  readonly streamOptions: { readonly variant: StreamAudioVariant } | undefined;
}

/**
 * Resolves the next queue track eligible for Deck B crossfade staging.
 * Returns `null` when Repeat One is active, at end of queue, or when the next track
 * is hidden under fail-closed `FamilyMode`. Always resolves stream variant through
 * `resolveStreamVariantForPlayer`.
 */
export function resolveCrossfadeNextCandidate(
  queueState: PlaybackQueueState,
  getTrackById: (trackId: string) => Track | null,
  familyMode: boolean,
): CrossfadeNextCandidate | null {
  if (queueState.queue.repeatMode === "one") {
    return null;
  }
  const currentTrackId = getCurrentTrackId(queueState.queue);
  if (!currentTrackId) {
    return null;
  }
  const nextQueueState = advancePlaybackQueue(queueState, "ended");
  const nextTrackId = getCurrentTrackId(nextQueueState.queue);
  if (
    !nextTrackId ||
    (nextTrackId === currentTrackId &&
      nextQueueState.queue.currentIndex === queueState.queue.currentIndex)
  ) {
    return null;
  }
  const nextTrack = getTrackById(nextTrackId);
  if (!nextTrack) {
    return null;
  }
  if (isTrackHiddenInFamilyMode(nextTrack, familyMode)) {
    return null;
  }
  const { variant, streamOptions } = resolveStreamVariantForPlayer(nextTrack, familyMode);
  return {
    nextQueueState,
    nextTrack,
    variant,
    streamOptions,
  };
}

/**
 * Computes the relative linear gain multiplier for incoming Deck B so both tracks
 * stay loudness-matched through the shared EQ/Loudness graph during overlap.
 */
export function computeIncomingLoudnessScale(
  fromAnalysis: TrackAudioAnalysis | null | undefined,
  toAnalysis: TrackAudioAnalysis | null | undefined,
  loudnessNormalizationEnabled: boolean,
  eqEnabled: boolean,
): number {
  if (!eqEnabled || !loudnessNormalizationEnabled) {
    return 1;
  }
  const fromPreampDb = computeEffectiveEq(null, null, {
    trackAnalysis: fromAnalysis ?? null,
    loudnessNormalizationEnabled: true,
  }).preampDb;
  const toPreampDb = computeEffectiveEq(null, null, {
    trackAnalysis: toAnalysis ?? null,
    loudnessNormalizationEnabled: true,
  }).preampDb;
  return dbToLinearGain(clampEqDb(toPreampDb - fromPreampDb));
}

export interface SwappableAudioAdapter extends AudioElementLike {
  getActiveAudio(): AudioElementLike;
  swapTo(nextAudio: AudioElementLike): void;
}

interface RegisteredListener {
  readonly type: string;
  readonly original: () => void;
  readonly bound: () => void;
  readonly options: { readonly once?: boolean } | undefined;
}

/**
 * Stable `AudioElementLike` facade for `attachAudioElementListeners` that allows
 * Desktop crossfade to seamlessly promote Deck B -> active Deck A without tearing
 * down or re-mounting `ListeningTracker`, watchdog, or MediaSession hooks.
 * On iOS WebKit, `swapTo` is never invoked so the single native `<audio>` stays untouched.
 */
export function createSwappableAudioAdapter(initialAudio: AudioElementLike): SwappableAudioAdapter {
  let active = initialAudio;
  const listeners: RegisteredListener[] = [];

  return {
    get src() {
      return active.src;
    },
    set src(value: string) {
      active.src = value;
    },
    get currentTime() {
      return active.currentTime;
    },
    set currentTime(value: number) {
      active.currentTime = value;
    },
    get duration() {
      return active.duration;
    },
    get paused() {
      return active.paused;
    },
    get ended() {
      return active.ended;
    },
    get muted() {
      return active.muted;
    },
    get volume() {
      return active.volume;
    },
    get playbackRate() {
      return active.playbackRate;
    },
    get readyState() {
      return active.readyState;
    },
    get networkState() {
      return active.networkState;
    },
    get error() {
      return active.error;
    },
    load(): void {
      active.load();
    },
    pause(): void {
      active.pause();
    },
    play(): Promise<void> | undefined {
      return active.play();
    },
    addEventListener(
      type: string,
      listener: () => void,
      options?: { readonly once?: boolean },
    ): void {
      const bound = options?.once
        ? (): void => {
            const idx = listeners.findIndex(
              (entry) => entry.type === type && entry.original === listener,
            );
            if (idx >= 0) {
              listeners.splice(idx, 1);
            }
            listener();
          }
        : listener;
      listeners.push({ type, original: listener, bound, options });
      active.addEventListener(type, bound, options);
    },
    removeEventListener(type: string, listener: () => void): void {
      for (let i = listeners.length - 1; i >= 0; i -= 1) {
        const entry = listeners[i];
        if (entry && entry.type === type && entry.original === listener) {
          active.removeEventListener(type, entry.bound);
          listeners.splice(i, 1);
        }
      }
    },
    getActiveAudio(): AudioElementLike {
      return active;
    },
    swapTo(nextAudio: AudioElementLike): void {
      if (nextAudio === active) {
        return;
      }
      for (const entry of listeners) {
        active.removeEventListener(entry.type, entry.bound);
      }
      active = nextAudio;
      for (const entry of listeners) {
        active.addEventListener(entry.type, entry.bound, entry.options);
      }
    },
  };
}
