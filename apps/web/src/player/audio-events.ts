import type { Track } from "@hum/domain";
import type { FlushedPlayEvent, ListeningTracker } from "./listening-tracker";
import { updateMediaSessionPlaybackState, updateMediaSessionPosition } from "./media-session";
import {
  type PlaybackAudioSource,
  type PlaybackDebugLog,
  type PlaybackLogEventType,
  defaultPlaybackDebugLog,
  readDocumentVisibilityState,
} from "./playback-log";
import { type PlaybackQueueState, advancePlaybackQueue, getCurrentTrackId } from "./playback-queue";
import {
  DEFAULT_WATCHDOG_INTERVAL_MS,
  DEFAULT_WATCHDOG_MAX_STALL_TICKS,
  createPlaybackWatchdog,
} from "./playback-watchdog";
import type { QueuePrewarmScheduler } from "./prewarm-scheduler";

export const ENDED_CASCADE_WINDOW_MS = 500;
export const MAX_CONSECUTIVE_OFFLINE_SKIPS = 5;

export interface AudioElementLike {
  src: string;
  currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly muted: boolean;
  readonly volume: number;
  readonly playbackRate: number;
  readonly readyState: number;
  readonly networkState: number;
  readonly error: { readonly code: number } | null;
  load(): void;
  pause(): void;
  play(): Promise<void> | undefined;
  addEventListener(type: string, listener: () => void, options?: { readonly once?: boolean }): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface AttachAudioListenersContext {
  readonly audio: AudioElementLike;
  readonly getLoadedTrackId: () => string | null;
  readonly setLoadedTrackId: (trackId: string | null) => void;
  readonly getQueueState: () => PlaybackQueueState;
  readonly getTrackById: (trackId: string) => Track | null;
  readonly getTrackStreamUrl: (trackId: string) => string;
  readonly getLoadNonce: () => number;
  readonly advanceLoadNonce: () => number;
  readonly getListeningTracker: () => ListeningTracker | null;
  readonly getOfflineFallbackTriedTrack: () => string | null;
  readonly setOfflineFallbackTriedTrack: (trackId: string | null) => void;
  readonly resolveOfflineAudioUrl: () => ((trackId: string) => Promise<string | null>) | undefined;
  readonly setActiveBlobUrl: (url: string | null) => void;
  readonly getActiveSource: () => PlaybackAudioSource;
  readonly setActiveSource: (source: PlaybackAudioSource) => void;
  readonly getLastKnownTime: () => number;
  readonly setLastKnownTime: (seconds: number) => void;
  readonly setMediaSessionTrack: (track: Track | null) => void;
  readonly commitQueueState: (next: PlaybackQueueState) => void;
  readonly setIsPlaying: (value: boolean) => void;
  readonly setIsBuffering: (value: boolean) => void;
  readonly setCurrentTime: (seconds: number) => void;
  readonly setDuration: (seconds: number) => void;
  readonly setErrorMessage: (message: string | null) => void;
  readonly setStatusNotice: (message: string | null) => void;
  readonly getConsecutiveOfflineSkips: () => number;
  readonly incrementConsecutiveOfflineSkips: () => number;
  readonly resetConsecutiveOfflineSkips: () => void;
  readonly emitPlayEvent: (event: FlushedPlayEvent | null, keepalive?: boolean) => void;
  readonly revokeActiveBlobUrl: () => void;
  readonly prewarmScheduler: QueuePrewarmScheduler;
  readonly startPlayback: (audio: AudioElementLike) => void;
  readonly consumeEndOfTrackSleepTimer?: (() => boolean) | undefined;
  readonly onBeforeEnded?: (() => boolean) | undefined;
  readonly onTimeProgress?: ((currentTime: number, duration: number) => void) | undefined;
  readonly onAudioPaused?: (() => void) | undefined;
  readonly isOnline?: (() => boolean) | undefined;
  readonly isOfflineWithoutSwController?: (() => boolean) | undefined;
  readonly playbackLog?: PlaybackDebugLog | undefined;
  readonly now?: (() => number) | undefined;
  readonly endedCascadeWindowMs?: number | undefined;
  readonly watchdogIntervalMs?: number | undefined;
  readonly watchdogMaxStallTicks?: number | undefined;
}

export function isBrowserOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine;
}

