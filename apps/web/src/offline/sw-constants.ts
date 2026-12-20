export const APP_SHELL_CACHE_PREFIX = "hum-app-shell-";
export const APP_SHELL_CACHE_NAME = `${APP_SHELL_CACHE_PREFIX}v1`;
export const OFFLINE_AUDIO_CACHE_NAME = "hum-offline-audio-v1";
export const OFFLINE_ARTWORK_CACHE_NAME = "hum-offline-artwork-v1";

export const PRECACHE_URLS: readonly string[] = [
  "/",
  "/manifest.webmanifest",
  "/icons/icon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/apple-touch-icon.png",
];

export const TRACK_STREAM_PATH_PATTERN = /^\/api\/tracks\/[^/]+\/stream$/;
export const ARTWORK_PATH_PATTERN = /^\/api\/artwork\/[0-9a-f]{64}$/;

export function getCanonicalTrackCacheKey(trackId: string): string {
  return `/api/tracks/${encodeURIComponent(trackId)}/stream`;
}

export function getCanonicalArtworkCacheKey(artworkHash: string): string {
  return `/api/artwork/${encodeURIComponent(artworkHash)}`;
}

export function getCanonicalSquareArtworkCacheKey(artworkHash: string): string {
  return `/api/artwork/${encodeURIComponent(artworkHash)}?square=1`;
}

export function getBundleIdForSmartPlaylist(smartPlaylistId: string): string {
  return `bundle:sp:${smartPlaylistId}`;
}

const ALBUM_BUNDLE_ID_PREFIX = "album:";

function normalizeAlbumKeyPart(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function getBundleIdForAlbum(artist: string, album: string): string {
  const normalizedArtist = normalizeAlbumKeyPart(artist) || "unknown artist";
  const normalizedAlbum = normalizeAlbumKeyPart(album) || "unknown album";
  return `${ALBUM_BUNDLE_ID_PREFIX}${normalizedArtist}::${normalizedAlbum}`;
}

export function isAlbumBundleId(bundleId: string): boolean {
  return bundleId.startsWith(ALBUM_BUNDLE_ID_PREFIX);
}

const PLAYLIST_BUNDLE_ID_PREFIX = "playlist:";

export function getBundleIdForPlaylist(playlistId: string): string {
  return `${PLAYLIST_BUNDLE_ID_PREFIX}${playlistId}`;
}

export function isPlaylistBundleId(bundleId: string): boolean {
  return bundleId.startsWith(PLAYLIST_BUNDLE_ID_PREFIX);
}

const VIBE_BUNDLE_ID_PREFIX = "vibe:";

export function getBundleIdForVibe(vibeId: string): string {
  return `${VIBE_BUNDLE_ID_PREFIX}${vibeId}`;
}

export function isVibeBundleId(bundleId: string): boolean {
  return bundleId.startsWith(VIBE_BUNDLE_ID_PREFIX);
}
