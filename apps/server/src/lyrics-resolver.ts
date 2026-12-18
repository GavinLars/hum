import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { HumDatabase } from "@hum/db";
import {
  type LibraryRoot,
  type Lyrics,
  LyricsSchema,
  type Track,
  parseLrc,
  parseSafeRelativePathSegments,
} from "@hum/domain";
import { z } from "zod";

export const DEFAULT_LRCLIB_BASE_URL = "https://lrclib.net";
export const DEFAULT_LRCLIB_TIMEOUT_MS = 5000;
export const MAX_SIDECAR_LRC_BYTES = 512 * 1024;

export type LyricsFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface LyricsResolverOptions {
  readonly db: HumDatabase;
  readonly serverVersion: string;
  readonly fetchImpl?: LyricsFetchLike | undefined;
  readonly lrclibBaseUrl?: string | undefined;
  readonly lrclibTimeoutMs?: number | undefined;
  readonly now?: (() => string) | undefined;
}

export interface LyricsResolver {
  getLyricsForTrack(track: Track): Promise<Lyrics>;
}

const LrclibResponseSchema = z.object({
  id: z.number().optional(),
  trackName: z.string().nullable().optional(),
  artistName: z.string().nullable().optional(),
  albumName: z.string().nullable().optional(),
  duration: z.number().nullable().optional(),
  instrumental: z.boolean().optional(),
  plainLyrics: z.string().nullable().optional(),
  syncedLyrics: z.string().nullable().optional(),
});

function isPathContained(rootRealPath: string, candidatePath: string): boolean {
  const normalizedRoot = path.resolve(rootRealPath);
  const normalizedCandidate = path.resolve(candidatePath);
  const relative = path.relative(normalizedRoot, normalizedCandidate);
  if (relative === "" || path.isAbsolute(relative)) {
    return false;
  }
  const segments = relative.split(/[/\\]/);
  return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

function buildSidecarLrcRelativePath(audioRelativePath: string): string {
  const normalized = audioRelativePath.replace(/\\/g, "/");
  const lastSlash = normalized.lastIndexOf("/");
  const dirPart = lastSlash >= 0 ? normalized.slice(0, lastSlash + 1) : "";
  const fileName = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
  const dotIndex = fileName.lastIndexOf(".");
  const baseName = dotIndex > 0 ? fileName.slice(0, dotIndex) : fileName;
  return `${dirPart}${baseName}.lrc`;
}

async function readContainedSidecarLrc(root: LibraryRoot, track: Track): Promise<string | null> {
  const sidecarRelativePath = buildSidecarLrcRelativePath(track.relativePath);
  const segments = parseSafeRelativePathSegments(sidecarRelativePath, {
    rejectColon: process.platform === "win32",
  });
  if (!segments) {
    return null;
  }

  let rootRealPath: string;
  try {
    rootRealPath = await realpath(root.path);
    const rootInfo = await stat(rootRealPath);
    if (!rootInfo.isDirectory()) {
      return null;
    }
  } catch {
    return null;
  }

  const lexicalCandidate = path.resolve(rootRealPath, ...segments);
  if (!isPathContained(rootRealPath, lexicalCandidate)) {
    return null;
  }

  // Verify every ancestor directory segment remains strictly contained inside LibraryRoot.
  let currentAncestor = rootRealPath;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const segment = segments[i];
    if (segment === undefined) {
      continue;
    }
    currentAncestor = path.join(currentAncestor, segment);
    try {
      const ancestorRealPath = await realpath(currentAncestor);
      if (!isPathContained(rootRealPath, ancestorRealPath)) {
        return null;
      }
    } catch {
      return null;
    }
  }

  let sidecarRealPath: string;
  try {
    sidecarRealPath = await realpath(lexicalCandidate);
  } catch {
    return null;
  }

  if (!isPathContained(rootRealPath, sidecarRealPath)) {
    return null;
  }

  try {
    const fileInfo = await stat(sidecarRealPath);
    if (!fileInfo.isFile() || fileInfo.size === 0 || fileInfo.size > MAX_SIDECAR_LRC_BYTES) {
      return null;
    }
    return await readFile(sidecarRealPath, "utf8");
  } catch {
    return null;
  }
}

function normalizeNonEmpty(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  if (Buffer.byteLength(value, "utf8") > MAX_SIDECAR_LRC_BYTES) {
    return null;
  }
  return value.trim().length > 0 ? value : null;
}

type LrclibLookupOutcome =
  | {
      readonly kind: "found";
      readonly plainLyrics: string | null;
      readonly syncedLrc: string | null;
    }
  | { readonly kind: "not_found" }
  | { readonly kind: "transient_error" };

