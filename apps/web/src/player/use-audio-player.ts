import { DEFAULT_PROFILE_ID, type StreamAudioVariant, type Track } from "@hum/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";
import type { AudioElementLike } from "./audio-events";
import { pruneQueueForFamilyMode, resolveStreamVariantForPlayer } from "./family-mode-queue";
import {
  type FlushedPlayEvent,
  type ListeningTracker,
  createListeningTracker,
  dispatchPlayEvent,
} from "./listening-tracker";
import {
  resumeAudioFromSuspension,
  updateMediaSessionMetadata,
  updateMediaSessionPlaybackState,
  updateMediaSessionPosition,
} from "./media-session";
import { type PlaybackAudioSource, defaultPlaybackDebugLog } from "./playback-log";
import {
  type PlaybackQueueState,
  advancePlaybackQueue,
  computePlaybackQueueMetrics,
  createEmptyPlaybackQueueState,
  getCurrentTrackId,
  retreatPlaybackQueue,
} from "./playback-queue";
import {
  type PersistedPlaybackSession,
  clearPlaybackSession,
  readPlaybackSession,
} from "./playback-session-storage";
import type { AudioPlayerController, UseAudioPlayerOptions } from "./player-types";
import { createQueuePrewarmScheduler } from "./prewarm-scheduler";
import { useAudioElementLifecycle } from "./use-audio-element-lifecycle";
import { usePlaybackSessionSync } from "./use-playback-session-sync";
import { useQueueActions } from "./use-queue-actions";
import { useQueueAutoplay } from "./use-queue-autoplay";
import { useQueueUndo } from "./use-queue-undo";
import { useTransientNotice } from "./use-transient-notice";

export type { AudioPlayerController, UseAudioPlayerOptions };

const DEFAULT_VOLUME = 0.9;

