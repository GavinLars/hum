import type { Track } from "@hum/domain";
import { getCanonicalArtworkCacheKey } from "../offline/sw-constants";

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
        src: resolveMediaSessionUrl(getCanonicalArtworkCacheKey(track.artworkHash), origin),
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
