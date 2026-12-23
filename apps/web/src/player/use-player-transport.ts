import { type MutableRefObject, useCallback } from "react";
import type { AudioElementLike } from "./audio-events";
import type { FlushedPlayEvent, ListeningTracker } from "./listening-tracker";
import {
  resumeAudioFromSuspension,
  updateMediaSessionPlaybackState,
  updateMediaSessionPosition,
} from "./media-session";
import type { PlaybackAudioSource } from "./playback-log";
import {
  type PlaybackQueueState,
  advancePlaybackQueue,
  createEmptyPlaybackQueueState,
  getCurrentTrackId,
  retreatPlaybackQueue,
} from "./playback-queue";
import type { QueuePrewarmScheduler } from "./prewarm-scheduler";

export interface UsePlayerTransportParams {
  readonly audioRef: MutableRefObject<HTMLAudioElement | null>;
  readonly loadedTrackIdRef: MutableRefObject<string | null>;
  readonly activeSourceRef: MutableRefObject<PlaybackAudioSource>;
  readonly offlineFallbackTriedTrackRef: MutableRefObject<string | null>;
  readonly consecutiveOfflineSkipsRef: MutableRefObject<number>;
  readonly autoPlayNextLoadRef: MutableRefObject<boolean>;
  readonly loadNonceRef: MutableRefObject<number>;
  readonly lastKnownTimeRef: MutableRefObject<number>;
  readonly pendingResumeTimeRef: MutableRefObject<number | null>;
  readonly queueStateRef: MutableRefObject<PlaybackQueueState>;
  readonly listeningTrackerRef: MutableRefObject<ListeningTracker | null>;
  readonly volumeRef: MutableRefObject<number>;
  readonly mutedRef: MutableRefObject<boolean>;
  readonly currentTrackId: string | null;
  readonly duration: number;
  readonly prewarmScheduler: QueuePrewarmScheduler;
  readonly getOrCreateAudio: () => HTMLAudioElement;
  readonly startPlayback: (audio: AudioElementLike) => void;
  readonly commitQueueState: (next: PlaybackQueueState) => void;
  readonly emitPlayEvent: (event: FlushedPlayEvent | null, keepalive?: boolean) => void;
  readonly revokeActiveBlobUrl: () => void;
  readonly dismissUndo: () => void;
  readonly cancelSleepTimer: () => void;
  readonly notifyUserVolumeChanged: (nextVolume: number) => void;
  readonly cancelCrossfade: () => void;
  readonly syncCrossfadeVolumeAndMuted: (volume: number, muted: boolean) => void;
  readonly persistSessionNow: (seconds: number) => void;
  readonly clearCurrentProfileSession: () => void;
  readonly setMediaSessionTrack: (track: null) => void;
  readonly setIsPlaying: (playing: boolean) => void;
  readonly setIsBuffering: (buffering: boolean) => void;
  readonly setCurrentTime: (seconds: number) => void;
  readonly setDuration: (seconds: number) => void;
  readonly setVolumeState: (volume: number) => void;
  readonly setMuted: (muted: boolean) => void;
  readonly setErrorMessage: (message: string | null) => void;
  readonly setStatusNotice: (message: string | null) => void;
  readonly onBeforeManualNext?: (() => void) | undefined;
}

export interface PlayerTransportHandlers {
  readonly resumeCurrentAudio: (audio: HTMLAudioElement) => void;
  readonly togglePlayPause: () => void;
  readonly playNext: () => void;
  readonly playPrevious: () => void;
  readonly seekTo: (seconds: number) => void;
  readonly setVolume: (nextVolume: number) => void;
  readonly toggleMute: () => void;
  readonly stopAudioTransport: () => void;
  readonly stopAndClearQueue: () => void;
}

/**
 * Encapsulates playback transport actions (play/pause, skip, seek, volume/mute, stop/reset)
 * and ensures every manual transport action cancels any in-flight Desktop crossfade immediately.
 */