function resolveTracksByIds(
  ids: readonly string[],
  tracksById: ReadonlyMap<string, Track>,
): readonly Track[] {
  const list: Track[] = [];
  for (const id of ids) {
    const track = tracksById.get(id);
    if (track) {
      list.push(track);
    }
  }
  return list;
}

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
  const [queueProfileId, setQueueProfileId] = useState(profileId);

  const initialSessionRef = useRef<PersistedPlaybackSession | null | undefined>(undefined);
  if (initialSessionRef.current === undefined) {
    initialSessionRef.current = readPlaybackSession(undefined, profileId);
  }
  const initialSession = initialSessionRef.current;
  const pendingResumeTimeRef = useRef<number | null>(
    initialSession && initialSession.currentTime > 0 ? initialSession.currentTime : null,
  );

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const loadedTrackIdRef = useRef<string | null>(null);
  const loadedVariantRef = useRef<StreamAudioVariant>("original");
  const familyMode = options.familyMode ?? false;
  const familyModeRef = useRef(familyMode);
  familyModeRef.current = familyMode;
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
  const lastKnownTimeRef = useRef(initialSession?.currentTime ?? 0);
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

  const revokeActiveBlobUrl = useCallback((): void => {
    if (activeBlobUrlRef.current) {
      URL.revokeObjectURL(activeBlobUrlRef.current);
      activeBlobUrlRef.current = null;
    }
  }, []);

  const [queueState, setQueueState] = useState<PlaybackQueueState>(() =>
    initialSession ? initialSession.queueState : createEmptyPlaybackQueueState(),
  );
  const [tracksById, setTracksById] = useState<ReadonlyMap<string, Track>>(() => {
    const map = new Map<string, Track>();
    if (initialSession) {
      for (const track of initialSession.tracks) {
        map.set(track.id, track);
      }
    }
    return map;
  });
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(() => initialSession?.currentTime ?? 0);
  const [duration, setDuration] = useState(() => {
    if (!initialSession) {
      return 0;
    }
    const id = getCurrentTrackId(initialSession.queueState.queue);
    const track = id ? initialSession.tracks.find((item) => item.id === id) : undefined;
    return track?.durationSeconds ?? 0;
  });
  const [volume, setVolumeState] = useState(DEFAULT_VOLUME);
  const [muted, setMuted] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const { notice: statusNotice, setNotice: setStatusNotice } = useTransientNotice();
  const undo = useQueueUndo();

  const currentTrackId = getCurrentTrackId(queueState.queue);
  const currentTrack = currentTrackId ? (tracksById.get(currentTrackId) ?? null) : null;

  const queuedTracks = useMemo(
    () => resolveTracksByIds(queueState.queue.trackIds, tracksById),
    [queueState.queue.trackIds, tracksById],
  );
  const historyTracks = useMemo(
    () => resolveTracksByIds(queueState.historyTrackIds, tracksById),
    [queueState.historyTrackIds, tracksById],
  );
  const manualQueueTracks = useMemo(
    () => resolveTracksByIds(queueState.manualTrackIds, tracksById),
    [queueState.manualTrackIds, tracksById],
  );
  const contextQueueTracks = useMemo(
    () => resolveTracksByIds(queueState.contextTrackIds, tracksById),
    [queueState.contextTrackIds, tracksById],
  );
  const queueMetrics = useMemo(
    () => computePlaybackQueueMetrics(queueState, (id) => tracksById.get(id)?.durationSeconds ?? 0),
    [queueState, tracksById],
  );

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
    };
  }, [prewarmScheduler]);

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

  const getCurrentAudioTime = useCallback((): number => {
    const audio = audioRef.current;
    if (audio && Number.isFinite(audio.currentTime)) {
      return audio.currentTime;
    }
    return lastKnownTimeRef.current;
  }, []);

  const persistSessionNow = usePlaybackSessionSync({
    profileId,
    isSessionOwnerSynced: queueProfileId === profileId,
    queueState,
    tracksById,
    queueStateRef,
    tracksByIdRef,
    lastKnownTimeRef,
    currentTime,
    isPlaying,
    getCurrentAudioTime,
  });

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
      const nextCurrentId = getCurrentTrackId(result.state.queue);
      autoPlayNextLoadRef.current = isPlayingRef.current && nextCurrentId !== null;
      setStatusNotice("Family Mode active — skipped explicit tracks without a clean version");
    }
    commitQueueState(result.state);
  }, [commitQueueState, familyMode, setStatusNotice, tracksById]);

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
  });

  const resumeCurrentAudio = useCallback(
    (audio: HTMLAudioElement): void => {
      setErrorMessage(null);
      const expectedNonce = loadNonceRef.current;
      resumeAudioFromSuspension(
        audio,
        lastKnownTimeRef.current,
        () => loadNonceRef.current === expectedNonce,
        () => startPlayback(audio),
      );
    },
    [startPlayback],
  );

  const togglePlayPause = useCallback((): void => {
    const audio = getOrCreateAudio();
    if (!currentTrackId) {
      return;
    }
    if (audio.paused) {
      resumeCurrentAudio(audio);
    } else {
      audio.pause();
    }
  }, [currentTrackId, getOrCreateAudio, resumeCurrentAudio]);

  const playNext = useCallback((): void => {
    consecutiveOfflineSkipsRef.current = 0;
    setStatusNotice(null);
    const prev = queueStateRef.current;
    const prevTrackId = getCurrentTrackId(prev.queue);
    const next = advancePlaybackQueue(prev, "manual");
    const nextTrackId = getCurrentTrackId(next.queue);
    if (
      nextTrackId === prevTrackId &&
      next.queue.currentIndex === prev.queue.currentIndex &&
      next.queue.trackIds.length > 0
    ) {
      emitPlayEvent(listeningTrackerRef.current?.flush({ completed: false }) ?? null);
      const audio = getOrCreateAudio();
      audio.currentTime = 0;
      startPlayback(audio);
      return;
    }
    autoPlayNextLoadRef.current = true;
    commitQueueState(next);
  }, [commitQueueState, emitPlayEvent, getOrCreateAudio, setStatusNotice, startPlayback]);

  const playPrevious = useCallback((): void => {
    consecutiveOfflineSkipsRef.current = 0;
    setStatusNotice(null);
    const audio = getOrCreateAudio();
    if (audio.currentTime > 3) {
      audio.currentTime = 0;
      setCurrentTime(0);
      return;
    }
    const prev = queueStateRef.current;
    const prevTrackId = getCurrentTrackId(prev.queue);
    const next = retreatPlaybackQueue(prev);
    const nextTrackId = getCurrentTrackId(next.queue);
    if (nextTrackId === prevTrackId && next.queue.currentIndex === prev.queue.currentIndex) {
      audio.currentTime = 0;
      setCurrentTime(0);
      return;
    }
    autoPlayNextLoadRef.current = true;
    commitQueueState(next);
  }, [commitQueueState, getOrCreateAudio, setStatusNotice]);

  const seekTo = useCallback(
    (seconds: number): void => {
      const audio = getOrCreateAudio();
      const maxDuration =
        Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
      const clamped = Math.max(0, Math.min(seconds, maxDuration || 0));
      audio.currentTime = clamped;
      lastKnownTimeRef.current = clamped;
      setCurrentTime(clamped);
      persistSessionNow(clamped);
      updateMediaSessionPosition(maxDuration, clamped, audio.playbackRate);
    },
    [duration, getOrCreateAudio, persistSessionNow],
  );

  const setVolume = useCallback(
    (nextVolume: number): void => {
      const clamped = Math.max(0, Math.min(1, nextVolume));
      const audio = getOrCreateAudio();
      audio.volume = clamped;
      if (clamped > 0 && audio.muted) {
        audio.muted = false;
        setMuted(false);
      }
      setVolumeState(clamped);
    },
    [getOrCreateAudio],
  );

  const toggleMute = useCallback((): void => {
    const audio = getOrCreateAudio();
    const nextMuted = !audio.muted;
    audio.muted = nextMuted;
    setMuted(nextMuted);
  }, [getOrCreateAudio]);

  const dismissUndo = undo.dismissUndo;
  const stopAudioTransport = useCallback((): void => {
    loadNonceRef.current += 1;
    prewarmScheduler.cancel();
    dismissUndo();
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    revokeActiveBlobUrl();
    loadedTrackIdRef.current = null;
    activeSourceRef.current = "sw-or-network";
    offlineFallbackTriedTrackRef.current = null;
    consecutiveOfflineSkipsRef.current = 0;
    autoPlayNextLoadRef.current = false;
    setIsPlaying(false);
    setIsBuffering(false);
    setErrorMessage(null);
    setStatusNotice(null);
    setMediaSessionTrack(null);
    updateMediaSessionPlaybackState("none");
  }, [dismissUndo, prewarmScheduler, revokeActiveBlobUrl, setMediaSessionTrack, setStatusNotice]);

  const stopAndClearQueue = useCallback((): void => {
    emitPlayEvent(
      listeningTrackerRef.current?.flush({ completed: false, resetTrack: true }) ?? null,
    );
    stopAudioTransport();
    lastKnownTimeRef.current = 0;
    setCurrentTime(0);
    setDuration(0);
    pendingResumeTimeRef.current = null;
    clearPlaybackSession(undefined, profileIdRef.current);
    commitQueueState(createEmptyPlaybackQueueState());
  }, [commitQueueState, emitPlayEvent, stopAudioTransport]);

  const prepareForProfileSwitch = useCallback((): void => {
    persistSessionNow(getCurrentAudioTime());
    emitPlayEvent(
      listeningTrackerRef.current?.flush({ completed: false, resetTrack: false }) ?? null,
    );
  }, [emitPlayEvent, getCurrentAudioTime, persistSessionNow]);

  // Swap playback session cleanly whenever the active Profile changes without overwriting the old Profile's session.
  useEffect(() => {
    if (queueProfileId === profileId) {
      return;
    }
    listeningTrackerRef.current?.flush({ completed: false, resetTrack: true });
    stopAudioTransport();
    const nextSession = readPlaybackSession(undefined, profileId);
    const nextTracks = new Map<string, Track>();
    if (nextSession) {
      for (const track of nextSession.tracks) {
        nextTracks.set(track.id, track);
      }
    }
    const nextQueueState = nextSession ? nextSession.queueState : createEmptyPlaybackQueueState();
    const nextCurrentId = getCurrentTrackId(nextQueueState.queue);
    const nextTrack = nextCurrentId ? nextTracks.get(nextCurrentId) : undefined;
    const nextTime = nextSession?.currentTime ?? 0;

    tracksByIdRef.current = nextTracks;
    setTracksById(nextTracks);
    lastKnownTimeRef.current = nextTime;
    pendingResumeTimeRef.current = nextTime > 0 ? nextTime : null;
    setCurrentTime(nextTime);
    setDuration(nextTrack?.durationSeconds ?? 0);
    commitQueueState(nextQueueState);
    setQueueProfileId(profileId);
  }, [commitQueueState, profileId, queueProfileId, stopAudioTransport]);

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

  const { autoplayEnabled, isLoadingAutoplay, isStartingRadio, toggleAutoplay, startRadio } =
    useQueueAutoplay({
      apiClient,
      isOnline: options.isOnline ?? true,
      isAuthenticated: options.isAuthenticated ?? true,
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
      playTrackFromList,
      shuffleTracksFromList,
      togglePlayPause,
      playNext,
      playPrevious,
      seekTo,
      setVolume,
      toggleMute,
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
      stopAndClearQueue,
      prepareForProfileSwitch,
      syncTrack,
      getAudioElement: getOrCreateAudio,
      getCurrentAudioTime,
    }),
    [
      autoplayEnabled,
      clearManualQueue,
      clearQueue,
      contextQueueTracks,
      currentTime,
      currentTrack,
      dismissUndo,
      duration,
      enqueueTrack,
      errorMessage,
      getCurrentAudioTime,
      getOrCreateAudio,
      historyTracks,
      isBuffering,
      isLoadingAutoplay,
      isPlaying,
      isStartingRadio,
      jumpToIndex,
      manualQueueTracks,
      muted,
      playNext,
      playPrevious,
      playTrackFromList,
      playTrackNext,
      prepareForProfileSwitch,
      queueMetrics,
      queueState,
      queuedTracks,
      removeQueueIndex,
      reorderQueue,
      seekTo,
      setVolume,
      shuffleTracksFromList,
      startRadio,
      statusNotice,
      stopAndClearQueue,
      syncTrack,
      toggleAutoplay,
      toggleMute,
      togglePlayPause,
      toggleRepeat,
      toggleShuffle,
      undo.undoAction,
      undoQueueChange,
      volume,
    ],
  );
}
