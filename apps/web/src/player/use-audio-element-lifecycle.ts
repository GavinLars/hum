import { type StreamAudioVariant, type Track, resolveTrackAudioVariant } from "@hum/domain";
import { type MutableRefObject, useEffect } from "react";
import type { HumApiClient } from "../api/client";
import {
  type AudioElementLike,
  attachAudioElementListeners,
  detectOfflineWithoutSwController,
  loadAudioElementSource,
} from "./audio-events";
import { resolveStreamVariantForPlayer } from "./family-mode-queue";
import type { FlushedPlayEvent, ListeningTracker } from "./listening-tracker";
import {
  registerMediaSessionActionHandlers,
  updateMediaSessionPlaybackState,
} from "./media-session";
import type { PlaybackAudioSource, PlaybackDebugLog } from "./playback-log";
import type { PlaybackQueueState } from "./playback-queue";
import type { QueuePrewarmScheduler } from "./prewarm-scheduler";

export interface UseAudioElementLifecycleParams {
  readonly apiClient: HumApiClient;
  readonly apiClientRef: MutableRefObject<HumApiClient>;
  readonly audioRef: MutableRefObject<HTMLAudioElement | null>;
  readonly loadedTrackIdRef: MutableRefObject<string | null>;
  readonly loadedVariantRef: MutableRefObject<StreamAudioVariant>;
  readonly familyMode: boolean;
  readonly familyModeRef: MutableRefObject<boolean>;
  readonly autoPlayNextLoadRef: MutableRefObject<boolean>;
  readonly listeningTrackerRef: MutableRefObject<ListeningTracker | null>;
  readonly activeBlobUrlRef: MutableRefObject<string | null>;
  readonly activeSourceRef: MutableRefObject<PlaybackAudioSource>;
  readonly offlineFallbackTriedTrackRef: MutableRefObject<string | null>;
  readonly consecutiveOfflineSkipsRef: MutableRefObject<number>;
  readonly loadNonceRef: MutableRefObject<number>;
  readonly lastKnownTimeRef: MutableRefObject<number>;
  readonly pendingResumeTimeRef: MutableRefObject<number | null>;
  readonly playbackLogRef: MutableRefObject<PlaybackDebugLog>;
  readonly resolveOfflineAudioUrlRef: MutableRefObject<
    ((trackId: string, variant?: StreamAudioVariant) => Promise<string | null>) | undefined
  >;
  readonly queueStateRef: MutableRefObject<PlaybackQueueState>;
  readonly tracksByIdRef: MutableRefObject<ReadonlyMap<string, Track>>;
  readonly currentTrack: Track | null;
  readonly isPlaying: boolean;
  readonly queue: PlaybackQueueState["queue"];
  readonly prewarmScheduler: QueuePrewarmScheduler;
  readonly getOrCreateAudio: () => HTMLAudioElement;
  readonly getListenerAudio?: (() => AudioElementLike) | undefined;
  readonly setMediaSessionTrack: (track: Track | null) => void;
  readonly commitQueueState: (next: PlaybackQueueState) => void;
  readonly setIsPlaying: (playing: boolean) => void;
  readonly setIsBuffering: (buffering: boolean) => void;
  readonly setCurrentTime: (seconds: number) => void;
  readonly setDuration: (seconds: number) => void;
  readonly setErrorMessage: (message: string | null) => void;
  readonly setStatusNotice: (message: string | null) => void;
  readonly emitPlayEvent: (event: FlushedPlayEvent | null, keepalive?: boolean) => void;
  readonly revokeActiveBlobUrl: () => void;
  readonly startPlayback: (audio: AudioElementLike) => void;
  readonly resumeCurrentAudio: (audio: HTMLAudioElement) => void;
  readonly playNext: () => void;
  readonly playPrevious: () => void;
  readonly seekTo: (seconds: number) => void;
  readonly consumeEndOfTrackSleepTimer?: (() => boolean) | undefined;
  readonly onBeforeEnded?: (() => boolean) | undefined;
  readonly onTimeProgress?: ((currentTime: number, duration: number) => void) | undefined;
  readonly onAudioPaused?: (() => void) | undefined;
}

