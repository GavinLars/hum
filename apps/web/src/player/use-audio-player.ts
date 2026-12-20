import type { Track } from "@hum/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";
import {
  type AudioElementLike,
  attachAudioElementListeners,
  detectOfflineWithoutSwController,
  loadAudioElementSource,
} from "./audio-events";
import {
  type FlushedPlayEvent,
  type ListeningTracker,
  createListeningTracker,
  dispatchPlayEvent,
} from "./listening-tracker";
import {
  registerMediaSessionActionHandlers,
  resumeAudioFromSuspension,
  updateMediaSessionMetadata,
  updateMediaSessionPlaybackState,
  updateMediaSessionPosition,
} from "./media-session";
import { type PlaybackAudioSource, defaultPlaybackDebugLog } from "./playback-log";
import {
  type PlaybackQueueState,
  advancePlaybackQueue,
  appendTrackToQueue,
  clearPlaybackQueue,
  createEmptyPlaybackQueueState,
  getCurrentTrackId,
  jumpToQueueIndex,
  playTrackNext as playTrackNextInQueue,
  removeTrackFromQueue,
  reorderQueueTrack,
  retreatPlaybackQueue,
  startPlaybackQueue,
  togglePlaybackRepeat,
  togglePlaybackShuffle,
} from "./playback-queue";
import type { AudioPlayerController, UseAudioPlayerOptions } from "./player-types";
import { createQueuePrewarmScheduler } from "./prewarm-scheduler";
import { useTransientNotice } from "./use-transient-notice";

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

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const loadedTrackIdRef = useRef<string | null>(null);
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
  const lastKnownTimeRef = useRef(0);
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

  const [queueState, setQueueState] = useState<PlaybackQueueState>(createEmptyPlaybackQueueState);
  const [tracksById, setTracksById] = useState<ReadonlyMap<string, Track>>(() => new Map());
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(DEFAULT_VOLUME);
  const [muted, setMuted] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const { notice: statusNotice, setNotice: setStatusNotice } = useTransientNotice();

  const currentTrackId = getCurrentTrackId(queueState.queue);
  const currentTrack = currentTrackId ? (tracksById.get(currentTrackId) ?? null) : null;

  const queuedTracks = useMemo(() => {
    const list: Track[] = [];
    for (const id of queueState.queue.trackIds) {
      const track = tracksById.get(id);
      if (track) {
        list.push(track);
      }
    }
    return list;
  }, [queueState.queue.trackIds, tracksById]);

  const queueStateRef = useRef(queueState);
  queueStateRef.current = queueState;
  const tracksByIdRef = useRef(tracksById);
  tracksByIdRef.current = tracksById;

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
        prewarmTrack: (trackId, signal) => apiClient.prewarmTrack(trackId, undefined, signal),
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

  const playTrackFromList = useCallback(
    (track: Track, contextTracks: readonly Track[]): void => {
      consecutiveOfflineSkipsRef.current = 0;
      setErrorMessage(null);
      setStatusNotice(null);
      setTracksById((prev) => {
        const next = new Map(prev);
        for (const item of contextTracks) {
          next.set(item.id, item);
        }
        next.set(track.id, track);
        return next;
      });

      const contextIds = contextTracks.map((item) => item.id);
      if (!contextIds.includes(track.id)) {
        contextIds.unshift(track.id);
      }

      const audio = getOrCreateAudio();
      if (loadedTrackIdRef.current === track.id) {
        emitPlayEvent(listeningTrackerRef.current?.flush({ completed: false }) ?? null);
        audio.currentTime = 0;
        startPlayback(audio);
        setQueueState((prev) => startPlaybackQueue(contextIds, track.id, prev));
        return;
      }

      autoPlayNextLoadRef.current = true;
      setQueueState((prev) => startPlaybackQueue(contextIds, track.id, prev));
    },
    [emitPlayEvent, getOrCreateAudio, setStatusNotice, startPlayback],
  );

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
    const next = advancePlaybackQueue(prev, "manual");
    if (next.queue.currentIndex === prev.queue.currentIndex && next.queue.trackIds.length > 0) {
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
    const next = retreatPlaybackQueue(prev);
    if (next.queue.currentIndex === prev.queue.currentIndex) {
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
      updateMediaSessionPosition(maxDuration, clamped, audio.playbackRate);
    },
    [duration, getOrCreateAudio],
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

  const toggleShuffle = useCallback((): void => {
    setQueueState((prev) => togglePlaybackShuffle(prev));
  }, []);

  const toggleRepeat = useCallback((): void => {
    setQueueState((prev) => togglePlaybackRepeat(prev));
  }, []);

  const jumpToIndex = useCallback(
    (index: number): void => {
      consecutiveOfflineSkipsRef.current = 0;
      setStatusNotice(null);
      const targetId = queueStateRef.current.queue.trackIds[index];
      if (!targetId) {
        return;
      }
      if (targetId === loadedTrackIdRef.current) {
        emitPlayEvent(listeningTrackerRef.current?.flush({ completed: false }) ?? null);
        const audio = getOrCreateAudio();
        audio.currentTime = 0;
        startPlayback(audio);
        return;
      }
      autoPlayNextLoadRef.current = true;
      setQueueState((prev) => jumpToQueueIndex(prev, index));
    },
    [emitPlayEvent, getOrCreateAudio, setStatusNotice, startPlayback],
  );

  const enqueueTrack = useCallback((track: Track): void => {
    setTracksById((prev) => {
      const next = new Map(prev);
      next.set(track.id, track);
      return next;
    });
    setQueueState((prev) => appendTrackToQueue(prev, track.id));
  }, []);

  const playTrackNext = useCallback((track: Track): void => {
    setErrorMessage(null);
    setTracksById((prev) => {
      const next = new Map(prev);
      next.set(track.id, track);
      return next;
    });
    if (queueStateRef.current.queue.trackIds.length === 0) {
      autoPlayNextLoadRef.current = true;
    }
    setQueueState((prev) => playTrackNextInQueue(prev, track.id));
  }, []);

  const reorderQueue = useCallback((fromIndex: number, toIndex: number): void => {
    setQueueState((prev) => reorderQueueTrack(prev, fromIndex, toIndex));
  }, []);

  const removeQueueIndex = useCallback((index: number): void => {
    setQueueState((prev) => removeTrackFromQueue(prev, index));
  }, []);

  const clearQueue = useCallback((): void => {
    prewarmScheduler.cancel();
    setQueueState((prev) => clearPlaybackQueue(prev));
  }, [prewarmScheduler]);

  const stopAndClearQueue = useCallback((): void => {
    emitPlayEvent(
      listeningTrackerRef.current?.flush({ completed: false, resetTrack: true }) ?? null,
    );
    loadNonceRef.current += 1;
    prewarmScheduler.cancel();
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
    lastKnownTimeRef.current = 0;
    setIsPlaying(false);
    setIsBuffering(false);
    setCurrentTime(0);
    setDuration(0);
    setErrorMessage(null);
    setStatusNotice(null);
    setMediaSessionTrack(null);
    updateMediaSessionPlaybackState("none");
    commitQueueState(createEmptyPlaybackQueueState());
  }, [
    commitQueueState,
    emitPlayEvent,
    prewarmScheduler,
    revokeActiveBlobUrl,
    setMediaSessionTrack,
    setStatusNotice,
  ]);

  // Attach persistent single <audio> event listeners once.
  useEffect(() => {
    const audio = getOrCreateAudio();
    return attachAudioElementListeners({
      audio,
      getLoadedTrackId: () => loadedTrackIdRef.current,
      setLoadedTrackId: (trackId) => {
        loadedTrackIdRef.current = trackId;
      },
      getQueueState: () => queueStateRef.current,
      getTrackById: (trackId) => tracksByIdRef.current.get(trackId) ?? null,
      getTrackStreamUrl: (trackId) => apiClientRef.current.getTrackStreamUrl(trackId),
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
      resolveOfflineAudioUrl: () => resolveOfflineAudioUrlRef.current,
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
      playbackLog: playbackLogRef.current,
    });
  }, [
    commitQueueState,
    emitPlayEvent,
    getOrCreateAudio,
    prewarmScheduler,
    revokeActiveBlobUrl,
    setMediaSessionTrack,
    setStatusNotice,
    startPlayback,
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

    if (loadedTrackIdRef.current === currentTrack.id) {
      return;
    }

    emitPlayEvent(listeningTrackerRef.current?.selectTrack(currentTrack.id) ?? null);
    loadNonceRef.current += 1;
    const currentLoadNonce = loadNonceRef.current;
    loadedTrackIdRef.current = currentTrack.id;
    offlineFallbackTriedTrackRef.current = null;
    lastKnownTimeRef.current = 0;
    revokeActiveBlobUrl();
    setErrorMessage(null);
    setCurrentTime(0);
    setDuration(currentTrack.durationSeconds);
    setIsBuffering(true);

    const shouldAutoPlay = autoPlayNextLoadRef.current;
    autoPlayNextLoadRef.current = false;

    loadAudioElementSource({
      audio,
      trackId: currentTrack.id,
      expectedNonce: currentLoadNonce,
      shouldAutoPlay,
      getTrackStreamUrl: (trackId) => apiClient.getTrackStreamUrl(trackId),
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
      offlineResolver: resolveOfflineAudioUrlRef.current,
      isOfflineWithoutSwController: detectOfflineWithoutSwController,
    });
  }, [
    apiClient,
    currentTrack,
    emitPlayEvent,
    getOrCreateAudio,
    revokeActiveBlobUrl,
    setMediaSessionTrack,
    startPlayback,
  ]);

  // Fire-and-forget pre-warming for the next 1–2 tracks in PlaybackQueue while playing online.
  useEffect(() => {
    if (!isPlaying || activeBlobUrlRef.current !== null) {
      return;
    }
    prewarmScheduler.schedule(queueState.queue);
  }, [isPlaying, prewarmScheduler, queueState.queue]);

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
  }, [getOrCreateAudio, playNext, playPrevious, resumeCurrentAudio, seekTo]);

  return useMemo(
    () => ({
      queue: queueState.queue,
      currentTrack,
      queuedTracks,
      isPlaying,
      isBuffering,
      currentTime,
      duration,
      volume,
      muted,
      errorMessage,
      statusNotice,
      playTrackFromList,
      togglePlayPause,
      playNext,
      playPrevious,
      seekTo,
      setVolume,
      toggleMute,
      toggleShuffle,
      toggleRepeat,
      jumpToIndex,
      enqueueTrack,
      playTrackNext,
      reorderQueue,
      removeQueueIndex,
      clearQueue,
      stopAndClearQueue,
      syncTrack,
      getAudioElement: getOrCreateAudio,
      getCurrentAudioTime,
    }),
    [
      clearQueue,
      currentTime,
      currentTrack,
      duration,
      enqueueTrack,
      errorMessage,
      getCurrentAudioTime,
      getOrCreateAudio,
      isBuffering,
      isPlaying,
      jumpToIndex,
      muted,
      playNext,
      playPrevious,
      playTrackFromList,
      playTrackNext,
      queueState.queue,
      queuedTracks,
      removeQueueIndex,
      reorderQueue,
      seekTo,
      setVolume,
      statusNotice,
      stopAndClearQueue,
      syncTrack,
      toggleMute,
      togglePlayPause,
      toggleRepeat,
      toggleShuffle,
      volume,
    ],
  );
}