export function createLyricsResolver(options: LyricsResolverOptions): LyricsResolver {
  const { db, serverVersion } = options;
  const fetchFn: LyricsFetchLike =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const lrclibBaseUrl = (options.lrclibBaseUrl ?? DEFAULT_LRCLIB_BASE_URL).replace(/\/+$/, "");
  const lrclibTimeoutMs = options.lrclibTimeoutMs ?? DEFAULT_LRCLIB_TIMEOUT_MS;
  const now = options.now ?? (() => new Date().toISOString());
  const userAgent = `hum/${serverVersion} (https://github.com/hum-music/hum)`;

  const inFlight = new Map<string, Promise<Lyrics>>();

  async function lookupLrclib(track: Track): Promise<LrclibLookupOutcome> {
    const trackName = track.metadata.title.trim();
    const artistName = (track.metadata.artist ?? track.metadata.albumArtist ?? "").trim();
    if (trackName.length === 0 || artistName.length === 0) {
      return { kind: "not_found" };
    }

    const params = new URLSearchParams({
      track_name: trackName,
      artist_name: artistName,
    });
    const albumName = track.metadata.album?.trim();
    if (albumName && albumName.length > 0) {
      params.set("album_name", albumName);
    }
    if (Number.isFinite(track.durationSeconds) && track.durationSeconds > 0) {
      params.set("duration", String(Math.round(track.durationSeconds)));
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, lrclibTimeoutMs);

    try {
      const response = await fetchFn(`${lrclibBaseUrl}/api/get?${params.toString()}`, {
        method: "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": userAgent,
        },
        signal: controller.signal,
      });

      if (response.status === 404) {
        return { kind: "not_found" };
      }
      if (!response.ok) {
        return { kind: "transient_error" };
      }

      const rawJson: unknown = await response.json();
      const parsed = LrclibResponseSchema.safeParse(rawJson);
      if (!parsed.success) {
        return { kind: "transient_error" };
      }

      const syncedRaw = normalizeNonEmpty(parsed.data.syncedLyrics);
      const plainRaw = normalizeNonEmpty(parsed.data.plainLyrics);
      const parsedSynced = syncedRaw ? parseLrc(syncedRaw) : null;
      const syncedLrc = parsedSynced && parsedSynced.lines.length > 0 ? syncedRaw : null;
      const plainLyrics =
        plainRaw ??
        (parsedSynced && parsedSynced.plainText.length > 0 ? parsedSynced.plainText : null);

      if (syncedLrc === null && plainLyrics === null) {
        return { kind: "not_found" };
      }

      return {
        kind: "found",
        plainLyrics,
        syncedLrc,
      };
    } catch {
      return { kind: "transient_error" };
    } finally {
      clearTimeout(timer);
    }
  }

  async function resolveUncached(track: Track): Promise<Lyrics> {
    // 1. Check read-only sidecar `.lrc` file strictly contained inside LibraryRoot.
    const root = db.libraryRoots.getById(track.libraryRootId);
    if (root) {
      const sidecarText = await readContainedSidecarLrc(root, track);
      if (sidecarText !== null) {
        const parsed = parseLrc(sidecarText);
        if (parsed.lines.length > 0) {
          return db.lyrics.upsert({
            trackId: track.id,
            status: "found",
            source: "sidecar",
            syncedLrc: sidecarText,
            plainLyrics: parsed.plainText.length > 0 ? parsed.plainText : null,
            fetchedAt: now(),
          });
        }
        const trimmed = sidecarText.trim();
        if (trimmed.length > 0) {
          return db.lyrics.upsert({
            trackId: track.id,
            status: "found",
            source: "sidecar",
            syncedLrc: null,
            plainLyrics: trimmed,
            fetchedAt: now(),
          });
        }
      }
    }

    // 2. Fallback to polite LRCLIB lookup with negative caching on definitive misses.
    const outcome = await lookupLrclib(track);
    if (outcome.kind === "found") {
      return db.lyrics.upsert({
        trackId: track.id,
        status: "found",
        source: "lrclib",
        plainLyrics: outcome.plainLyrics,
        syncedLrc: outcome.syncedLrc,
        fetchedAt: now(),
      });
    }

    if (outcome.kind === "not_found") {
      return db.lyrics.upsert({
        trackId: track.id,
        status: "not_found",
        fetchedAt: now(),
      });
    }

    // Transient network / 5xx / timeout failure: do not poison the negative cache.
    return LyricsSchema.parse({
      trackId: track.id,
      status: "not_found",
      source: null,
      plainLyrics: null,
      syncedLrc: null,
      syncedLines: [],
      hasWordTimings: false,
      fetchedAt: now(),
    });
  }

  return {
    async getLyricsForTrack(track: Track): Promise<Lyrics> {
      const cached = db.lyrics.getByTrackId(track.id);
      if (cached) {
        return cached;
      }

      const existingPromise = inFlight.get(track.id);
      if (existingPromise) {
        return existingPromise;
      }

      const promise = resolveUncached(track).finally(() => {
        inFlight.delete(track.id);
      });
      inFlight.set(track.id, promise);
      return promise;
    },
  };
}
