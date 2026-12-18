import type { PlaybackQueue, Track } from "@hum/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";
import {
  type PlaybackQueueState,
  advancePlaybackQueue,
  appendTrackToQueue,
  createEmptyPlaybackQueueState,
  getCurrentTrackId,
  jumpToQueueIndex,
  removeTrackFromQueue,
  retreatPlaybackQueue,
  startPlaybackQueue,
  togglePlaybackRepeat,
  togglePlaybackShuffle,
} from "./playback-queue";

export interface AudioPlayerController {
  readonly queue: PlaybackQueue;
  readonly currentTrack: Track | null;
  readonly queuedTracks: readonly Track[];
  readonly isPlaying: boolean;
  readonly isBuffering: boolean;
  readonly currentTime: number;
  readonly duration: number;
  readonly volume: number;
  readonly muted: boolean;
  readonly errorMessage: string | null;
  playTrackFromList(track: Track, contextTracks: readonly Track[]): void;
  togglePlayPause(): void;
  playNext(): void;
  playPrevious(): void;
  seekTo(seconds: number): void;
  setVolume(volume: number): void;
  toggleMute(): void;
  toggleShuffle(): void;
  toggleRepeat(): void;
  jumpToIndex(index: number): void;
  enqueueTrack(track: Track): void;
  removeQueueIndex(index: number): void;
  clearQueue(): void;
  syncTrack(updated: Track): void;
}

function updateMediaSessionMetadata(track: Track | null): void {
  if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
    return;
  }

  if (!track) {
    navigator.mediaSession.metadata = null;
    return;
  }

  if (typeof MediaMetadata !== "undefined") {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.metadata.title,
      artist: track.metadata.artist ?? "Unknown Artist",
      album: track.metadata.album ?? "",
      artwork: [
        { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      ],
    });
  }
}

function updateMediaSessionPosition(
  duration: number,
  position: number,
  playbackRate: number,
): void {
  if (
    typeof navigator === "undefined" ||
    !("mediaSession" in navigator) ||
    typeof navigator.mediaSession.setPositionState !== "function"
  ) {
    return;
  }
  if (!Number.isFinite(duration) || duration <= 0) {
    return;
  }
  const clampedPosition = Math.max(0, Math.min(position, duration));
  try {
    navigator.mediaSession.setPositionState({
      duration,
      position: clampedPosition,
      playbackRate: playbackRate > 0 ? playbackRate : 1,
    });
  } catch {
    // Some browsers reject setPositionState transiently while loading metadata.
  }
}

const DEFAULT_VOLUME = 0.9;

