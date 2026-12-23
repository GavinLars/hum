import { DEFAULT_PROFILE_ID, type StreamAudioVariant, type Track } from "@hum/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";
import type { AudioElementLike } from "./audio-events";
import { type SwappableAudioAdapter, createSwappableAudioAdapter } from "./crossfade-engine";
import { pruneQueueForFamilyMode, resolveStreamVariantForPlayer } from "./family-mode-queue";
import {
  type FlushedPlayEvent,
  type ListeningTracker,
  createListeningTracker,
  dispatchPlayEvent,
} from "./listening-tracker";
import { updateMediaSessionMetadata } from "./media-session";
import { type PlaybackAudioSource, defaultPlaybackDebugLog } from "./playback-log";
import { type PlaybackQueueState, getCurrentTrackId } from "./playback-queue";
import type { AudioPlayerController, UseAudioPlayerOptions } from "./player-types";
import { createQueuePrewarmScheduler } from "./prewarm-scheduler";
import { useAudioElementLifecycle } from "./use-audio-element-lifecycle";
import { useCrossfadeEngine } from "./use-crossfade-engine";
import { useDerivedQueueTracks } from "./use-derived-queue-tracks";
import { useDjSession } from "./use-dj-session";
import { useFlowOrder } from "./use-flow-order";
import { usePlayerTransport } from "./use-player-transport";
import {
  type InitialProfilePlaybackSession,
  readInitialProfilePlaybackSession,
  useProfilePlaybackSession,
} from "./use-profile-playback-session";
import { useQueueActions } from "./use-queue-actions";
import { useQueueAutoplay } from "./use-queue-autoplay";
import { useQueueUndo } from "./use-queue-undo";
import { useSleepTimer } from "./use-sleep-timer";
import { useTransientNotice } from "./use-transient-notice";
import { type WebAudioEqEngine, createWebAudioEqEngine, isIosWebKit } from "./web-audio-eq";

export type { AudioPlayerController, UseAudioPlayerOptions };

const DEFAULT_VOLUME = 0.9;

