import type { StreamAudioVariant, Track } from "@hum/domain";
import { type MutableRefObject, useCallback, useEffect, useRef } from "react";
import type { HumApiClient } from "../api/client";
import {
  type CrossfadeDeckPromotion,
  type DesktopCrossfadeEngine,
  type SwappableAudioAdapter,
  createDesktopCrossfadeEngine,
} from "./crossfade-engine";
import type { FlushedPlayEvent, ListeningTracker } from "./listening-tracker";
import { updateMediaSessionPlaybackState, updateMediaSessionPosition } from "./media-session";
import type { PlaybackAudioSource } from "./playback-log";
import type { PlaybackQueueState } from "./playback-queue";
import type { SleepTimerState } from "./use-sleep-timer";
import type { WebAudioEqEngine } from "./web-audio-eq";

export interface UseCrossfadeEngineParams {
  readonly apiClientRef: MutableRefObject<HumApiClient>;
  readonly audioRef: MutableRefObject<HTMLAudioElement | null>;
  readonly swappableAudioRef: MutableRefObject<SwappableAudioAdapter | null>;
  readonly webAudioEngine: WebAudioEqEngine;
  readonly queueStateRef: MutableRefObject<PlaybackQueueState>;
  readonly tracksByIdRef: MutableRefObject<ReadonlyMap<string, Track>>;
  readonly loadedTrackIdRef: MutableRefObject<string | null>;
  readonly loadedVariantRef: MutableRefObject<StreamAudioVariant>;
  readonly activeBlobUrlRef: MutableRefObject<string | null>;
  readonly activeSourceRef: MutableRefObject<PlaybackAudioSource>;
  readonly offlineFallbackTriedTrackRef: MutableRefObject<string | null>;
  readonly loadNonceRef: MutableRefObject<number>;
  readonly lastKnownTimeRef: MutableRefObject<number>;
  readonly familyModeRef: MutableRefObject<boolean>;
  readonly volumeRef: MutableRefObject<number>;
  readonly mutedRef: MutableRefObject<boolean>;
  readonly listeningTrackerRef: MutableRefObject<ListeningTracker | null>;
  readonly resolveOfflineAudioUrlRef: MutableRefObject<
    ((trackId: string, variant?: StreamAudioVariant) => Promise<string | null>) | undefined
  >;
  readonly isAuthenticatedRef: MutableRefObject<boolean>;
  readonly isOnlineRef: MutableRefObject<boolean>;
  readonly sleepTimerStateRef: MutableRefObject<SleepTimerState>;
  readonly crossfadeSeconds: number;
  readonly smartCrossfade: boolean;
  readonly getEqLoudnessState?:
    | (() => { readonly eqEnabled: boolean; readonly loudnessNormalizationEnabled: boolean })
    | undefined;
  readonly familyMode: boolean;
  readonly repeatMode: PlaybackQueueState["queue"]["repeatMode"];
  readonly revokeActiveBlobUrl: () => void;
  readonly emitPlayEvent: (event: FlushedPlayEvent | null, keepalive?: boolean) => void;
  readonly setMediaSessionTrack: (track: Track | null) => void;
  readonly commitQueueState: (next: PlaybackQueueState) => void;
  readonly setCurrentTime: (seconds: number) => void;
  readonly setDuration: (seconds: number) => void;
  readonly setIsPlaying: (playing: boolean) => void;
  readonly setIsBuffering: (buffering: boolean) => void;
  readonly setErrorMessage: (message: string | null) => void;
}

export interface CrossfadeHookController {
  readonly onTimeProgress: (currentTime: number, duration: number) => void;
  readonly onBeforeEnded: () => boolean;
  readonly cancel: () => void;
  readonly syncVolumeAndMuted: (volume: number, muted: boolean) => void;
}

/**
 * Thin React composition hook around `createDesktopCrossfadeEngine`.
 * Keeps `use-audio-player.ts` clean while handling Deck B -> Deck A promotion,
 * MediaSession/PlayEvent handoff, and immediate cancellation on Repeat One / FamilyMode / disable.
 */
