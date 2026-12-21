import type { StreamAudioVariant } from "@hum/domain";

export const APP_SHELL_CACHE_PREFIX = "hum-app-shell-";
export const APP_SHELL_CACHE_NAME = `${APP_SHELL_CACHE_PREFIX}v2`;
export const OFFLINE_AUDIO_CACHE_NAME = "hum-offline-audio-v1";
export const OFFLINE_ARTWORK_CACHE_NAME = "hum-offline-artwork-v1";

export const PRECACHE_URLS: readonly string[] = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/icons/icon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/apple-touch-icon.png",
];

const SCRIPT_SRC_PATTERN = /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
const LINK_TAG_PATTERN = /<link\b[^>]*>/gi;
const LINK_REL_PATTERN = /\brel\s*=\s*["']([^"']+)["']/i;
const LINK_HREF_PATTERN = /\bhref\s*=\s*["']([^"']+)["']/i;
const PRECACHEABLE_LINK_RELS = new Set([
  "stylesheet",
  "modulepreload",
  "preload",
  "manifest",
  "icon",
  "apple-touch-icon",
]);

function normalizeSameOriginShellAssetUrl(rawUrl: string, origin: string): string | null {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.startsWith("data:") || trimmed.startsWith("blob:")) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed, origin);
  } catch {
    return null;
  }
  if (parsed.origin !== origin) {
    return null;
  }
  if (parsed.pathname === "/api" || parsed.pathname.startsWith("/api/")) {
    return null;
  }
  return `${parsed.pathname}${parsed.search}`;
}

/**
 * Extracts same-origin eager app-shell asset URLs (`<script src>`, `<link rel="stylesheet|modulepreload|manifest|icon">`)
 * from rendered `index.html` markup so Service Worker install and offline readiness checks cache every boot bundle.
 */
export function extractAppShellAssetUrlsFromHtml(html: string, origin: string): readonly string[] {
  const seen = new Set<string>();
  const urls: string[] = [];

  const addCandidate = (rawUrl: string): void => {
    const normalized = normalizeSameOriginShellAssetUrl(rawUrl, origin);
    if (normalized !== null && !seen.has(normalized)) {
      seen.add(normalized);
      urls.push(normalized);
    }
  };

  SCRIPT_SRC_PATTERN.lastIndex = 0;
  let scriptMatch = SCRIPT_SRC_PATTERN.exec(html);
  while (scriptMatch !== null) {
    if (scriptMatch[1]) {
      addCandidate(scriptMatch[1]);
    }
    scriptMatch = SCRIPT_SRC_PATTERN.exec(html);
  }

  LINK_TAG_PATTERN.lastIndex = 0;
  let linkMatch = LINK_TAG_PATTERN.exec(html);
  while (linkMatch !== null) {
    const tag = linkMatch[0];
    const relRaw = LINK_REL_PATTERN.exec(tag)?.[1] ?? "";
    const hrefRaw = LINK_HREF_PATTERN.exec(tag)?.[1] ?? "";
    const relTokens = relRaw.toLowerCase().split(/\s+/).filter(Boolean);
    if (hrefRaw.length > 0 && relTokens.some((token) => PRECACHEABLE_LINK_RELS.has(token))) {
      addCandidate(hrefRaw);
    }
    linkMatch = LINK_TAG_PATTERN.exec(html);
  }

  return urls;
}

export const TRACK_STREAM_PATH_PATTERN = /^\/api\/tracks\/[^/]+\/stream$/;
export const ARTWORK_PATH_PATTERN = /^\/api\/artwork\/[0-9a-f]{64}$/;

export function getCanonicalTrackCacheKey(
  trackId: string,
  variant: StreamAudioVariant = "original",
): string {
  const base = `/api/tracks/${encodeURIComponent(trackId)}/stream`;
  return variant === "clean" ? `${base}?variant=clean` : base;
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
