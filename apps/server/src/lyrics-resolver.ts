import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { HumDatabase } from "@hum/db";
import {
  type LibraryRoot,
  type Lyrics,
  type LyricsCandidate,
  type LyricsMatchTarget,
  LyricsSchema,
  MAX_LYRICS_TEXT_BYTES,
  type RawLrclibCandidate,
  type Track,
  cleanTitleForLyricsLookup,
  isAcceptableLrclibAutoMatch,
  parseLrc,
  parseSafeRelativePathSegments,
  rankLrclibCandidates,
} from "@hum/domain";
import { z } from "zod";

export const DEFAULT_LRCLIB_BASE_URL = "https://lrclib.net";
export const DEFAULT_LRCLIB_TIMEOUT_MS = 5000;
export const MAX_SIDECAR_LRC_BYTES = MAX_LYRICS_TEXT_BYTES;
const MAX_CANDIDATES_RETURNED = 20;

export type LyricsFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface LyricsResolverOptions {
  readonly db: HumDatabase;
  readonly serverVersion: string;
  readonly fetchImpl?: LyricsFetchLike | undefined;
  readonly lrclibBaseUrl?: string | undefined;
  readonly lrclibTimeoutMs?: number | undefined;
  readonly now?: (() => string) | undefined;
}

export interface GetLyricsOptions {
  readonly forceRefresh?: boolean | undefined;
}

export interface LyricsResolver {
  getLyricsForTrack(track: Track, options?: GetLyricsOptions): Promise<Lyrics>;
  searchCandidatesForTrack(track: Track, query?: string): Promise<readonly LyricsCandidate[]>;
}

const LrclibResponseSchema = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  trackName: z.string().nullable().optional(),
  artistName: z.string().nullable().optional(),
  albumName: z.string().nullable().optional(),
  duration: z.number().nullable().optional(),
  instrumental: z.boolean().optional(),
  plainLyrics: z.string().nullable().optional(),
  syncedLyrics: z.string().nullable().optional(),
});

const LrclibSearchResponseSchema = z.array(LrclibResponseSchema);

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

function sanitizeLrclibCandidate(raw: z.infer<typeof LrclibResponseSchema>): RawLrclibCandidate {
  return {
    id: raw.id,
    trackName: raw.trackName,
    artistName: raw.artistName,
    albumName: raw.albumName,
    duration: raw.duration,
    instrumental: raw.instrumental,
    plainLyrics: normalizeNonEmpty(raw.plainLyrics),
    syncedLyrics: normalizeNonEmpty(raw.syncedLyrics),
  };
}

function buildMatchTarget(track: Track): LyricsMatchTarget {
  return {
    title: track.metadata.title.trim(),
    artist: (track.metadata.artist ?? track.metadata.albumArtist ?? "").trim() || null,
    album: track.metadata.album?.trim() || null,
    durationSeconds: track.durationSeconds,
  };
}

type LrclibLookupOutcome =
  | {
      readonly kind: "found";
      readonly plainLyrics: string | null;
      readonly syncedLrc: string | null;
    }
  | { readonly kind: "not_found" }
  | { readonly kind: "transient_error" };