export function useCrossfadeEngine(params: UseCrossfadeEngineParams): CrossfadeHookController {
  const configRef = useRef({
    crossfadeSeconds: params.crossfadeSeconds,
    smartCrossfade: params.smartCrossfade,
    getEqLoudnessState: params.getEqLoudnessState,
  });
  configRef.current = {
    crossfadeSeconds: params.crossfadeSeconds,
    smartCrossfade: params.smartCrossfade,
    getEqLoudnessState: params.getEqLoudnessState,
  };

  const callbacksRef = useRef({
    revokeActiveBlobUrl: params.revokeActiveBlobUrl,
    emitPlayEvent: params.emitPlayEvent,
    setMediaSessionTrack: params.setMediaSessionTrack,
    commitQueueState: params.commitQueueState,
    setCurrentTime: params.setCurrentTime,
    setDuration: params.setDuration,
    setIsPlaying: params.setIsPlaying,
    setIsBuffering: params.setIsBuffering,
    setErrorMessage: params.setErrorMessage,
  });
  callbacksRef.current = {
    revokeActiveBlobUrl: params.revokeActiveBlobUrl,
    emitPlayEvent: params.emitPlayEvent,
    setMediaSessionTrack: params.setMediaSessionTrack,
    commitQueueState: params.commitQueueState,
    setCurrentTime: params.setCurrentTime,
    setDuration: params.setDuration,
    setIsPlaying: params.setIsPlaying,
    setIsBuffering: params.setIsBuffering,
    setErrorMessage: params.setErrorMessage,
  };

  const handlePromoteDeck = useCallback(
    (promotion: CrossfadeDeckPromotion<HTMLAudioElement>): void => {
      const cb = callbacksRef.current;
      const {
        newAudio,
        nextQueueState,
        nextTrack,
        nextVariant,
        nextSource,
        nextBlobUrl,
        outgoingEndedTimeSeconds,
      } = promotion;

      // 1. Flush completed PlayEvent for outgoing Track A (exactly once) and start tracking Track B.
      cb.emitPlayEvent(
        params.listeningTrackerRef.current?.flush({
          completed: true,
          mediaCurrentTimeSeconds: outgoingEndedTimeSeconds,
        }) ?? null,
      );
      const nextDuration =
        Number.isFinite(newAudio.duration) && newAudio.duration > 0
          ? newAudio.duration
          : nextTrack.durationSeconds;
      params.listeningTrackerRef.current?.selectTrack(nextTrack.id, nextDuration);
      params.listeningTrackerRef.current?.onVolumeChange(
        newAudio.muted,
        newAudio.volume,
        newAudio.currentTime,
      );
      if (!newAudio.paused) {
        params.listeningTrackerRef.current?.onPlaying(newAudio.currentTime);
      }

      // 2. Promote Deck B to active Deck A across refs and the swappable listener adapter.
      params.loadNonceRef.current += 1;
      cb.revokeActiveBlobUrl();
      params.activeBlobUrlRef.current = nextBlobUrl;
      params.activeSourceRef.current = nextSource;
      params.offlineFallbackTriedTrackRef.current = null;
      params.loadedTrackIdRef.current = nextTrack.id;
      params.loadedVariantRef.current = nextVariant;
      params.lastKnownTimeRef.current = Number.isFinite(newAudio.currentTime)
        ? newAudio.currentTime
        : 0;

      params.audioRef.current = newAudio;
      params.swappableAudioRef.current?.swapTo(newAudio);

      // 3. Sync MediaSession and React UI state.
      cb.setMediaSessionTrack(nextTrack);
      updateMediaSessionPlaybackState(newAudio.paused ? "paused" : "playing");
      if (nextDuration > 0) {
        updateMediaSessionPosition(nextDuration, newAudio.currentTime, newAudio.playbackRate);
      }
      cb.setErrorMessage(null);
      cb.setCurrentTime(params.lastKnownTimeRef.current);
      cb.setDuration(nextDuration);
      cb.setIsPlaying(!newAudio.paused);
      cb.setIsBuffering(false);
      cb.commitQueueState(nextQueueState);
    },
    [
      params.activeBlobUrlRef,
      params.activeSourceRef,
      params.audioRef,
      params.lastKnownTimeRef,
      params.listeningTrackerRef,
      params.loadNonceRef,
      params.loadedTrackIdRef,
      params.loadedVariantRef,
      params.offlineFallbackTriedTrackRef,
      params.swappableAudioRef,
    ],
  );

  const engineRef = useRef<DesktopCrossfadeEngine<HTMLAudioElement> | null>(null);
  if (engineRef.current === null) {
    engineRef.current = createDesktopCrossfadeEngine<HTMLAudioElement>({
      webAudioEngine: params.webAudioEngine,
      createStagingAudio: (): HTMLAudioElement => {
        const audio = new Audio();
        audio.preload = "auto";
        audio.volume = params.volumeRef.current;
        audio.muted = params.mutedRef.current;
        return audio;
      },
      getActiveAudio: () => params.audioRef.current,
      getQueueState: () => params.queueStateRef.current,
      getTrackById: (trackId) => params.tracksByIdRef.current.get(trackId) ?? null,
      getLoadedTrackId: () => params.loadedTrackIdRef.current,
      getFamilyMode: () => params.familyModeRef.current,
      getSleepTimerState: () => params.sleepTimerStateRef.current,
      getConfig: () => {
        const eqState = configRef.current.getEqLoudnessState?.();
        return {
          crossfadeSeconds: configRef.current.crossfadeSeconds,
          smartCrossfade: configRef.current.smartCrossfade,
          eqEnabled: eqState?.eqEnabled ?? params.webAudioEngine.isEnabled(),
          loudnessNormalizationEnabled: eqState?.loudnessNormalizationEnabled ?? false,
        };
      },
      getVolumeAndMuted: () => ({
        volume: params.volumeRef.current,
        muted: params.mutedRef.current,
      }),
      getTrackStreamUrl: (trackId, streamOptions) =>
        params.apiClientRef.current.getTrackStreamUrl(trackId, streamOptions),
      resolveOfflineAudioUrl: (trackId, variant) => {
        const resolver = params.resolveOfflineAudioUrlRef.current;
        if (!resolver) {
          return Promise.resolve(null);
        }
        return resolver(trackId, variant);
      },
      getTrackAudioAnalysis: (trackId, signal) => {
        if (!params.isAuthenticatedRef.current || !params.isOnlineRef.current) {
          return Promise.resolve(null);
        }
        return params.apiClientRef.current.getTrackAudioAnalysis(trackId, signal);
      },
      onPromoteDeck: handlePromoteDeck,
    });
  }

  // Cancel any in-flight or staged crossfade immediately when disabled, Repeat One is toggled,
  // or FamilyMode changes (fail-closed).
  useEffect(() => {
    if (params.crossfadeSeconds <= 0 || params.repeatMode === "one") {
      engineRef.current?.cancel();
    }
  }, [params.crossfadeSeconds, params.repeatMode]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: familyMode toggle must immediately cancel any staged/in-flight deck so clean/original variants re-resolve fail-closed.
  useEffect(() => {
    engineRef.current?.cancel();
  }, [params.familyMode]);

  useEffect(() => {
    return () => {
      engineRef.current?.dispose();
    };
  }, []);

  const onTimeProgress = useCallback((currentTime: number, duration: number): void => {
    engineRef.current?.onTimeUpdate(currentTime, duration);
  }, []);

  const onBeforeEnded = useCallback((): boolean => {
    return engineRef.current?.completeIfInFlight() ?? false;
  }, []);

  const cancel = useCallback((): void => {
    engineRef.current?.cancel();
  }, []);

  const syncVolumeAndMuted = useCallback((volume: number, muted: boolean): void => {
    engineRef.current?.syncVolumeAndMuted(volume, muted);
  }, []);

  return {
    onTimeProgress,
    onBeforeEnded,
    cancel,
    syncVolumeAndMuted,
  };
}
