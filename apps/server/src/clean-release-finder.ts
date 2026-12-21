import {
  type ExternalCleanReleaseCandidate,
  type ExternalCleanReleaseLookupResult,
  type Track,
  extractPrimaryArtist,
  hasCleanVersionMarker,
  normalizeArtistKey,
  normalizeTrackTitleForCleanPair,
} from "@hum/domain";
import { z } from "zod";

export type CleanReleaseFetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type CleanReleaseSleepFn = (ms: number) => Promise<void>;

export const DEFAULT_ITUNES_SEARCH_BASE_URL = "https://itunes.apple.com";
export const DEFAULT_MUSICBRAINZ_CLEAN_BASE_URL = "https://musicbrainz.org/ws/2";
export const DEFAULT_CLEAN_RELEASE_TIMEOUT_MS = 6_000;
export const DEFAULT_CLEAN_RELEASE_MIN_INTERVAL_MS = 500;
export const DEFAULT_CLEAN_RELEASE_MAX_RETRIES = 2;
export const DEFAULT_CLEAN_RELEASE_BASE_BACKOFF_MS = 400;

export interface CleanReleaseFinderOptions {
  readonly serverVersion: string;
  readonly fetchImpl?: CleanReleaseFetchLike | undefined;
  readonly itunesBaseUrl?: string | undefined;
  readonly musicBrainzBaseUrl?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly minIntervalMs?: number | undefined;
  readonly maxRetries?: number | undefined;
  readonly baseBackoffMs?: number | undefined;
  readonly sleep?: CleanReleaseSleepFn | undefined;
  readonly nowMs?: (() => number) | undefined;
}

export interface CleanReleaseFinder {
  lookupCleanReleases(track: Track): Promise<ExternalCleanReleaseLookupResult>;
}

const ItunesItemSchema = z.object({
  trackName: z.string().optional(),
  artistName: z.string().optional(),
  collectionName: z.string().optional(),
  releaseDate: z.string().optional(),
  trackViewUrl: z.string().optional(),
  trackExplicitness: z.string().optional(),
});

const ItunesResponseSchema = z.object({
  results: z.array(ItunesItemSchema).optional(),
});

const MusicBrainzRecordingSchema = z.object({
  title: z.string().optional(),
  disambiguation: z.string().optional(),
  "first-release-date": z.string().optional(),
  "artist-credit": z
    .array(
      z.object({
        name: z.string().optional(),
      }),
    )
    .optional(),
  releases: z
    .array(
      z.object({
        title: z.string().optional(),
        date: z.string().optional(),
      }),
    )
    .optional(),
});

