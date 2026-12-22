import type { ArtistTopTracksCacheRecord, HumDatabase } from "@hum/db";
import {
  ARTIST_TOP_TRACKS_CACHE_TTL_MS,
  ARTIST_TOP_TRACKS_NOT_FOUND_TTL_MS,
  type ArtistTopTracksResponse,
  DEFAULT_ARTIST_TOP_TRACKS_LIMIT,
  MAX_ARTIST_TOP_TRACKS_LIMIT,
  type Track,
  extractPrimaryArtist,
  matchOwnedTracksToTopTracks,
  normalizeArtistKey,
  rankArtistTracksByLibraryFallback,
} from "@hum/domain";
import {
  type ArtistPopularityFetcher,
  type PopularityFetchLike,
  type PopularityFetchResult,
  type PopularitySleepFn,
  createArtistPopularityFetcher,
} from "./artist-popularity-fetcher.js";

export interface ArtistTopTracksServiceOptions {
  readonly db: HumDatabase;
  readonly serverVersion: string;
  readonly fetcher?: ArtistPopularityFetcher | undefined;
  readonly fetchImpl?: PopularityFetchLike | undefined;
  readonly timeoutMs?: number | undefined;
  readonly deezerMinIntervalMs?: number | undefined;
  readonly listenBrainzMinIntervalMs?: number | undefined;
  readonly maxRetries?: number | undefined;
  readonly baseBackoffMs?: number | undefined;
  readonly maxBackoffMs?: number | undefined;
  readonly sleep?: PopularitySleepFn | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly nowIso?: (() => string) | undefined;
}

export interface GetArtistTopTracksOptions {
  readonly artist: string;
  readonly limit?: number | undefined;
  readonly refresh?: boolean | undefined;
  readonly hideLiveRecordings?: boolean | undefined;
  readonly familyMode?: boolean | undefined;
  readonly profileId?: string | undefined;
}

export interface ArtistTopTracksService {
  getTopTracksForArtist(options: GetArtistTopTracksOptions): Promise<ArtistTopTracksResponse>;
  clearCache(): number;
}

function isCacheRecordFresh(record: ArtistTopTracksCacheRecord, currentMs: number): boolean {
  const fetchedMs = Date.parse(record.fetchedAt);
  if (!Number.isFinite(fetchedMs)) {
    return false;
  }
  const ageMs = currentMs - fetchedMs;
  if (ageMs < 0) {
    return true;
  }
  const ttlMs =
    record.kind === "found" ? ARTIST_TOP_TRACKS_CACHE_TTL_MS : ARTIST_TOP_TRACKS_NOT_FOUND_TTL_MS;
  return ageMs < ttlMs;
}

function listAllOwnedTracksForArtist(
  db: HumDatabase,
  artist: string,
  hideLiveRecordings: boolean,
  familyMode: boolean,
  profileId?: string,
): readonly Track[] {
  const tracks: Track[] = [];
  let cursor: string | undefined;
  for (let pageIndex = 0; pageIndex < 25; pageIndex += 1) {
    const page = db.tracks.list({
      artist,
      sortBy: "trackNumber",
      sortDirection: "asc",
      limit: 200,
      cursor,
      hideLiveRecordings,
      familyMode,
      profileId,
    });
    tracks.push(...page.items);
    if (!page.nextCursor) {
      break;
    }
    cursor = page.nextCursor;
  }
  return tracks;
}

