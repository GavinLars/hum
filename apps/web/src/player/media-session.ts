import type { Track } from "@hum/domain";
import { getCanonicalSquareArtworkCacheKey } from "../offline/sw-constants";

export interface MediaSessionActionHandlers {
  readonly play: () => void;
  readonly pause: () => void;
  readonly nexttrack: () => void;
  readonly previoustrack: () => void;
  readonly seekto: (seekTime: number) => void;
}

/**
 * Registers only track-oriented MediaSession controls (`play`, `pause`, `nexttrack`,
 * `previoustrack`, `seekto`) — omitting `seekbackward` and `seekforward` so iOS Lock Screen
 * renders `<<` / `>>` track skip buttons matching Apple Music & Spotify.
 */
export function registerMediaSessionActionHandlers(
  mediaSession: Pick<MediaSession, "setActionHandler">,
  handlers: MediaSessionActionHandlers,
): () => void {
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
    handlers.play();
  });
  register("pause", () => {
    handlers.pause();
  });
  register("nexttrack", () => {
    handlers.nexttrack();
  });
  register("previoustrack", () => {
    handlers.previoustrack();
  });
  register("seekto", (details) => {
    if (typeof details.seekTime === "number") {
      handlers.seekto(details.seekTime);
    }
  });

  return () => {
    register("play", null);
    register("pause", null);
    register("nexttrack", null);
    register("previoustrack", null);
    register("seekto", null);
  };
}

function resolveMediaSessionUrl(path: string, origin: string | undefined): string {
  if (!origin) {
    return path;
  }
  try {
    return new URL(path, origin).toString();
  } catch {
    return path;
  }
}

export function buildMediaSessionArtwork(track: Track, origin?: string): MediaImage[] {
  if (track.artworkHash) {
    return [
      {
        src: resolveMediaSessionUrl(getCanonicalSquareArtworkCacheKey(track.artworkHash), origin),
        sizes: "512x512",
        type: "image/jpeg",
      },
    ];
  }

  return [
    {
      src: resolveMediaSessionUrl("/icons/icon-192.png", origin),
      sizes: "192x192",
      type: "image/png",
    },
    {
      src: resolveMediaSessionUrl("/icons/icon-512.png", origin),
      sizes: "512x512",
      type: "image/png",
    },
  ];
}

export function updateMediaSessionMetadata(track: Track | null): void {
  if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
    return;
  }

  if (!track) {
    navigator.mediaSession.metadata = null;
    return;
  }

  if (typeof MediaMetadata !== "undefined") {
    const origin =
      typeof window !== "undefined" && window.location?.origin ? window.location.origin : undefined;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.metadata.title,
      artist: track.metadata.artist ?? "Unknown Artist",
      album: track.metadata.album ?? "",
      artwork: buildMediaSessionArtwork(track, origin),
    });
  }
}

export function updateMediaSessionPlaybackState(state: MediaSessionPlaybackState): void {
  if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
    return;
  }
  try {
    navigator.mediaSession.playbackState = state;
  } catch {
    // Ignore browsers that reject playbackState writes.
  }
}

export interface ResumableAudioElement {
  src: string;
  readonly readyState: number;
  currentTime: number;
  readonly duration: number;
  load(): void;
  addEventListener(
    type: "loadedmetadata",
    listener: () => void,
    options?: { readonly once?: boolean },
  ): void;
}

/**
 * Hardens iOS Lock Screen / background pause -> resume:
 * - If iOS evicted the media buffer while suspended (`readyState < 2`), reloads the source and
 *   restores the exact saved playback position on `loadedmetadata` (guarded by `isCurrentLoad`)
 *   before invoking `startPlayback` synchronously inside the user/MediaSession gesture turn.
 * - Otherwise gently nudges `currentTime` to the saved position if non-zero to wake stalled
 *   iOS audio pipelines before calling `startPlayback`.
 */
export function resumeAudioFromSuspension(
  audio: ResumableAudioElement,
  lastKnownTime: number,
  isCurrentLoad: () => boolean,
  startPlayback: () => void,
): void {
  const savedTime =
    Number.isFinite(audio.currentTime) && audio.currentTime > 0
      ? audio.currentTime
      : Math.max(0, lastKnownTime);

  if (audio.readyState < 2 && audio.src.length > 0) {
    const restorePosition = (): void => {
      if (!isCurrentLoad()) {
        return;
      }
      if (savedTime > 0) {
        const maxDur =
          Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : savedTime;
        audio.currentTime = Math.min(savedTime, maxDur);
      }
    };
    audio.addEventListener("loadedmetadata", restorePosition, { once: true });
    audio.load();
    startPlayback();
    return;
  }

  if (savedTime > 0 && Number.isFinite(audio.currentTime)) {
    audio.currentTime = savedTime;
  }
  startPlayback();
}

export function updateMediaSessionPosition(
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
