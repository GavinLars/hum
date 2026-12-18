import type { FlushedPlayEvent, ListeningTracker } from "./listening-tracker";
import { updateMediaSessionPlaybackState, updateMediaSessionPosition } from "./media-session";
import { type PlaybackQueueState, advancePlaybackQueue } from "./playback-queue";
import type { QueuePrewarmScheduler } from "./prewarm-scheduler";

export interface AttachAudioListenersContext {
  readonly audio: HTMLAudioElement;
  readonly getLoadedTrackId: () => string | null;
  readonly getQueueState: () => PlaybackQueueState;
  readonly getLoadNonce: () => number;
  readonly getListeningTracker: () => ListeningTracker | null;
  readonly getOfflineFallbackTriedTrack: () => string | null;
  readonly setOfflineFallbackTriedTrack: (trackId: string | null) => void;
  readonly resolveOfflineAudioUrl: () => ((trackId: string) => Promise<string | null>) | undefined;
  readonly setActiveBlobUrl: (url: string | null) => void;
  readonly setLastKnownTime: (seconds: number) => void;
  readonly setAutoPlayNextLoad: (value: boolean) => void;
  readonly setQueueState: (next: PlaybackQueueState) => void;
  readonly setIsPlaying: (value: boolean) => void;
  readonly setIsBuffering: (value: boolean) => void;
  readonly setCurrentTime: (seconds: number) => void;
  readonly setDuration: (seconds: number) => void;
  readonly setErrorMessage: (message: string | null) => void;
  readonly emitPlayEvent: (event: FlushedPlayEvent | null, keepalive?: boolean) => void;
  readonly revokeActiveBlobUrl: () => void;
  readonly prewarmScheduler: QueuePrewarmScheduler;
  readonly startPlayback: (audio: HTMLAudioElement) => void;
}

export function attachAudioElementListeners(ctx: AttachAudioListenersContext): () => void {
  const { audio } = ctx;

  const handlePlay = (): void => {
    ctx.setIsPlaying(true);
    ctx.setIsBuffering(false);
    updateMediaSessionPlaybackState("playing");
    ctx.getListeningTracker()?.onPlay();
  };

  const handlePlaying = (): void => {
    ctx.setIsPlaying(true);
    ctx.setIsBuffering(false);
    updateMediaSessionPlaybackState("playing");
    ctx.getListeningTracker()?.onPlaying();
  };

  const handlePause = (): void => {
    if (Number.isFinite(audio.currentTime) && audio.currentTime > 0) {
      ctx.setLastKnownTime(audio.currentTime);
    }
    ctx.setIsPlaying(false);
    ctx.getListeningTracker()?.onPause();
    updateMediaSessionPlaybackState(ctx.getLoadedTrackId() ? "paused" : "none");
  };

  const handleTimeUpdate = (): void => {
    if (Number.isFinite(audio.currentTime)) {
      ctx.setLastKnownTime(audio.currentTime);
    }
    ctx.setCurrentTime(audio.currentTime);
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      updateMediaSessionPosition(audio.duration, audio.currentTime, audio.playbackRate);
    }
  };

  const handleLoadedMetadata = (): void => {
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      ctx.setDuration(audio.duration);
      updateMediaSessionPosition(audio.duration, audio.currentTime, audio.playbackRate);
    }
    ctx.setIsBuffering(false);
  };

  const handleWaiting = (): void => {
    ctx.setIsBuffering(true);
    ctx.getListeningTracker()?.onWaiting();
  };

  const handleCanPlay = (): void => {
    ctx.setIsBuffering(false);
    ctx.getListeningTracker()?.onCanPlay();
  };

  const handleEnded = (): void => {
    ctx.emitPlayEvent(ctx.getListeningTracker()?.flush({ completed: true }) ?? null);
    const current = ctx.getQueueState();
    if (current.queue.repeatMode === "one") {
      audio.currentTime = 0;
      ctx.startPlayback(audio);
      return;
    }

    const next = advancePlaybackQueue(current, "ended");
    if (next.queue.currentIndex !== current.queue.currentIndex) {
      ctx.setAutoPlayNextLoad(true);
      ctx.setQueueState(next);
    } else {
      ctx.setLastKnownTime(0);
      ctx.setIsPlaying(false);
      updateMediaSessionPlaybackState("none");
    }
  };

  const handleError = (): void => {
    const failedTrackId = ctx.getLoadedTrackId();
    const resolver = ctx.resolveOfflineAudioUrl();
    if (failedTrackId && resolver && ctx.getOfflineFallbackTriedTrack() !== failedTrackId) {
      ctx.setOfflineFallbackTriedTrack(failedTrackId);
      const expectedNonce = ctx.getLoadNonce();
      void resolver(failedTrackId).then((blobUrl) => {
        if (!blobUrl) {
          ctx.setIsBuffering(false);
          ctx.setIsPlaying(false);
          ctx.setErrorMessage("Unable to stream this track");
          return;
        }
        if (ctx.getLoadNonce() !== expectedNonce || ctx.getLoadedTrackId() !== failedTrackId) {
          URL.revokeObjectURL(blobUrl);
          return;
        }
        ctx.revokeActiveBlobUrl();
        ctx.prewarmScheduler.cancel();
        ctx.setActiveBlobUrl(blobUrl);
        ctx.setErrorMessage(null);
        audio.src = blobUrl;
        audio.load();
        ctx.startPlayback(audio);
      });
      return;
    }

    ctx.setIsBuffering(false);
    ctx.setIsPlaying(false);
    ctx.setErrorMessage("Unable to stream this track");
  };

  const handlePageHide = (): void => {
    ctx.emitPlayEvent(ctx.getListeningTracker()?.flush({ completed: false }) ?? null, true);
  };

  const handleVisibilityChange = (): void => {
    const hasTrack = ctx.getLoadedTrackId() !== null;
    const isActive = hasTrack && !audio.paused && !audio.ended;
    updateMediaSessionPlaybackState(!hasTrack ? "none" : isActive ? "playing" : "paused");
    ctx.setIsPlaying(isActive);
    if (hasTrack && Number.isFinite(audio.duration) && audio.duration > 0) {
      updateMediaSessionPosition(audio.duration, audio.currentTime, audio.playbackRate);
    }
  };

  audio.addEventListener("play", handlePlay);
  audio.addEventListener("playing", handlePlaying);
  audio.addEventListener("pause", handlePause);
  audio.addEventListener("timeupdate", handleTimeUpdate);
  audio.addEventListener("loadedmetadata", handleLoadedMetadata);
  audio.addEventListener("waiting", handleWaiting);
  audio.addEventListener("canplay", handleCanPlay);
  audio.addEventListener("ended", handleEnded);
  audio.addEventListener("error", handleError);
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", handlePageHide);
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleVisibilityChange);
  }

  return () => {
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
    audio.removeEventListener("ended", handleEnded);
    audio.removeEventListener("error", handleError);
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