export function detectOfflineWithoutSwController(): boolean {
  return (
    typeof navigator !== "undefined" &&
    !navigator.onLine &&
    !("serviceWorker" in navigator && navigator.serviceWorker.controller)
  );
}

export interface LoadAudioElementSourceParams {
  readonly audio: AudioElementLike;
  readonly trackId: string;
  readonly expectedNonce: number;
  readonly shouldAutoPlay: boolean;
  readonly getTrackStreamUrl: (trackId: string) => string;
  readonly getLoadNonce: () => number;
  readonly getLoadedTrackId: () => string | null;
  readonly setOfflineFallbackTriedTrack: (trackId: string | null) => void;
  readonly setActiveBlobUrl: (url: string | null) => void;
  readonly setActiveSource: (source: PlaybackAudioSource) => void;
  readonly startPlayback: (audio: AudioElementLike) => void;
  readonly offlineResolver: ((trackId: string) => Promise<string | null>) | undefined;
  readonly isOfflineWithoutSwController: () => boolean;
  readonly onBlobResolved?: (() => void) | undefined;
  readonly onBlobMissing?: (() => boolean) | undefined;
}

/**
 * Loads `trackId` into `<audio>` synchronously via `/api/tracks/:id/stream` whenever online or
 * controlled by a Service Worker, falling back to async Blob URL only when offline with no SW.
 */
export function loadAudioElementSource(params: LoadAudioElementSourceParams): void {
  const { audio, trackId, expectedNonce, shouldAutoPlay } = params;

  const loadNetworkOrSwStream = (): void => {
    params.setActiveSource("sw-or-network");
    audio.src = params.getTrackStreamUrl(trackId);
    audio.load();
    if (shouldAutoPlay) {
      params.startPlayback(audio);
    }
  };

  if (params.isOfflineWithoutSwController() && params.offlineResolver) {
    params.setOfflineFallbackTriedTrack(trackId);
    params.setActiveSource("blob");
    void params
      .offlineResolver(trackId)
      .catch(() => null)
      .then((blobUrl) => {
        if (params.getLoadNonce() !== expectedNonce || params.getLoadedTrackId() !== trackId) {
          if (blobUrl) {
            URL.revokeObjectURL(blobUrl);
          }
          return;
        }
        if (blobUrl) {
          params.setActiveBlobUrl(blobUrl);
          audio.src = blobUrl;
          audio.load();
          if (shouldAutoPlay) {
            params.startPlayback(audio);
          }
          params.onBlobResolved?.();
          return;
        }
        if (params.onBlobMissing?.()) {
          return;
        }
        loadNetworkOrSwStream();
        params.onBlobResolved?.();
      });
    return;
  }

  loadNetworkOrSwStream();
}