type LrclibHttpResult<T> =
  | { readonly kind: "ok"; readonly data: T }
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

  async function fetchLrclibJson<T>(
    url: string,
    schema: z.ZodType<T>,
  ): Promise<LrclibHttpResult<T>> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, lrclibTimeoutMs);

    try {
      const response = await fetchFn(url, {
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
      const parsed = schema.safeParse(rawJson);
      if (!parsed.success) {
        return { kind: "transient_error" };
      }
      return { kind: "ok", data: parsed.data };
    } catch {
      return { kind: "transient_error" };
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchSearchCandidates(
    params: URLSearchParams,
  ): Promise<LrclibHttpResult<readonly RawLrclibCandidate[]>> {
    const result = await fetchLrclibJson(
      `${lrclibBaseUrl}/api/search?${params.toString()}`,
      LrclibSearchResponseSchema,
    );
    if (result.kind !== "ok") {
      return result;
    }
    return {
      kind: "ok",
      data: result.data.map(sanitizeLrclibCandidate),
    };
  }

  async function lookupLrclib(track: Track): Promise<LrclibLookupOutcome> {
    const target = buildMatchTarget(track);
    if (target.title.length === 0 || !target.artist) {
      return { kind: "not_found" };
    }

    const getParams = new URLSearchParams({
      track_name: target.title,
      artist_name: target.artist,
    });
    if (target.album) {
      getParams.set("album_name", target.album);
    }
    if (Number.isFinite(target.durationSeconds) && target.durationSeconds > 0) {
      getParams.set("duration", String(Math.round(target.durationSeconds)));
    }

    const collected: RawLrclibCandidate[] = [];
    const directRes = await fetchLrclibJson(
      `${lrclibBaseUrl}/api/get?${getParams.toString()}`,
      LrclibResponseSchema,
    );

    if (directRes.kind === "transient_error") {
      return { kind: "transient_error" };
    }

    if (directRes.kind === "ok") {
      const sanitizedRaw = sanitizeLrclibCandidate(directRes.data);
      const sanitized: RawLrclibCandidate = {
        ...sanitizedRaw,
        trackName: sanitizedRaw.trackName ?? target.title,
        artistName: sanitizedRaw.artistName ?? target.artist,
      };
      collected.push(sanitized);

      // Fast path: if /api/get returned a high-confidence synced match with tight duration, accept immediately.
      const directRanked = rankLrclibCandidates(target, [sanitized]);
      const directTop = directRanked[0];
      if (directTop?.hasSyncedLyrics && isAcceptableLrclibAutoMatch(directTop, target)) {
        const durationDiff =
          directTop.durationSeconds !== null && target.durationSeconds > 0
            ? Math.abs(target.durationSeconds - directTop.durationSeconds)
            : 0;
        if (durationDiff <= 4 && directTop.score >= 55) {
          return {
            kind: "found",
            plainLyrics: directTop.plainLyrics,
            syncedLrc: directTop.syncedLrc,
          };
        }
      }
    }

    // Fallback to /api/search so we can rank candidates by duration, album, artist, and synced quality.
    const cleanedTitle = cleanTitleForLyricsLookup(target.title);
    const searchParams = new URLSearchParams({
      track_name: cleanedTitle.length > 0 ? cleanedTitle : target.title,
      artist_name: target.artist,
    });
    const searchRes = await fetchSearchCandidates(searchParams);
    if (searchRes.kind === "ok") {
      collected.push(...searchRes.data);
    } else if (searchRes.kind === "transient_error" && collected.length === 0) {
      return { kind: "transient_error" };
    }

    const ranked = rankLrclibCandidates(target, collected);
    const best = ranked[0];
    if (best && isAcceptableLrclibAutoMatch(best, target)) {
      return {
        kind: "found",
        plainLyrics: best.plainLyrics,
        syncedLrc: best.syncedLrc,
      };
    }

    return { kind: "not_found" };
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
    async getLyricsForTrack(track: Track, getOptions?: GetLyricsOptions): Promise<Lyrics> {
      const forceRefresh = getOptions?.forceRefresh === true;
      if (!forceRefresh) {
        const cached = db.lyrics.getByTrackId(track.id);
        if (cached) {
          return cached;
        }
      }

      const flightKey = forceRefresh ? `${track.id}:refresh` : track.id;
      const existingPromise = inFlight.get(flightKey);
      if (existingPromise) {
        return existingPromise;
      }

      const promise = resolveUncached(track).finally(() => {
        inFlight.delete(flightKey);
      });
      inFlight.set(flightKey, promise);
      return promise;
    },

    async searchCandidatesForTrack(
      track: Track,
      customQuery?: string,
    ): Promise<readonly LyricsCandidate[]> {
      const target = buildMatchTarget(track);
      const trimmedQuery = customQuery?.trim() ?? "";

      const collected: RawLrclibCandidate[] = [];
      if (trimmedQuery.length > 0) {
        const res = await fetchSearchCandidates(new URLSearchParams({ q: trimmedQuery }));
        if (res.kind === "ok") {
          collected.push(...res.data);
        }
      } else {
        const cleanedTitle = cleanTitleForLyricsLookup(target.title);
        const searchTitle = cleanedTitle.length > 0 ? cleanedTitle : target.title;
        if (searchTitle.length === 0) {
          return [];
        }
        const params = new URLSearchParams({ track_name: searchTitle });
        if (target.artist) {
          params.set("artist_name", target.artist);
        }
        const res = await fetchSearchCandidates(params);
        if (res.kind === "ok") {
          collected.push(...res.data);
        }

        // If structured search returned nothing, fall back to a broad q= query.
        if (collected.length === 0) {
          const fallbackQuery = [searchTitle, target.artist ?? ""].join(" ").trim();
          if (fallbackQuery.length > 0) {
            const broadRes = await fetchSearchCandidates(new URLSearchParams({ q: fallbackQuery }));
            if (broadRes.kind === "ok") {
              collected.push(...broadRes.data);
            }
          }
        }
      }

      return rankLrclibCandidates(target, collected).slice(0, MAX_CANDIDATES_RETURNED);
    },
  };
}