const MusicBrainzResponseSchema = z.object({
  recordings: z.array(MusicBrainzRecordingSchema).optional(),
});

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseYearFromIsoDate(raw: string | undefined): number | null {
  if (!raw) {
    return null;
  }
  const match = /^(\d{4})/.exec(raw.trim());
  if (!match?.[1]) {
    return null;
  }
  const year = Number.parseInt(match[1], 10);
  return year >= 1000 && year <= 9999 ? year : null;
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

export function createCleanReleaseFinder(options: CleanReleaseFinderOptions): CleanReleaseFinder {
  const fetchImpl: CleanReleaseFetchLike =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const itunesBaseUrl = (options.itunesBaseUrl ?? DEFAULT_ITUNES_SEARCH_BASE_URL).replace(
    /\/+$/,
    "",
  );
  const musicBrainzBaseUrl = (
    options.musicBrainzBaseUrl ?? DEFAULT_MUSICBRAINZ_CLEAN_BASE_URL
  ).replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? DEFAULT_CLEAN_RELEASE_TIMEOUT_MS;
  const minIntervalMs = options.minIntervalMs ?? DEFAULT_CLEAN_RELEASE_MIN_INTERVAL_MS;
  const maxRetries = options.maxRetries ?? DEFAULT_CLEAN_RELEASE_MAX_RETRIES;
  const baseBackoffMs = options.baseBackoffMs ?? DEFAULT_CLEAN_RELEASE_BASE_BACKOFF_MS;
  const sleep = options.sleep ?? defaultSleep;
  const nowMs = options.nowMs ?? (() => Date.now());
  const userAgent = `hum/${options.serverVersion} (https://github.com/hum-music/hum)`;

  let lastRequestAtMs = 0;

  async function fetchJsonWithRetry(url: string): Promise<unknown | null> {
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (minIntervalMs > 0) {
        const elapsed = nowMs() - lastRequestAtMs;
        if (elapsed < minIntervalMs) {
          await sleep(minIntervalMs - elapsed);
        }
      }
      lastRequestAtMs = nowMs();

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(url, {
          method: "GET",
          headers: {
            Accept: "application/json",
            "User-Agent": userAgent,
          },
          signal: controller.signal,
        });
        if (response.ok) {
          return (await response.json()) as unknown;
        }
        if (isRetryableStatus(response.status) && attempt < maxRetries) {
          await sleep(baseBackoffMs * 2 ** attempt);
          continue;
        }
        return null;
      } catch {
        if (attempt < maxRetries) {
          await sleep(baseBackoffMs * 2 ** attempt);
          continue;
        }
        return null;
      } finally {
        clearTimeout(timer);
      }
    }
    return null;
  }

  async function searchItunes(
    targetArtist: string,
    targetArtistKey: string,
    targetTitleNormalized: string,
    rawTitle: string,
  ): Promise<readonly ExternalCleanReleaseCandidate[]> {
    const queryTerm = `${targetArtist} ${rawTitle}`.trim();
    const params = new URLSearchParams({
      term: queryTerm,
      media: "music",
      entity: "song",
      limit: "20",
    });
    const raw = await fetchJsonWithRetry(`${itunesBaseUrl}/search?${params.toString()}`);
    const parsed = ItunesResponseSchema.safeParse(raw);
    if (!parsed.success || !parsed.data.results) {
      return [];
    }

    const candidates: ExternalCleanReleaseCandidate[] = [];
    const seen = new Set<string>();

    for (const item of parsed.data.results) {
      const title = item.trackName?.trim();
      const artist = item.artistName?.trim();
      if (!title || !artist) {
        continue;
      }
      if (normalizeTrackTitleForCleanPair(title) !== targetTitleNormalized) {
        continue;
      }
      const candidateArtistKey = normalizeArtistKey(extractPrimaryArtist(artist, null));
      if (
        targetArtistKey.length > 0 &&
        candidateArtistKey !== targetArtistKey &&
        !candidateArtistKey.includes(targetArtistKey) &&
        !targetArtistKey.includes(candidateArtistKey)
      ) {
        continue;
      }

      const rawExplicitness = item.trackExplicitness?.trim().toLowerCase() ?? "";
      const hasMarker = hasCleanVersionMarker(title, item.collectionName ?? null);
      let explicitness: ExternalCleanReleaseCandidate["explicitness"] | null = null;
      if (rawExplicitness === "cleaned") {
        explicitness = "cleaned";
      } else if (hasMarker && rawExplicitness !== "explicit") {
        explicitness = "radioEdit";
      } else if (rawExplicitness === "notexplicit") {
        explicitness = "notExplicit";
      }

      if (explicitness === null) {
        continue;
      }

      const album = item.collectionName?.trim() || null;
      const dedupeKey = `${title.toLowerCase()}::${(album ?? "").toLowerCase()}::${explicitness}`;
      if (seen.has(dedupeKey)) {
        continue;
      }
      seen.add(dedupeKey);

      candidates.push({
        title: title.slice(0, 500),
        artist: artist.slice(0, 500),
        album: album ? album.slice(0, 500) : null,
        releaseYear: parseYearFromIsoDate(item.releaseDate),
        storeUrl: item.trackViewUrl?.startsWith("http") ? item.trackViewUrl.slice(0, 2000) : null,
        explicitness,
      });
    }

    // Prefer officially "cleaned" releases first, then radio edits, then notExplicit.
    const priority: Readonly<Record<ExternalCleanReleaseCandidate["explicitness"], number>> = {
      cleaned: 0,
      radioEdit: 1,
      notExplicit: 2,
    };
    return candidates
      .sort((a, b) => priority[a.explicitness] - priority[b.explicitness])
      .slice(0, 8);
  }

  async function searchMusicBrainz(
    targetArtist: string,
    targetArtistKey: string,
    targetTitleNormalized: string,
    rawTitle: string,
  ): Promise<readonly ExternalCleanReleaseCandidate[]> {
    const escapedTitle = rawTitle.replaceAll('"', '\\"');
    const escapedArtist = targetArtist.replaceAll('"', '\\"');
    const luceneQuery =
      escapedArtist.length > 0
        ? `recording:"${escapedTitle}" AND artist:"${escapedArtist}"`
        : `recording:"${escapedTitle}"`;
    const params = new URLSearchParams({
      query: luceneQuery,
      fmt: "json",
      limit: "15",
    });
    const raw = await fetchJsonWithRetry(`${musicBrainzBaseUrl}/recording?${params.toString()}`);
    const parsed = MusicBrainzResponseSchema.safeParse(raw);
    if (!parsed.success || !parsed.data.recordings) {
      return [];
    }

    const candidates: ExternalCleanReleaseCandidate[] = [];
    const seen = new Set<string>();

    for (const rec of parsed.data.recordings) {
      const title = rec.title?.trim();
      if (!title) {
        continue;
      }
      const disambiguation = rec.disambiguation?.trim() ?? "";
      const isCleanMarked =
        hasCleanVersionMarker(title, null) ||
        /\b(?:clean|radio\s+edit|edited|censored)\b/i.test(disambiguation);
      if (!isCleanMarked) {
        continue;
      }
      if (normalizeTrackTitleForCleanPair(title) !== targetTitleNormalized) {
        continue;
      }

      const creditName =
        rec["artist-credit"]
          ?.map((credit) => credit.name?.trim() ?? "")
          .filter(Boolean)
          .join(", ") || targetArtist;
      if (!creditName) {
        continue;
      }
      const candidateArtistKey = normalizeArtistKey(extractPrimaryArtist(creditName, null));
      if (
        targetArtistKey.length > 0 &&
        candidateArtistKey !== targetArtistKey &&
        !candidateArtistKey.includes(targetArtistKey) &&
        !targetArtistKey.includes(candidateArtistKey)
      ) {
        continue;
      }

      const firstRelease = rec.releases?.[0];
      const album = firstRelease?.title?.trim() || null;
      const displayTitle =
        disambiguation.length > 0 && !hasCleanVersionMarker(title, null)
          ? `${title} (${disambiguation})`
          : title;
      const dedupeKey = `${displayTitle.toLowerCase()}::${(album ?? "").toLowerCase()}`;
      if (seen.has(dedupeKey)) {
        continue;
      }
      seen.add(dedupeKey);

      candidates.push({
        title: displayTitle.slice(0, 500),
        artist: creditName.slice(0, 500),
        album: album ? album.slice(0, 500) : null,
        releaseYear: parseYearFromIsoDate(rec["first-release-date"] ?? firstRelease?.date),
        storeUrl: null,
        explicitness: /\bradio\s+edit\b/i.test(`${title} ${disambiguation}`)
          ? "radioEdit"
          : "cleaned",
      });
    }

    return candidates.slice(0, 8);
  }

  return {
    async lookupCleanReleases(track: Track): Promise<ExternalCleanReleaseLookupResult> {
      const rawTitle = track.metadata.title.trim();
      const targetTitleNormalized = normalizeTrackTitleForCleanPair(rawTitle);
      const primaryArtist =
        extractPrimaryArtist(track.metadata.artist, track.metadata.albumArtist) ||
        track.metadata.artist?.trim() ||
        "";
      const targetArtistKey = normalizeArtistKey(primaryArtist);

      if (targetTitleNormalized.length === 0) {
        return {
          trackId: track.id,
          source: "none",
          found: false,
          candidates: [],
        };
      }

      const itunesCandidates = await searchItunes(
        primaryArtist,
        targetArtistKey,
        targetTitleNormalized,
        rawTitle,
      );
      if (itunesCandidates.length > 0) {
        return {
          trackId: track.id,
          source: "itunes",
          found: true,
          candidates: [...itunesCandidates],
        };
      }

      const mbCandidates = await searchMusicBrainz(
        primaryArtist,
        targetArtistKey,
        targetTitleNormalized,
        rawTitle,
      );
      if (mbCandidates.length > 0) {
        return {
          trackId: track.id,
          source: "musicbrainz",
          found: true,
          candidates: [...mbCandidates],
        };
      }

      return {
        trackId: track.id,
        source: "none",
        found: false,
        candidates: [],
      };
    },
  };
}