export interface UseAudioPlayerOptions {
  readonly onTrackPlayed?: ((updatedTrack: Track) => void) | undefined;
  readonly resolveOfflineAudioUrl?: ((trackId: string) => Promise<string | null>) | undefined;
}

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
  const recordedPlayTrackIdRef = useRef<string | null>(null);
  const activeBlobUrlRef = useRef<string | null>(null);
  const offlineFallbackTriedTrackRef = useRef<string | null>(null);
  const loadNonceRef = useRef(0);
  const onTrackPlayedRef = useRef(options.onTrackPlayed);
  onTrackPlayedRef.current = options.onTrackPlayed;
  const resolveOfflineAudioUrlRef = useRef(options.resolveOfflineAudioUrl);
  resolveOfflineAudioUrlRef.current = options.resolveOfflineAudioUrl;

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

  const startPlayback = useCallback((audio: HTMLAudioElement): void => {
    const playPromise = audio.play();
    if (playPromise !== undefined) {
      playPromise.catch((err: unknown) => {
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

  const playTrackFromList = useCallback(
    (track: Track, contextTracks: readonly Track[]): void => {
      setErrorMessage(null);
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
        audio.currentTime = 0;
        startPlayback(audio);
        setQueueState((prev) => startPlaybackQueue(contextIds, track.id, prev));
        return;
      }

      autoPlayNextLoadRef.current = true;
      setQueueState((prev) => startPlaybackQueue(contextIds, track.id, prev));
    },
    [getOrCreateAudio, startPlayback],
  );

  const togglePlayPause = useCallback((): void => {
    const audio = getOrCreateAudio();
    if (!currentTrackId) {
      return;
    }
    if (audio.paused) {
      setErrorMessage(null);
      startPlayback(audio);
    } else {
      audio.pause();
    }
  }, [currentTrackId, getOrCreateAudio, startPlayback]);

  const playNext = useCallback((): void => {
    const prev = queueStateRef.current;
    const next = advancePlaybackQueue(prev, "manual");
    if (next.queue.currentIndex === prev.queue.currentIndex && next.queue.trackIds.length > 0) {
      const audio = getOrCreateAudio();
      audio.currentTime = 0;
      startPlayback(audio);
      return;
    }
    autoPlayNextLoadRef.current = true;
    setQueueState(next);
  }, [getOrCreateAudio, startPlayback]);

  const playPrevious = useCallback((): void => {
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
    setQueueState(next);
  }, [getOrCreateAudio]);

  const seekTo = useCallback(
    (seconds: number): void => {
      const audio = getOrCreateAudio();
      const maxDuration =
        Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
      const clamped = Math.max(0, Math.min(seconds, maxDuration || 0));
      audio.currentTime = clamped;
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
      const targetId = queueStateRef.current.queue.trackIds[index];
      if (!targetId) {
        return;
      }
      if (targetId === loadedTrackIdRef.current) {
        const audio = getOrCreateAudio();
        audio.currentTime = 0;
        startPlayback(audio);
        return;
      }
      autoPlayNextLoadRef.current = true;
      setQueueState((prev) => jumpToQueueIndex(prev, index));
    },
    [getOrCreateAudio, startPlayback],
  );

  const enqueueTrack = useCallback((track: Track): void => {
    setTracksById((prev) => {
      const next = new Map(prev);
      next.set(track.id, track);
      return next;
    });
    setQueueState((prev) => appendTrackToQueue(prev, track.id));
  }, []);

  const removeQueueIndex = useCallback((index: number): void => {
    setQueueState((prev) => removeTrackFromQueue(prev, index));
  }, []);

  const clearQueue = useCallback((): void => {
    loadNonceRef.current += 1;
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    revokeActiveBlobUrl();
    loadedTrackIdRef.current = null;
    recordedPlayTrackIdRef.current = null;
    offlineFallbackTriedTrackRef.current = null;
    setIsPlaying(false);
    setIsBuffering(false);
    setCurrentTime(0);
    setDuration(0);
    setErrorMessage(null);
    setQueueState(createEmptyPlaybackQueueState());
  }, [revokeActiveBlobUrl]);

  // Attach persistent single <audio> event listeners once.
  useEffect(() => {
    const audio = getOrCreateAudio();

    const handlePlay = (): void => {
      setIsPlaying(true);
      setIsBuffering(false);
      if (typeof navigator !== "undefined" && "mediaSession" in navigator) {
        navigator.mediaSession.playbackState = "playing";
      }
      const activeId = loadedTrackIdRef.current;
      if (activeId && recordedPlayTrackIdRef.current !== activeId) {
        recordedPlayTrackIdRef.current = activeId;
        void apiClient
          .recordTrackPlay(activeId)
          .then((updated) => {
            syncTrack(updated);
            onTrackPlayedRef.current?.(updated);
          })
          .catch(() => {
            // Play count tracking is best-effort and should never interrupt playback.
          });
      }
    };

    const handlePause = (): void => {
      setIsPlaying(false);
      if (typeof navigator !== "undefined" && "mediaSession" in navigator) {
        navigator.mediaSession.playbackState = "paused";
      }
    };

    const handleTimeUpdate = (): void => {
      setCurrentTime(audio.currentTime);
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        updateMediaSessionPosition(audio.duration, audio.currentTime, audio.playbackRate);
      }
    };

    const handleLoadedMetadata = (): void => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
        updateMediaSessionPosition(audio.duration, audio.currentTime, audio.playbackRate);
      }
      setIsBuffering(false);
    };

    const handleWaiting = (): void => {
      setIsBuffering(true);
    };

    const handleCanPlay = (): void => {
      setIsBuffering(false);
    };

    const handleEnded = (): void => {
      const current = queueStateRef.current;
      if (current.queue.repeatMode === "one") {
        audio.currentTime = 0;
        startPlayback(audio);
        return;
      }

      const next = advancePlaybackQueue(current, "ended");
      if (next.queue.currentIndex !== current.queue.currentIndex) {
        autoPlayNextLoadRef.current = true;
        setQueueState(next);
      } else {
        setIsPlaying(false);
      }
    };

    const handleError = (): void => {
      const failedTrackId = loadedTrackIdRef.current;
      const resolver = resolveOfflineAudioUrlRef.current;
      if (failedTrackId && resolver && offlineFallbackTriedTrackRef.current !== failedTrackId) {
        offlineFallbackTriedTrackRef.current = failedTrackId;
        const expectedNonce = loadNonceRef.current;
        void resolver(failedTrackId).then((blobUrl) => {
          if (!blobUrl) {
            setIsBuffering(false);
            setIsPlaying(false);
            setErrorMessage("Unable to stream this track");
            return;
          }
          if (
            loadNonceRef.current !== expectedNonce ||
            loadedTrackIdRef.current !== failedTrackId
          ) {
            URL.revokeObjectURL(blobUrl);
            return;
          }
          revokeActiveBlobUrl();
          activeBlobUrlRef.current = blobUrl;
          setErrorMessage(null);
          audio.src = blobUrl;
          audio.load();
          startPlayback(audio);
        });
        return;
      }

      setIsBuffering(false);
      setIsPlaying(false);
      setErrorMessage("Unable to stream this track");
    };

    audio.addEventListener("play", handlePlay);
    audio.addEventListener("pause", handlePause);
    audio.addEventListener("timeupdate", handleTimeUpdate);
    audio.addEventListener("loadedmetadata", handleLoadedMetadata);
    audio.addEventListener("waiting", handleWaiting);
    audio.addEventListener("canplay", handleCanPlay);
    audio.addEventListener("ended", handleEnded);
    audio.addEventListener("error", handleError);

    return () => {
      audio.removeEventListener("play", handlePlay);
      audio.removeEventListener("pause", handlePause);
      audio.removeEventListener("timeupdate", handleTimeUpdate);
      audio.removeEventListener("loadedmetadata", handleLoadedMetadata);
      audio.removeEventListener("waiting", handleWaiting);
      audio.removeEventListener("canplay", handleCanPlay);
      audio.removeEventListener("ended", handleEnded);
      audio.removeEventListener("error", handleError);
      audio.pause();
      revokeActiveBlobUrl();
    };
  }, [apiClient, getOrCreateAudio, revokeActiveBlobUrl, startPlayback, syncTrack]);

  // Load new track source into the single persistent <audio> element when currentTrackId changes.
  useEffect(() => {
    const audio = getOrCreateAudio();

    if (!currentTrack) {
      if (loadedTrackIdRef.current !== null) {
        loadNonceRef.current += 1;
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
        revokeActiveBlobUrl();
        loadedTrackIdRef.current = null;
        recordedPlayTrackIdRef.current = null;
        offlineFallbackTriedTrackRef.current = null;
      }
      setCurrentTime(0);
      setDuration(0);
      setIsPlaying(false);
      updateMediaSessionMetadata(null);
      return;
    }

    updateMediaSessionMetadata(currentTrack);

    if (loadedTrackIdRef.current === currentTrack.id) {
      return;
    }

    loadNonceRef.current += 1;
    const currentLoadNonce = loadNonceRef.current;
    loadedTrackIdRef.current = currentTrack.id;
    recordedPlayTrackIdRef.current = null;
    offlineFallbackTriedTrackRef.current = null;
    revokeActiveBlobUrl();
    setErrorMessage(null);
    setCurrentTime(0);
    setDuration(currentTrack.durationSeconds);
    setIsBuffering(true);

    const shouldAutoPlay = autoPlayNextLoadRef.current;
    autoPlayNextLoadRef.current = false;

    const loadNetworkOrSwStream = (): void => {
      audio.src = apiClient.getTrackStreamUrl(currentTrack.id);
      audio.load();
      if (shouldAutoPlay) {
        startPlayback(audio);
      }
    };

    const isOfflineWithoutSwController =
      typeof navigator !== "undefined" &&
      !navigator.onLine &&
      !("serviceWorker" in navigator && navigator.serviceWorker.controller);

    const offlineResolver = resolveOfflineAudioUrlRef.current;
    if (isOfflineWithoutSwController && offlineResolver) {
      offlineFallbackTriedTrackRef.current = currentTrack.id;
      void offlineResolver(currentTrack.id).then((blobUrl) => {
        if (loadNonceRef.current !== currentLoadNonce) {
          if (blobUrl) {
            URL.revokeObjectURL(blobUrl);
          }
          return;
        }
        if (blobUrl) {
          activeBlobUrlRef.current = blobUrl;
          audio.src = blobUrl;
          audio.load();
          if (shouldAutoPlay) {
            startPlayback(audio);
          }
          return;
        }
        loadNetworkOrSwStream();
      });
      return;
    }

    loadNetworkOrSwStream();
  }, [apiClient, currentTrack, getOrCreateAudio, revokeActiveBlobUrl, startPlayback]);

  // Wire navigator.mediaSession action handlers for iOS Lock Screen & Control Center.
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }
    const mediaSession = navigator.mediaSession;
    const register = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null,
    ): void => {
      try {
        mediaSession.setActionHandler(action, handler);
      } catch {
        // Ignore unsupported actions in older browsers.
      }
    };

    register("play", () => {
      const audio = getOrCreateAudio();
      if (loadedTrackIdRef.current) {
        startPlayback(audio);
      }
    });
    register("pause", () => {
      audioRef.current?.pause();
    });
    register("nexttrack", () => {
      playNext();
    });
    register("previoustrack", () => {
      playPrevious();
    });
    register("seekto", (details) => {
      if (typeof details.seekTime === "number") {
        seekTo(details.seekTime);
      }
    });
    register("seekbackward", (details) => {
      const offset = details.seekOffset ?? 10;
      const current = audioRef.current?.currentTime ?? 0;
      seekTo(current - offset);
    });
    register("seekforward", (details) => {
      const offset = details.seekOffset ?? 10;
      const current = audioRef.current?.currentTime ?? 0;
      seekTo(current + offset);
    });

    return () => {
      register("play", null);
      register("pause", null);
      register("nexttrack", null);
      register("previoustrack", null);
      register("seekto", null);
      register("seekbackward", null);
      register("seekforward", null);
    };
  }, [getOrCreateAudio, playNext, playPrevious, seekTo, startPlayback]);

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
      removeQueueIndex,
      clearQueue,
      syncTrack,
    }),
    [
      clearQueue,
      currentTime,
      currentTrack,
      duration,
      enqueueTrack,
      errorMessage,
      isBuffering,
      isPlaying,
      jumpToIndex,
      muted,
      playNext,
      playPrevious,
      playTrackFromList,
      queueState.queue,
      queuedTracks,
      removeQueueIndex,
      seekTo,
      setVolume,
      syncTrack,
      toggleMute,
      togglePlayPause,
      toggleRepeat,
      toggleShuffle,
      volume,
    ],
  );
}
