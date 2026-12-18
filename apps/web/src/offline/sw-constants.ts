export const APP_SHELL_CACHE_PREFIX = "hum-app-shell-";
export const APP_SHELL_CACHE_NAME = `${APP_SHELL_CACHE_PREFIX}v1`;
export const OFFLINE_AUDIO_CACHE_NAME = "hum-offline-audio-v1";

export const PRECACHE_URLS: readonly string[] = [
  "/",
  "/manifest.webmanifest",
  "/icons/icon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/apple-touch-icon.png",
];

export const TRACK_STREAM_PATH_PATTERN = /^\/api\/tracks\/[^/]+\/stream$/;

export function getCanonicalTrackCacheKey(trackId: string): string {
  return `/api/tracks/${encodeURIComponent(trackId)}/stream`;
}

export function getBundleIdForSmartPlaylist(smartPlaylistId: string): string {
  return `bundle:sp:${smartPlaylistId}`;
}