export function createArtistTopTracksService(
  options: ArtistTopTracksServiceOptions,
): ArtistTopTracksService {
  const { db } = options;
  const nowMs = options.nowMs ?? (() => Date.now());
  const nowIso = options.nowIso ?? (() => new Date(nowMs()).toISOString());
  const fetcher: ArtistPopularityFetcher =
    options.fetcher ??
    createArtistPopularityFetcher({
      serverVersion: options.serverVersion,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
      deezerMinIntervalMs: options.deezerMinIntervalMs,
      listenBrainzMinIntervalMs: options.listenBrainzMinIntervalMs,
      maxRetries: options.maxRetries,
      baseBackoffMs: options.baseBackoffMs,
      maxBackoffMs: options.maxBackoffMs,
      sleep: options.sleep,
      nowMs,
    });

  const inFlight = new Map<string, Promise<PopularityFetchResult>>();

  async function fetchDeduplicated(
    artistKey: string,
    artistQuery: string,
  ): Promise<PopularityFetchResult> {
    const existing = inFlight.get(artistKey);
    if (existing) {
      return existing;
    }
    const promise = fetcher.fetchArtistTopTracks(artistQuery).finally(() => {
      inFlight.delete(artistKey);
    });
    inFlight.set(artistKey, promise);
    return promise;
  }

  return {
    async getTopTracksForArtist(
      input: GetArtistTopTracksOptions,
    ): Promise<ArtistTopTracksResponse> {
      const trimmedArtist = input.artist.trim();
      const canonicalArtist = extractPrimaryArtist(trimmedArtist) || trimmedArtist;
      const limit = Math.min(
        MAX_ARTIST_TOP_TRACKS_LIMIT,
        Math.max(1, Math.trunc(input.limit ?? DEFAULT_ARTIST_TOP_TRACKS_LIMIT)),
      );
      const hideLiveRecordings =
        input.hideLiveRecordings ?? db.settings.getHideLiveRecordings(input.profileId);
      const familyMode = input.familyMode ?? db.settings.getFamilyMode(input.profileId);
      const ownedTracks = listAllOwnedTracksForArtist(
        db,
        canonicalArtist,
        hideLiveRecordings,
        familyMode,
        input.profileId,
      );
      const appearsOn = db.browse.listArtistAppearances({
        artist: canonicalArtist,
        hideLiveRecordings,
        familyMode,
        profileId: input.profileId,
      });

      if (ownedTracks.length === 0) {
        return {
          artist: canonicalArtist,
          origin: "library_fallback",
          cached: false,
          fetchedAt: null,
          items: [],
          totalMatched: 0,
          appearsOn,
        };
      }

      const artistKey = normalizeArtistKey(canonicalArtist);
      const existingCache =
        artistKey.length > 0 ? db.artistTopTracks.getByArtistKey(artistKey) : null;
      const currentMs = nowMs();

      const buildFallback = (
        cached: boolean,
        fetchedAt: string | null,
      ): ArtistTopTracksResponse => {
        const playStats = db.artistTopTracks.listArtistPlayStats(canonicalArtist, input.profileId);
        const allRanked = rankArtistTracksByLibraryFallback(
          ownedTracks,
          playStats,
          ownedTracks.length,
        );
        return {
          artist: canonicalArtist,
          origin: "library_fallback",
          cached,
          fetchedAt,
          items: allRanked.slice(0, limit),
          totalMatched: allRanked.length,
          appearsOn,
        };
      };

      const buildFromFoundCache = (
        record: Extract<ArtistTopTracksCacheRecord, { readonly kind: "found" }>,
        cached: boolean,
      ): ArtistTopTracksResponse | null => {
        const allMatched = matchOwnedTracksToTopTracks(
          ownedTracks,
          record.entries,
          MAX_ARTIST_TOP_TRACKS_LIMIT,
        );
        if (allMatched.length === 0) {
          return null;
        }
        return {
          artist: canonicalArtist,
          origin: record.source,
          cached,
          fetchedAt: record.fetchedAt,
          items: allMatched.slice(0, limit),
          totalMatched: allMatched.length,
          appearsOn,
        };
      };

      // 1. Fresh cache hit (unless explicit refresh requested)
      if (!input.refresh && existingCache && isCacheRecordFresh(existingCache, currentMs)) {
        if (existingCache.kind === "found") {
          const matchedResponse = buildFromFoundCache(existingCache, true);
          if (matchedResponse) {
            return matchedResponse;
          }
          return buildFallback(true, existingCache.fetchedAt);
        }
        return buildFallback(true, existingCache.fetchedAt);
      }

      // 2. Lazy-fetch from Deezer (primary) -> ListenBrainz (fallback)
      const fetched =
        artistKey.length > 0
          ? await fetchDeduplicated(artistKey, canonicalArtist)
          : ({ kind: "not_found" } as const);

      if (fetched.kind === "found") {
        const saved = db.artistTopTracks.replaceForArtist({
          kind: "found",
          artistKey,
          source: fetched.source,
          fetchedAt: nowIso(),
          entries: fetched.entries.map((entry) => ({
            rank: entry.rank,
            rawTitle: entry.title,
          })),
        });
        if (saved.kind === "found") {
          const matchedResponse = buildFromFoundCache(saved, false);
          if (matchedResponse) {
            return matchedResponse;
          }
          return buildFallback(false, saved.fetchedAt);
        }
      }

      if (fetched.kind === "not_found") {
        const saved = db.artistTopTracks.replaceForArtist({
          kind: "not_found",
          artistKey,
          fetchedAt: nowIso(),
        });
        return buildFallback(false, saved.fetchedAt);
      }

      // 3. Transient error (offline / timeout / 429 exhausted): preserve stale positive cache if available,
      // otherwise return library fallback WITHOUT poisoning SQLite negative cache.
      if (existingCache && existingCache.kind === "found") {
        const staleResponse = buildFromFoundCache(existingCache, true);
        if (staleResponse) {
          return staleResponse;
        }
      }

      return buildFallback(false, existingCache?.fetchedAt ?? null);
    },

    clearCache(): number {
      return db.artistTopTracks.clearAll();
    },
  };
}