export function useAudioPlayer(
  apiClient: HumApiClient = defaultApiClient,
  onTrackPlayedOrOptions?: ((updatedTrack: Track) => void) | UseAudioPlayerOptions,
): AudioPlayerController {
  const options: UseAudioPlayerOptions =
    typeof onTrackPlayedOrOptions === "function"
      ? { onTrackPlayed: onTrackPlayedOrOptions }
      : (onTrackPlayedOrOptions ?? {});

  const profileId = options.profileId ?? DEFAULT_PROFILE_ID;
  const profileIdRef = useRef(profileId);
  profileIdRef.current = profileId;
  const isOnline = options.isOnline ?? true;
  const isAuthenticated = options.isAuthenticated ?? true;
  const crossfadeSeconds = options.crossfadeSeconds ?? 0;
  const smartCrossfade = options.smartCrossfade ?? true;

  const initialSessionRef = useRef<InitialProfilePlaybackSession | null>(null);
  if (initialSessionRef.current === null) {
    initialSessionRef.current = readInitialProfilePlaybackSession(profileId);
  }
  const initialSession = initialSessionRef.current;
  const pendingResumeTimeRef = useRef<number | null>(initialSession.pendingResumeTime);

  const webAudioEngineRef = useRef<WebAudioEqEngine | null>(null);
  if (webAudioEngineRef.current === null) {
    webAudioEngineRef.current = createWebAudioEqEngine();
  }
  const webAudioEngine = webAudioEngineRef.current;

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const swappableAudioRef = useRef<SwappableAudioAdapter | null>(null);
  const loadedTrackIdRef = useRef<string | null>(null);
  const loadedVariantRef = useRef<StreamAudioVariant>("original");
  const familyMode = options.familyMode ?? false;
  const familyModeRef = useRef(familyMode);
  familyModeRef.current = familyMode;
  const isOnlineRef = useRef(isOnline);
  isOnlineRef.current = isOnline;
  const isAuthenticatedRef = useRef(isAuthenticated);
  isAuthenticatedRef.current = isAuthenticated;
  const autoPlayNextLoadRef = useRef<boolean>(false);
  const listeningTrackerRef = useRef<ListeningTracker | null>(null);
  if (!listeningTrackerRef.current) {
    listeningTrackerRef.current = createListeningTracker();
  }
  const activeBlobUrlRef = useRef<string | null>(null);
  const activeSourceRef = useRef<PlaybackAudioSource>("sw-or-network");
  const offlineFallbackTriedTrackRef = useRef<string | null>(null);
  const lastMediaSessionTrackRef = useRef<Track | null>(null);
  const consecutiveOfflineSkipsRef = useRef(0);
  const loadNonceRef = useRef(0);
  const lastKnownTimeRef = useRef(initialSession.currentTime);
  const apiClientRef = useRef(apiClient);
  apiClientRef.current = apiClient;
  const playbackLogRef = useRef(options.playbackLog ?? defaultPlaybackDebugLog);
  playbackLogRef.current = options.playbackLog ?? defaultPlaybackDebugLog;
  const onTrackPlayedRef = useRef(options.onTrackPlayed);
  onTrackPlayedRef.current = options.onTrackPlayed;
  const resolveOfflineAudioUrlRef = useRef(options.resolveOfflineAudioUrl);
  resolveOfflineAudioUrlRef.current = options.resolveOfflineAudioUrl;
  const onQueueOfflinePlayEventRef = useRef(options.onQueueOfflinePlayEvent);
  onQueueOfflinePlayEventRef.current = options.onQueueOfflinePlayEvent;
  const crossfadeCancelRef = useRef<() => void>(() => undefined);
  const crossfadeSyncVolumeRef = useRef<(v: number, m: boolean) => void>(() => undefined);
  const persistSessionNowRef = useRef<(seconds: number) => void>(() => undefined);
  const clearCurrentProfileSessionRef = useRef<() => void>(() => undefined);
  const djNotifyCompletedRef = useRef<(trackId: string) => void>(() => undefined);
  const djNotifyManualSkipRef = useRef<
    (trackId: string, listenedSeconds: number, durationSeconds: number) => void
  >(() => undefined);

  const revokeActiveBlobUrl = useCallback((): void => {
    if (activeBlobUrlRef.current) {
      URL.revokeObjectURL(activeBlobUrlRef.current);
      activeBlobUrlRef.current = null;
    }
  }, []);

  const [queueState, setQueueState] = useState<PlaybackQueueState>(() => initialSession.queueState);
  const [tracksById, setTracksById] = useState<ReadonlyMap<string, Track>>(
    () => initialSession.tracksById,
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(() => initialSession.currentTime);
  const [duration, setDuration] = useState(() => initialSession.duration);
  const [volume, setVolumeState] = useState(DEFAULT_VOLUME);
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const [muted, setMuted] = useState(false);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const { notice: statusNotice, setNotice: setStatusNotice } = useTransientNotice();
  const undo = useQueueUndo();

  const {
    currentTrackId,
    currentTrack,
    queuedTracks,
    historyTracks,
    manualQueueTracks,
    contextQueueTracks,
    queueMetrics,
  } = useDerivedQueueTracks(queueState, tracksById);

  const queueStateRef = useRef(queueState);
  queueStateRef.current = queueState;
  const tracksByIdRef = useRef(tracksById);
  tracksByIdRef.current = tracksById;
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;

  const setMediaSessionTrack = useCallback((track: Track | null): void => {
    if (lastMediaSessionTrackRef.current === track) {
      return;
    }
    lastMediaSessionTrackRef.current = track;
    updateMediaSessionMetadata(track);
  }, []);

  const commitQueueState = useCallback((next: PlaybackQueueState): void => {
    queueStateRef.current = next;
    setQueueState(next);
  }, []);

  const prewarmScheduler = useMemo(
    () =>
      createQueuePrewarmScheduler({
        prewarmTrack: (trackId, signal) => {
          const track = tracksByIdRef.current.get(trackId);
          const { streamOptions } = resolveStreamVariantForPlayer(track, familyModeRef.current);
          return apiClient.prewarmTrack(trackId, streamOptions, signal);
        },
      }),
    [apiClient],
  );

  useEffect(() => {
    return () => {
      prewarmScheduler.dispose();
      webAudioEngine.dispose();
    };
  }, [prewarmScheduler, webAudioEngine]);

  const getOrCreateAudio = useCallback((): HTMLAudioElement => {
    if (!audioRef.current) {
      const audio = new Audio();
      audio.preload = "metadata";
      audio.volume = DEFAULT_VOLUME;
      audio.muted = false;
      audioRef.current = audio;
    }
    return audioRef.current;
  }, []);

  const getListenerAudio = useCallback((): AudioElementLike => {
    const audio = getOrCreateAudio();
    if (isIosWebKit()) {
      return audio;
    }
    if (!swappableAudioRef.current) {
      swappableAudioRef.current = createSwappableAudioAdapter(audio);
    }
    return swappableAudioRef.current;
  }, [getOrCreateAudio]);

  const getCurrentAudioTime = useCallback((): number => {
    const audio = audioRef.current;
    if (audio && Number.isFinite(audio.currentTime)) {
      return audio.currentTime;
    }
    return lastKnownTimeRef.current;
  }, []);

  const startPlayback = useCallback((audio: AudioElementLike): void => {
    const expectedNonce = loadNonceRef.current;
    const playPromise = audio.play();
    if (playPromise !== undefined) {
      playPromise.catch((err: unknown) => {
        if (loadNonceRef.current !== expectedNonce) {
          return;
        }
        const message = err instanceof Error ? err.message : "Audio playback could not start";
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        setErrorMessage(message);
        setIsPlaying(false);
      });
    }
  }, []);

  const syncTrack = useCallback((updated: Track): void => {
    setTracksById((prev) => {
      if (!prev.has(updated.id)) {
        return prev;
      }
      const next = new Map(prev);
      next.set(updated.id, updated);
      return next;
    });
  }, []);

  const emitPlayEvent = useCallback(
    (event: FlushedPlayEvent | null, keepalive = false): void => {
      if (!event) {
        return;
      }
      if (event.completed) {
        djNotifyCompletedRef.current(event.trackId);
      }
      void dispatchPlayEvent(event, {
        recordTrackPlayEvent: (trackId, input, reqOptions) =>
          apiClient.recordTrackPlayEvent(trackId, input, reqOptions),
        onTrackUpdated: (updated) => {
          syncTrack(updated);
          onTrackPlayedRef.current?.(updated);
        },
        onQueueOffline: (queued) => onQueueOfflinePlayEventRef.current?.(queued),
        keepalive,
      });
    },
    [apiClient, syncTrack],
  );

  const registerContextTracks = useCallback((tracks: readonly Track[], primary?: Track): void => {
    setTracksById((prev) => {
      const next = new Map(prev);
      for (const item of tracks) {
        next.set(item.id, item);
      }
      if (primary) {
        next.set(primary.id, primary);
      }
      return next;
    });
  }, []);

  const cancelCrossfadeStable = useCallback((): void => {
    crossfadeCancelRef.current();
  }, []);

  const syncCrossfadeVolumeStable = useCallback((v: number, m: boolean): void => {
    crossfadeSyncVolumeRef.current(v, m);
  }, []);

  const persistSessionStable = useCallback((seconds: number): void => {
    persistSessionNowRef.current(seconds);
  }, []);

  const clearProfileSessionStable = useCallback((): void => {
    clearCurrentProfileSessionRef.current();
  }, []);

  // Whenever FamilyMode is ON (including after Track rating/CleanVariant updates via syncTrack),
  // proactively prune un-cleaned explicit tracks out of the active queue so iOS synchronous
  // `ended` handoff never lands on a blocked track.
  useEffect(() => {
    if (!familyMode) {
      return;
    }
    const result = pruneQueueForFamilyMode(queueStateRef.current, tracksById);
    if (!result.changed) {
      return;
    }
    if (result.currentWasHidden) {
      cancelCrossfadeStable();
      const nextCurrentId = getCurrentTrackId(result.state.queue);
      autoPlayNextLoadRef.current = isPlayingRef.current && nextCurrentId !== null;
      setStatusNotice("Family Mode active — skipped explicit tracks without a clean version");
    }
    commitQueueState(result.state);
  }, [cancelCrossfadeStable, commitQueueState, familyMode, setStatusNotice, tracksById]);

  const queueActions = useQueueActions({
    queueStateRef,
    tracksByIdRef,
    loadedTrackIdRef,
    autoPlayNextLoadRef,
    pendingResumeTimeRef,
    consecutiveOfflineSkipsRef,
    listeningTrackerRef,
    isPlayingRef,
    familyModeRef,
    prewarmScheduler,
    undo,
    registerContextTracks,
    commitQueueState,
    getOrCreateAudio,
    getCurrentAudioTime,
    startPlayback,
    emitPlayEvent,
    setErrorMessage,
    setStatusNotice,
    onBeforeManualTrackSwitch: cancelCrossfadeStable,
  });

  const {
    controller: sleepTimer,
    consumeEndOfTrackExpiry,
    notifyUserVolumeChanged,
  } = useSleepTimer({
    audioRef,
    getUserVolume: () => volumeRef.current,
    onExpired: setStatusNotice,
    onBeforeFadeOrExpire: cancelCrossfadeStable,
  });
  const sleepTimerStateRef = useRef(sleepTimer.state);
  sleepTimerStateRef.current = sleepTimer.state;

  const crossfade = useCrossfadeEngine({
    apiClientRef,
    audioRef,
    swappableAudioRef,
    webAudioEngine,
    queueStateRef,
    tracksByIdRef,
    loadedTrackIdRef,
    loadedVariantRef,
    activeBlobUrlRef,
    activeSourceRef,
    offlineFallbackTriedTrackRef,
    loadNonceRef,
    lastKnownTimeRef,
    familyModeRef,
    volumeRef,
    mutedRef,
    listeningTrackerRef,
    resolveOfflineAudioUrlRef,
    isAuthenticatedRef,
    isOnlineRef,
    sleepTimerStateRef,
    crossfadeSeconds,
    smartCrossfade,
    getEqLoudnessState: options.getEqLoudnessState,
    familyMode,
    repeatMode: queueState.queue.repeatMode,
    revokeActiveBlobUrl,
    emitPlayEvent,
    setMediaSessionTrack,
    commitQueueState,
    setCurrentTime,
    setDuration,
    setIsPlaying,
    setIsBuffering,
    setErrorMessage,
  });
  crossfadeCancelRef.current = crossfade.cancel;
  crossfadeSyncVolumeRef.current = crossfade.syncVolumeAndMuted;

  const handleBeforeManualNext = useCallback((): void => {
    const trackId = getCurrentTrackId(queueStateRef.current.queue);
    if (!trackId) {
      return;
    }
    const track = tracksByIdRef.current.get(trackId);
    djNotifyManualSkipRef.current(trackId, getCurrentAudioTime(), track?.durationSeconds ?? 0);
  }, [getCurrentAudioTime]);

  const dismissUndo = undo.dismissUndo;
  const transport = usePlayerTransport({
    audioRef,
    loadedTrackIdRef,
    activeSourceRef,
    offlineFallbackTriedTrackRef,
    consecutiveOfflineSkipsRef,
    autoPlayNextLoadRef,
    loadNonceRef,
    lastKnownTimeRef,
    pendingResumeTimeRef,
    queueStateRef,
    listeningTrackerRef,
    volumeRef,
    mutedRef,
    currentTrackId,
    duration,
    prewarmScheduler,
    getOrCreateAudio,
    startPlayback,
    commitQueueState,
    emitPlayEvent,
    revokeActiveBlobUrl,
    dismissUndo,
    cancelSleepTimer: sleepTimer.cancel,
    notifyUserVolumeChanged,
    cancelCrossfade: cancelCrossfadeStable,
    syncCrossfadeVolumeAndMuted: syncCrossfadeVolumeStable,
    persistSessionNow: persistSessionStable,
    clearCurrentProfileSession: clearProfileSessionStable,
    setMediaSessionTrack,
    setIsPlaying,
    setIsBuffering,
    setCurrentTime,
    setDuration,
    setVolumeState,
    setMuted,
    setErrorMessage,
    setStatusNotice,
    onBeforeManualNext: handleBeforeManualNext,
  });

  const { persistSessionNow, prepareForProfileSwitch, clearCurrentProfileSession } =
    useProfilePlaybackSession({
      profileId,
      queueState,
      tracksById,
      queueStateRef,
      tracksByIdRef,
      lastKnownTimeRef,
      pendingResumeTimeRef,
      listeningTrackerRef,
      currentTime,
      isPlaying,
      getCurrentAudioTime,
      commitQueueState,
      setTracksById,
      setCurrentTime,
      setDuration,
      stopAudioTransport: transport.stopAudioTransport,
      emitPlayEvent,
    });
  persistSessionNowRef.current = persistSessionNow;
  clearCurrentProfileSessionRef.current = clearCurrentProfileSession;

  useAudioElementLifecycle({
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
    queue: queueState.queue,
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
    resumeCurrentAudio: transport.resumeCurrentAudio,
    playNext: transport.playNext,
    playPrevious: transport.playPrevious,
    seekTo: transport.seekTo,
    consumeEndOfTrackSleepTimer: consumeEndOfTrackExpiry,
    onBeforeEnded: crossfade.onBeforeEnded,
    onTimeProgress: crossfade.onTimeProgress,
    onAudioPaused: crossfade.cancel,
  });

  const {
    playTrackFromList,
    shuffleTracksFromList,
    toggleShuffle,
    toggleRepeat,
    jumpToIndex,
    enqueueTrack,
    playTrackNext,
    reorderQueue,
    removeQueueIndex,
    clearManualQueue,
    clearQueue,
    undoQueueChange,
  } = queueActions;

  const djSession = useDjSession({
    apiClient,
    profileId,
    familyMode,
    familyModeRef,
    isOnline,
    isAuthenticated,
    currentTrack,
    queueState,
    queueStateRef,
    tracksByIdRef,
    registerContextTracks,
    commitQueueState,
    playTrackFromList,
    setStatusNotice,
    setErrorMessage,
  });
  djNotifyCompletedRef.current = djSession.notifyTrackCompleted;
  djNotifyManualSkipRef.current = djSession.notifyManualSkip;

  const { autoplayEnabled, isLoadingAutoplay, isStartingRadio, toggleAutoplay, startRadio } =
    useQueueAutoplay({
      apiClient,
      isOnline,
      isAuthenticated,
      suppressAutoplay: djSession.controller.active,
      currentTrack,
      queueState,
      queueStateRef,
      upNextCount: queueMetrics.upNextCount,
      registerContextTracks,
      commitQueueState,
      playTrackFromList,
      setStatusNotice,
      setErrorMessage,
    });

  const { isFlowOrdering, flowOrderQueue, playTracksInFlowOrder } = useFlowOrder({
    apiClient,
    profileIdRef,
    isOnline,
    familyModeRef,
    queueStateRef,
    isPlayingRef,
    getCurrentAudioTime,
    undo,
    commitQueueState,
    playTrackFromList,
    setStatusNotice,
    setErrorMessage,
  });

  return useMemo(
    () => ({
      queue: queueState.queue,
      queueState,
      currentTrack,
      queuedTracks,
      historyTracks,
      manualQueueTracks,
      contextQueueTracks,
      contextSource: queueState.contextSource,
      queueMetrics,
      undoAction: undo.undoAction,
      isPlaying,
      isBuffering,
      currentTime,
      duration,
      volume,
      muted,
      errorMessage,
      statusNotice,
      autoplayEnabled,
      isLoadingAutoplay,
      isStartingRadio,
      isFlowOrdering,
      dj: djSession.controller,
      sleepTimer,
      playTrackFromList,
      shuffleTracksFromList,
      playTracksInFlowOrder,
      flowOrderQueue,
      togglePlayPause: transport.togglePlayPause,
      playNext: transport.playNext,
      playPrevious: transport.playPrevious,
      seekTo: transport.seekTo,
      setVolume: transport.setVolume,
      toggleMute: transport.toggleMute,
      toggleShuffle,
      toggleRepeat,
      toggleAutoplay,
      startRadio,
      jumpToIndex,
      enqueueTrack,
      playTrackNext,
      reorderQueue,
      removeQueueIndex,
      clearManualQueue,
      clearQueue,
      undoQueueChange,
      dismissUndoAction: dismissUndo,
      stopAndClearQueue: transport.stopAndClearQueue,
      prepareForProfileSwitch,
      syncTrack,
      getAudioElement: getOrCreateAudio,
      getCurrentAudioTime,
      webAudioEngine,
    }),
    [
      autoplayEnabled,
      clearManualQueue,
      clearQueue,
      contextQueueTracks,
      currentTime,
      currentTrack,
      dismissUndo,
      djSession.controller,
      duration,
      enqueueTrack,
      errorMessage,
      flowOrderQueue,
      getCurrentAudioTime,
      getOrCreateAudio,
      historyTracks,
      isBuffering,
      isFlowOrdering,
      isLoadingAutoplay,
      isPlaying,
      isStartingRadio,
      jumpToIndex,
      manualQueueTracks,
      muted,
      playTrackFromList,
      playTrackNext,
      playTracksInFlowOrder,
      prepareForProfileSwitch,
      queueMetrics,
      queueState,
      queuedTracks,
      removeQueueIndex,
      reorderQueue,
      shuffleTracksFromList,
      sleepTimer,
      startRadio,
      statusNotice,
      syncTrack,
      toggleAutoplay,
      toggleRepeat,
      toggleShuffle,
      transport.playNext,
      transport.playPrevious,
      transport.seekTo,
      transport.setVolume,
      transport.stopAndClearQueue,
      transport.toggleMute,
      transport.togglePlayPause,
      undo.undoAction,
      undoQueueChange,
      volume,
      webAudioEngine,
    ],
  );
}