/**
 * Manages the single persistent `<audio>` element listeners, track-source loading,
 * queue pre-warming, and `navigator.mediaSession` Lock Screen handlers.
 * Preserves iOS WebKit synchronous `ended` handoff and MediaSession invariants.
 */
export function useAudioElementLifecycle(params: UseAudioElementLifecycleParams): void {
  const {
    apiClient,
    apiClientRef,
    audioRef,
    loadedTrackIdRef,
    loadedVariantRef,
    familyMode,
    familyModeRef,
    autoPlayNextLoadRef,
    listeningTrackerRef,
    activeBlobUrlRef,
    activeSourceRef,
    offlineFallbackTriedTrackRef,
    consecutiveOfflineSkipsRef,
    loadNonceRef,
    lastKnownTimeRef,
    pendingResumeTimeRef,
    playbackLogRef,
    resolveOfflineAudioUrlRef,
    queueStateRef,
    tracksByIdRef,
    currentTrack,
    isPlaying,
    queue,
    prewarmScheduler,
    getOrCreateAudio,
    getListenerAudio,
    setMediaSessionTrack,
    commitQueueState,
    setIsPlaying,
    setIsBuffering,
    setCurrentTime,
    setDuration,
    setErrorMessage,
    setStatusNotice,
    emitPlayEvent,
    revokeActiveBlobUrl,
    startPlayback,
    resumeCurrentAudio,
    playNext,
    playPrevious,
    seekTo,
    consumeEndOfTrackSleepTimer,
    onBeforeEnded,
    onTimeProgress,
    onAudioPaused,
  } = params;

  // Attach persistent <audio> event listeners once (swappable adapter on Desktop, raw <audio> on iOS).
  useEffect(() => {
    const audio = getListenerAudio ? getListenerAudio() : getOrCreateAudio();
    return attachAudioElementListeners({
      audio,
      getLoadedTrackId: () => loadedTrackIdRef.current,
      setLoadedTrackId: (trackId) => {
        loadedTrackIdRef.current = trackId;
      },
      getQueueState: () => queueStateRef.current,
      getTrackById: (trackId) => tracksByIdRef.current.get(trackId) ?? null,
      getTrackStreamUrl: (trackId) => {
        const track = tracksByIdRef.current.get(trackId);
        const { variant, streamOptions } = resolveStreamVariantForPlayer(
          track,
          familyModeRef.current,
        );
        loadedVariantRef.current = variant;
        return apiClientRef.current.getTrackStreamUrl(trackId, streamOptions);
      },
      getLoadNonce: () => loadNonceRef.current,
      advanceLoadNonce: () => {
        loadNonceRef.current += 1;
        return loadNonceRef.current;
      },
      getListeningTracker: () => listeningTrackerRef.current,
      getOfflineFallbackTriedTrack: () => offlineFallbackTriedTrackRef.current,
      setOfflineFallbackTriedTrack: (trackId) => {
        offlineFallbackTriedTrackRef.current = trackId;
      },
      resolveOfflineAudioUrl: () => {
        const resolver = resolveOfflineAudioUrlRef.current;
        if (!resolver) {
          return undefined;
        }
        return (trackId: string): Promise<string | null> => {
          const track = tracksByIdRef.current.get(trackId);
          const variant = track
            ? resolveTrackAudioVariant(track, familyModeRef.current)
            : "original";
          return resolver(trackId, variant);
        };
      },
      setActiveBlobUrl: (url) => {
        activeBlobUrlRef.current = url;
      },
      getActiveSource: () => activeSourceRef.current,
      setActiveSource: (source) => {
        activeSourceRef.current = source;
      },
      getLastKnownTime: () => lastKnownTimeRef.current,
      setLastKnownTime: (seconds) => {
        lastKnownTimeRef.current = seconds;
      },
      setMediaSessionTrack,
      commitQueueState,
      setIsPlaying,
      setIsBuffering,
      setCurrentTime,
      setDuration,
      setErrorMessage,
      setStatusNotice,
      getConsecutiveOfflineSkips: () => consecutiveOfflineSkipsRef.current,
      incrementConsecutiveOfflineSkips: () => {
        consecutiveOfflineSkipsRef.current += 1;
        return consecutiveOfflineSkipsRef.current;
      },
      resetConsecutiveOfflineSkips: () => {
        consecutiveOfflineSkipsRef.current = 0;
      },
      emitPlayEvent,
      revokeActiveBlobUrl,
      prewarmScheduler,
      startPlayback,
      consumeEndOfTrackSleepTimer,
      onBeforeEnded,
      onTimeProgress,
      onAudioPaused,
      playbackLog: playbackLogRef.current,
    });
  }, [
    activeBlobUrlRef,
    activeSourceRef,
    apiClientRef,
    commitQueueState,
    consecutiveOfflineSkipsRef,
    consumeEndOfTrackSleepTimer,
    emitPlayEvent,
    familyModeRef,
    getListenerAudio,
    getOrCreateAudio,
    lastKnownTimeRef,
    listeningTrackerRef,
    loadNonceRef,
    loadedTrackIdRef,
    loadedVariantRef,
    offlineFallbackTriedTrackRef,
    onAudioPaused,
    onBeforeEnded,
    onTimeProgress,
    playbackLogRef,
    prewarmScheduler,
    queueStateRef,
    resolveOfflineAudioUrlRef,
    revokeActiveBlobUrl,
    setCurrentTime,
    setDuration,
    setErrorMessage,
    setIsBuffering,
    setIsPlaying,
    setMediaSessionTrack,
    setStatusNotice,
    startPlayback,
    tracksByIdRef,
  ]);

  // Load new track source into the single persistent <audio> element when currentTrackId changes.
  useEffect(() => {
    const audio = getOrCreateAudio();

    if (!currentTrack) {
      if (loadedTrackIdRef.current !== null) {
        emitPlayEvent(listeningTrackerRef.current?.selectTrack(null) ?? null);
        loadNonceRef.current += 1;
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
        revokeActiveBlobUrl();
        loadedTrackIdRef.current = null;
        activeSourceRef.current = "sw-or-network";
        offlineFallbackTriedTrackRef.current = null;
      }
      setCurrentTime(0);
      setDuration(0);
      setIsPlaying(false);
      lastKnownTimeRef.current = 0;
      setMediaSessionTrack(null);
      updateMediaSessionPlaybackState("none");
      return;
    }

    setMediaSessionTrack(currentTrack);

    const { variant: desiredVariant, streamOptions: desiredStreamOptions } =
      resolveStreamVariantForPlayer(currentTrack, familyMode);
    if (
      loadedTrackIdRef.current === currentTrack.id &&
      loadedVariantRef.current === desiredVariant
    ) {
      return;
    }

    const isVariantHotSwap =
      loadedTrackIdRef.current === currentTrack.id && loadedVariantRef.current !== desiredVariant;
    if (isVariantHotSwap) {
      pendingResumeTimeRef.current = Number.isFinite(audio.currentTime)
        ? audio.currentTime
        : lastKnownTimeRef.current;
      autoPlayNextLoadRef.current = !audio.paused;
    } else {
      emitPlayEvent(
        listeningTrackerRef.current?.selectTrack(currentTrack.id, currentTrack.durationSeconds) ??
          null,
      );
    }
    loadNonceRef.current += 1;
    const currentLoadNonce = loadNonceRef.current;
    const resumeTime = pendingResumeTimeRef.current;
    pendingResumeTimeRef.current = null;
    const clampedResumeTime =
      resumeTime !== null && Number.isFinite(resumeTime) && resumeTime > 0
        ? Math.min(
            resumeTime,
            currentTrack.durationSeconds > 0 ? currentTrack.durationSeconds : resumeTime,
          )
        : 0;

    loadedTrackIdRef.current = currentTrack.id;
    loadedVariantRef.current = desiredVariant;
    offlineFallbackTriedTrackRef.current = null;
    lastKnownTimeRef.current = clampedResumeTime;
    revokeActiveBlobUrl();
    setErrorMessage(null);
    setCurrentTime(clampedResumeTime);
    setDuration(currentTrack.durationSeconds);

    const shouldAutoPlay = autoPlayNextLoadRef.current;
    autoPlayNextLoadRef.current = false;
    setIsBuffering(shouldAutoPlay);

    if (clampedResumeTime > 0) {
      const applyResumeTime = (): void => {
        if (loadNonceRef.current !== currentLoadNonce) {
          return;
        }
        try {
          audio.currentTime = clampedResumeTime;
        } catch {
          // Ignore if media is not yet seekable; resumeAudioFromSuspension will retry on Play.
        }
      };
      audio.addEventListener("loadedmetadata", applyResumeTime, { once: true });
    }

    const offlineResolver = resolveOfflineAudioUrlRef.current;
    loadAudioElementSource({
      audio,
      trackId: currentTrack.id,
      expectedNonce: currentLoadNonce,
      shouldAutoPlay,
      getTrackStreamUrl: (trackId) => apiClient.getTrackStreamUrl(trackId, desiredStreamOptions),
      getLoadNonce: () => loadNonceRef.current,
      getLoadedTrackId: () => loadedTrackIdRef.current,
      setOfflineFallbackTriedTrack: (trackId) => {
        offlineFallbackTriedTrackRef.current = trackId;
      },
      setActiveBlobUrl: (url) => {
        activeBlobUrlRef.current = url;
      },
      setActiveSource: (source) => {
        activeSourceRef.current = source;
      },
      startPlayback,
      offlineResolver: offlineResolver
        ? (trackId) => offlineResolver(trackId, desiredVariant)
        : undefined,
      isOfflineWithoutSwController: detectOfflineWithoutSwController,
    });
  }, [
    activeBlobUrlRef,
    activeSourceRef,
    apiClient,
    autoPlayNextLoadRef,
    currentTrack,
    emitPlayEvent,
    familyMode,
    getOrCreateAudio,
    lastKnownTimeRef,
    listeningTrackerRef,
    loadNonceRef,
    loadedTrackIdRef,
    loadedVariantRef,
    offlineFallbackTriedTrackRef,
    pendingResumeTimeRef,
    resolveOfflineAudioUrlRef,
    revokeActiveBlobUrl,
    setCurrentTime,
    setDuration,
    setErrorMessage,
    setIsBuffering,
    setIsPlaying,
    setMediaSessionTrack,
    startPlayback,
  ]);

  // Fire-and-forget pre-warming for the next 1–2 tracks in PlaybackQueue while playing online.
  useEffect(() => {
    if (!isPlaying || activeBlobUrlRef.current !== null) {
      return;
    }
    prewarmScheduler.schedule(queue);
  }, [activeBlobUrlRef, isPlaying, prewarmScheduler, queue]);

  // Wire navigator.mediaSession action handlers for iOS Lock Screen & Control Center.
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }
    return registerMediaSessionActionHandlers(navigator.mediaSession, {
      play: () => {
        const audio = getOrCreateAudio();
        if (loadedTrackIdRef.current) {
          resumeCurrentAudio(audio);
        }
      },
      pause: () => {
        onAudioPaused?.();
        audioRef.current?.pause();
      },
      nexttrack: () => {
        playNext();
      },
      previoustrack: () => {
        playPrevious();
      },
      seekto: (seekTime) => {
        seekTo(seekTime);
      },
    });
  }, [
    audioRef,
    getOrCreateAudio,
    loadedTrackIdRef,
    onAudioPaused,
    playNext,
    playPrevious,
    resumeCurrentAudio,
    seekTo,
  ]);
}