export function attachAudioElementListeners(ctx: AttachAudioListenersContext): () => void {
  const { audio } = ctx;
  const playbackLog = ctx.playbackLog ?? defaultPlaybackDebugLog;
  const now = ctx.now ?? (() => Date.now());
  const isOnline = ctx.isOnline ?? isBrowserOnline;
  const isOfflineWithoutSwController =
    ctx.isOfflineWithoutSwController ?? detectOfflineWithoutSwController;
  const endedCascadeWindowMs = ctx.endedCascadeWindowMs ?? ENDED_CASCADE_WINDOW_MS;

  let isPlayingActive = false;
  let lastEndedHandledNonce: number | null = null;
  let lastEndedHandledAtMs = Number.NEGATIVE_INFINITY;

  const logEvent = (event: PlaybackLogEventType, detail?: string): void => {
    playbackLog.record({
      event,
      trackId: ctx.getLoadedTrackId(),
      source: ctx.getActiveSource(),
      currentTime: audio.currentTime,
      readyState: audio.readyState,
      networkState: audio.networkState,
      visibilityState: readDocumentVisibilityState(),
      ...(detail !== undefined ? { detail } : {}),
    });
  };

  const watchdog = createPlaybackWatchdog({
    audio,
    isPlaying: () => isPlayingActive,
    getLoadedTrackId: ctx.getLoadedTrackId,
    getLoadNonce: ctx.getLoadNonce,
    getLastKnownTime: ctx.getLastKnownTime,
    startPlayback: () => ctx.startPlayback(audio),
    onRecover: (restoreTime) => {
      logEvent("watchdog-recover", `seek=${restoreTime.toFixed(2)}s`);
    },
    intervalMs: ctx.watchdogIntervalMs ?? DEFAULT_WATCHDOG_INTERVAL_MS,
    maxStallTicks: ctx.watchdogMaxStallTicks ?? DEFAULT_WATCHDOG_MAX_STALL_TICKS,
  });

  function handoffToTrackSynchronously(
    nextQueueState: PlaybackQueueState,
    nextTrackId: string,
  ): void {
    // 1. Update tracking refs and MediaSession before touching audio.src so any synchronous
    //    `emptied` event fired by `audio.load()` observes the new track/nonce.
    const nextTrack = ctx.getTrackById(nextTrackId);
    ctx.getListeningTracker()?.selectTrack(nextTrackId, nextTrack?.durationSeconds ?? null);
    const nextNonce = ctx.advanceLoadNonce();
    ctx.setLoadedTrackId(nextTrackId);
    ctx.setOfflineFallbackTriedTrack(null);
    ctx.setLastKnownTime(0);
    ctx.revokeActiveBlobUrl();
    ctx.prewarmScheduler.cancel();

    if (nextTrack) {
      ctx.setMediaSessionTrack(nextTrack);
    }
    updateMediaSessionPlaybackState("playing");

    // 2. Assign source, call load(), and start playback synchronously inside the event turn
    //    (unless offline with no Service Worker controller, where async Blob fallback is required).
    const offlineResolver = ctx.resolveOfflineAudioUrl();
    const usesAsyncBlob = isOfflineWithoutSwController() && Boolean(offlineResolver);
    loadAudioElementSource({
      audio,
      trackId: nextTrackId,
      expectedNonce: nextNonce,
      shouldAutoPlay: true,
      getTrackStreamUrl: ctx.getTrackStreamUrl,
      getLoadNonce: ctx.getLoadNonce,
      getLoadedTrackId: ctx.getLoadedTrackId,
      setOfflineFallbackTriedTrack: ctx.setOfflineFallbackTriedTrack,
      setActiveBlobUrl: ctx.setActiveBlobUrl,
      setActiveSource: ctx.setActiveSource,
      startPlayback: ctx.startPlayback,
      offlineResolver,
      isOfflineWithoutSwController,
      onBlobResolved: () => {
        isPlayingActive = true;
        watchdog.start();
      },
      onBlobMissing: () => {
        if (!isOnline()) {
          attemptOfflineAutoSkip(nextTrackId);
          return true;
        }
        return false;
      },
    });
    // Mark active AFTER loadAudioElementSource so a synchronous `pause` emitted by `audio.load()`
    // during source swap cannot clear `isPlayingActive` before the watchdog starts.
    isPlayingActive = true;
    if (!usesAsyncBlob) {
      watchdog.start();
    }

    // 3. Sync React state AFTER synchronous audio handoff so iOS WebKit keeps the session alive.
    ctx.setErrorMessage(null);
    ctx.setCurrentTime(0);
    ctx.setDuration(nextTrack?.durationSeconds ?? 0);
    ctx.setIsBuffering(true);
    ctx.commitQueueState(nextQueueState);
  }

  function stopWithError(message: string): void {
    isPlayingActive = false;
    watchdog.stop();
    ctx.setIsBuffering(false);
    ctx.setIsPlaying(false);
    updateMediaSessionPlaybackState("none");
    ctx.setErrorMessage(message);
  }

  function attemptOfflineAutoSkip(failedTrackId: string): void {
    const current = ctx.getQueueState();
    const queueLength = current.queue.trackIds.length;
    const maxSkips = Math.min(queueLength, MAX_CONSECUTIVE_OFFLINE_SKIPS);
    const currentSkips = ctx.getConsecutiveOfflineSkips();

    if (queueLength <= 1 || currentSkips >= maxSkips) {
      logEvent("offline-skip", `stopped:guard=${currentSkips}/${maxSkips}`);
      ctx.setStatusNotice(null);
      stopWithError("No cached tracks available offline");
      return;
    }

    const prevTrackId = getCurrentTrackId(current.queue);
    const next = advancePlaybackQueue(current, "ended");
    const nextTrackId = getCurrentTrackId(next.queue);
    if (
      !nextTrackId ||
      (nextTrackId === prevTrackId && next.queue.currentIndex === current.queue.currentIndex) ||
      nextTrackId === failedTrackId
    ) {
      logEvent("offline-skip", "stopped:end-of-queue");
      ctx.setStatusNotice(null);
      stopWithError("Unable to stream this track offline");
      return;
    }

    const skipCount = ctx.incrementConsecutiveOfflineSkips();
    logEvent("offline-skip", `skip=${skipCount}/${maxSkips} next=${nextTrackId}`);
    ctx.setStatusNotice("Skipped uncached track");
    ctx.emitPlayEvent(
      ctx.getListeningTracker()?.flush({
        completed: false,
        mediaCurrentTimeSeconds: audio.currentTime,
      }) ?? null,
    );
    handoffToTrackSynchronously(next, nextTrackId);
  }

  const syncAudioVolumeToTracker = (): void => {
    ctx.getListeningTracker()?.onVolumeChange(audio.muted, audio.volume, audio.currentTime);
  };

  syncAudioVolumeToTracker();

  const handlePlay = (): void => {
    isPlayingActive = true;
    ctx.setIsPlaying(true);
    ctx.setIsBuffering(false);
    updateMediaSessionPlaybackState("playing");
    syncAudioVolumeToTracker();
    ctx.getListeningTracker()?.onPlay(audio.currentTime);
    logEvent("play");
    watchdog.start();
  };

  const handlePlaying = (): void => {
    isPlayingActive = true;
    ctx.resetConsecutiveOfflineSkips();
    ctx.setIsPlaying(true);
    ctx.setIsBuffering(false);
    updateMediaSessionPlaybackState("playing");
    syncAudioVolumeToTracker();
    ctx.getListeningTracker()?.onPlaying(audio.currentTime);
    logEvent("playing");
    watchdog.start();
  };

  const handleVolumeChange = (): void => {
    syncAudioVolumeToTracker();
  };

  const handlePause = (): void => {
    isPlayingActive = false;
    watchdog.stop();
    if (Number.isFinite(audio.currentTime) && audio.currentTime > 0) {
      ctx.setLastKnownTime(audio.currentTime);
    }
    ctx.setIsPlaying(false);
    ctx.getListeningTracker()?.onPause(audio.currentTime);
    updateMediaSessionPlaybackState(ctx.getLoadedTrackId() ? "paused" : "none");
    if (!audio.ended) {
      ctx.onAudioPaused?.();
    }
    logEvent("pause");
  };

  const handleTimeUpdate = (): void => {
    if (Number.isFinite(audio.currentTime)) {
      ctx.setLastKnownTime(audio.currentTime);
      watchdog.onProgress(audio.currentTime);
      syncAudioVolumeToTracker();
      ctx.getListeningTracker()?.onTimeUpdate(audio.currentTime, audio.paused, audio.playbackRate);
    }
    ctx.setCurrentTime(audio.currentTime);
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      updateMediaSessionPosition(audio.duration, audio.currentTime, audio.playbackRate);
    }
    if (Number.isFinite(audio.currentTime)) {
      ctx.onTimeProgress?.(audio.currentTime, audio.duration);
    }
  };

  const handleLoadedMetadata = (): void => {
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      ctx.setDuration(audio.duration);
      ctx.getListeningTracker()?.setTrackDuration(audio.duration);
      updateMediaSessionPosition(audio.duration, audio.currentTime, audio.playbackRate);
    }
    ctx.setIsBuffering(false);
  };

  const handleWaiting = (): void => {
    ctx.setIsBuffering(true);
    ctx.getListeningTracker()?.onWaiting(audio.currentTime);
    logEvent("waiting");
  };

  const handleCanPlay = (): void => {
    ctx.setIsBuffering(false);
    ctx.getListeningTracker()?.onCanPlay(audio.currentTime);
  };

  const handleStalled = (): void => {
    ctx.getListeningTracker()?.onWaiting(audio.currentTime);
    logEvent("stalled");
  };

  const handleSuspend = (): void => {
    logEvent("suspend");
  };

  const handleEmptied = (): void => {
    ctx.getListeningTracker()?.onPause(audio.currentTime);
    logEvent("emptied");
  };

  const handleEnded = (): void => {
    const loadedTrackId = ctx.getLoadedTrackId();
    if (loadedTrackId === null) {
      return;
    }
    if (ctx.onBeforeEnded?.()) {
      return;
    }

    const current = ctx.getQueueState();
    const queueTrackId = getCurrentTrackId(current.queue);
    const currentNonce = ctx.getLoadNonce();
    const timestampMs = now();

    if (queueTrackId !== null && loadedTrackId !== queueTrackId) {
      logEvent("ended", "suppressed:stale-track");
      return;
    }
    if (current.queue.repeatMode !== "one" && lastEndedHandledNonce === currentNonce) {
      logEvent("ended", "suppressed:duplicate-nonce");
      return;
    }
    if (
      timestampMs >= lastEndedHandledAtMs &&
      timestampMs - lastEndedHandledAtMs < endedCascadeWindowMs
    ) {
      logEvent("ended", "suppressed:cascade");
      return;
    }

    lastEndedHandledAtMs = timestampMs;
    if (current.queue.repeatMode !== "one") {
      lastEndedHandledNonce = currentNonce;
    }

    logEvent("ended");
    watchdog.stop();
    const endedMediaTime =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? Math.max(audio.currentTime, audio.duration)
        : audio.currentTime;
    ctx.emitPlayEvent(
      ctx.getListeningTracker()?.flush({
        completed: true,
        mediaCurrentTimeSeconds: endedMediaTime,
      }) ?? null,
    );

    if (ctx.consumeEndOfTrackSleepTimer?.()) {
      isPlayingActive = false;
      ctx.setIsPlaying(false);
      ctx.setIsBuffering(false);
      updateMediaSessionPlaybackState("paused");
      return;
    }

    if (current.queue.repeatMode === "one") {
      audio.currentTime = 0;
      ctx.setLastKnownTime(0);
      ctx.setCurrentTime(0);
      isPlayingActive = true;
      ctx.startPlayback(audio);
      watchdog.start();
      return;
    }

    const prevTrackId = getCurrentTrackId(current.queue);
    const next = advancePlaybackQueue(current, "ended");
    const nextTrackId = getCurrentTrackId(next.queue);
    if (
      nextTrackId &&
      (nextTrackId !== prevTrackId || next.queue.currentIndex !== current.queue.currentIndex)
    ) {
      handoffToTrackSynchronously(next, nextTrackId);
    } else {
      isPlayingActive = false;
      ctx.setLastKnownTime(0);
      ctx.setIsPlaying(false);
      ctx.setIsBuffering(false);
      updateMediaSessionPlaybackState("none");
    }
  };

  const handleError = (): void => {
    const errorDetail = audio.error ? `code=${audio.error.code}` : "media-error";
    logEvent("error", errorDetail);
    watchdog.stop();
    ctx.getListeningTracker()?.onPause(audio.currentTime);

    const failedTrackId = ctx.getLoadedTrackId();
    const resolver = ctx.resolveOfflineAudioUrl();
    if (failedTrackId && resolver && ctx.getOfflineFallbackTriedTrack() !== failedTrackId) {
      ctx.setOfflineFallbackTriedTrack(failedTrackId);
      const expectedNonce = ctx.getLoadNonce();
      void resolver(failedTrackId)
        .catch(() => null)
        .then((blobUrl) => {
          if (ctx.getLoadNonce() !== expectedNonce || ctx.getLoadedTrackId() !== failedTrackId) {
            if (blobUrl) {
              URL.revokeObjectURL(blobUrl);
            }
            return;
          }
          if (!blobUrl) {
            if (!isOnline()) {
              attemptOfflineAutoSkip(failedTrackId);
              return;
            }
            stopWithError("Unable to stream this track");
            return;
          }
          ctx.revokeActiveBlobUrl();
          ctx.prewarmScheduler.cancel();
          ctx.setActiveBlobUrl(blobUrl);
          ctx.setActiveSource("blob");
          ctx.setErrorMessage(null);
          audio.src = blobUrl;
          audio.load();
          isPlayingActive = true;
          ctx.startPlayback(audio);
          watchdog.start();
        });
      return;
    }

    if (failedTrackId && !isOnline()) {
      attemptOfflineAutoSkip(failedTrackId);
      return;
    }

    stopWithError("Unable to stream this track");
  };

  const handlePageHide = (): void => {
    ctx.emitPlayEvent(
      ctx.getListeningTracker()?.flush({
        completed: false,
        mediaCurrentTimeSeconds: audio.currentTime,
      }) ?? null,
      true,
    );
  };

  const handleVisibilityChange = (): void => {
    const hasTrack = ctx.getLoadedTrackId() !== null;
    const isActive = hasTrack && !audio.paused && !audio.ended;
    isPlayingActive = isActive;
    if (!isActive) {
      ctx.getListeningTracker()?.onPause(audio.currentTime);
    }
    updateMediaSessionPlaybackState(!hasTrack ? "none" : isActive ? "playing" : "paused");
    ctx.setIsPlaying(isActive);
    if (hasTrack && Number.isFinite(audio.duration) && audio.duration > 0) {
      updateMediaSessionPosition(audio.duration, audio.currentTime, audio.playbackRate);
    }
    logEvent("visibilitychange");
    if (isActive) {
      watchdog.start();
    } else {
      watchdog.stop();
    }
  };

  audio.addEventListener("play", handlePlay);
  audio.addEventListener("playing", handlePlaying);
  audio.addEventListener("pause", handlePause);
  audio.addEventListener("timeupdate", handleTimeUpdate);
  audio.addEventListener("loadedmetadata", handleLoadedMetadata);
  audio.addEventListener("waiting", handleWaiting);
  audio.addEventListener("canplay", handleCanPlay);
  audio.addEventListener("stalled", handleStalled);
  audio.addEventListener("suspend", handleSuspend);
  audio.addEventListener("emptied", handleEmptied);
  audio.addEventListener("ended", handleEnded);
  audio.addEventListener("error", handleError);
  audio.addEventListener("volumechange", handleVolumeChange);
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", handlePageHide);
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleVisibilityChange);
  }

  return () => {
    watchdog.dispose();
    ctx.emitPlayEvent(
      ctx.getListeningTracker()?.flush({ completed: false, resetTrack: true }) ?? null,
      true,
    );
    audio.removeEventListener("play", handlePlay);
    audio.removeEventListener("playing", handlePlaying);
    audio.removeEventListener("pause", handlePause);
    audio.removeEventListener("timeupdate", handleTimeUpdate);
    audio.removeEventListener("loadedmetadata", handleLoadedMetadata);
    audio.removeEventListener("waiting", handleWaiting);
    audio.removeEventListener("canplay", handleCanPlay);
    audio.removeEventListener("stalled", handleStalled);
    audio.removeEventListener("suspend", handleSuspend);
    audio.removeEventListener("emptied", handleEmptied);
    audio.removeEventListener("ended", handleEnded);
    audio.removeEventListener("error", handleError);
    audio.removeEventListener("volumechange", handleVolumeChange);
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", handlePageHide);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    }
    audio.pause();
    ctx.revokeActiveBlobUrl();
  };
}