export function usePlayerTransport(params: UsePlayerTransportParams): PlayerTransportHandlers {
  const {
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
    cancelSleepTimer,
    notifyUserVolumeChanged,
    cancelCrossfade,
    syncCrossfadeVolumeAndMuted,
    persistSessionNow,
    clearCurrentProfileSession,
    setMediaSessionTrack,
    setIsPlaying,
    setIsBuffering,
    setCurrentTime,
    setDuration,
    setVolumeState,
    setMuted,
    setErrorMessage,
    setStatusNotice,
    onBeforeManualNext,
  } = params;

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
    [lastKnownTimeRef, loadNonceRef, setErrorMessage, startPlayback],
  );

  const togglePlayPause = useCallback((): void => {
    const audio = getOrCreateAudio();
    if (!currentTrackId) {
      return;
    }
    if (audio.paused) {
      resumeCurrentAudio(audio);
    } else {
      cancelCrossfade();
      audio.pause();
    }
  }, [cancelCrossfade, currentTrackId, getOrCreateAudio, resumeCurrentAudio]);

  const playNext = useCallback((): void => {
    onBeforeManualNext?.();
    cancelCrossfade();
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
  }, [
    autoPlayNextLoadRef,
    cancelCrossfade,
    commitQueueState,
    consecutiveOfflineSkipsRef,
    emitPlayEvent,
    getOrCreateAudio,
    listeningTrackerRef,
    onBeforeManualNext,
    queueStateRef,
    setStatusNotice,
    startPlayback,
  ]);

  const playPrevious = useCallback((): void => {
    cancelCrossfade();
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
  }, [
    autoPlayNextLoadRef,
    cancelCrossfade,
    commitQueueState,
    consecutiveOfflineSkipsRef,
    getOrCreateAudio,
    queueStateRef,
    setCurrentTime,
    setStatusNotice,
  ]);

  const seekTo = useCallback(
    (seconds: number): void => {
      cancelCrossfade();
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
    [
      cancelCrossfade,
      duration,
      getOrCreateAudio,
      lastKnownTimeRef,
      persistSessionNow,
      setCurrentTime,
    ],
  );

  const setVolume = useCallback(
    (nextVolume: number): void => {
      const clamped = Math.max(0, Math.min(1, nextVolume));
      const audio = getOrCreateAudio();
      audio.volume = clamped;
      notifyUserVolumeChanged(clamped);
      let nextMuted = mutedRef.current;
      if (clamped > 0 && audio.muted) {
        audio.muted = false;
        nextMuted = false;
        mutedRef.current = false;
        setMuted(false);
      }
      volumeRef.current = clamped;
      syncCrossfadeVolumeAndMuted(clamped, nextMuted);
      setVolumeState(clamped);
    },
    [
      getOrCreateAudio,
      mutedRef,
      notifyUserVolumeChanged,
      setMuted,
      setVolumeState,
      syncCrossfadeVolumeAndMuted,
      volumeRef,
    ],
  );

  const toggleMute = useCallback((): void => {
    const audio = getOrCreateAudio();
    const nextMuted = !audio.muted;
    audio.muted = nextMuted;
    mutedRef.current = nextMuted;
    syncCrossfadeVolumeAndMuted(volumeRef.current, nextMuted);
    setMuted(nextMuted);
  }, [getOrCreateAudio, mutedRef, setMuted, syncCrossfadeVolumeAndMuted, volumeRef]);

  const stopAudioTransport = useCallback((): void => {
    loadNonceRef.current += 1;
    prewarmScheduler.cancel();
    dismissUndo();
    cancelSleepTimer();
    cancelCrossfade();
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
  }, [
    activeSourceRef,
    audioRef,
    autoPlayNextLoadRef,
    cancelCrossfade,
    cancelSleepTimer,
    consecutiveOfflineSkipsRef,
    dismissUndo,
    loadNonceRef,
    loadedTrackIdRef,
    offlineFallbackTriedTrackRef,
    prewarmScheduler,
    revokeActiveBlobUrl,
    setErrorMessage,
    setIsBuffering,
    setIsPlaying,
    setMediaSessionTrack,
    setStatusNotice,
  ]);

  const stopAndClearQueue = useCallback((): void => {
    emitPlayEvent(
      listeningTrackerRef.current?.flush({ completed: false, resetTrack: true }) ?? null,
    );
    stopAudioTransport();
    lastKnownTimeRef.current = 0;
    setCurrentTime(0);
    setDuration(0);
    pendingResumeTimeRef.current = null;
    clearCurrentProfileSession();
    commitQueueState(createEmptyPlaybackQueueState());
  }, [
    clearCurrentProfileSession,
    commitQueueState,
    emitPlayEvent,
    lastKnownTimeRef,
    listeningTrackerRef,
    pendingResumeTimeRef,
    setCurrentTime,
    setDuration,
    stopAudioTransport,
  ]);

  return {
    resumeCurrentAudio,
    togglePlayPause,
    playNext,
    playPrevious,
    seekTo,
    setVolume,
    toggleMute,
    stopAudioTransport,
    stopAndClearQueue,
  };
}
