import {
  type ArtistMediaSource,
  MAX_ARTIST_IMAGE_BYTES,
  cleanArtistForLookup,
  scoreArtistNameMatch,
} from "@hum/domain";
import { z } from "zod";
import {
  type ArtistMediaFetchLike,
  type ArtistMediaSleepFn,
  type DownloadedArtistImage,
  cleanConciseBio,
  createArtistMediaHttpClient,
  defaultArtistMediaSleep,
  isSafeRemoteImageUrl,
  looksMusicRelatedSummary,
} from "./artist-media-http.js";

export {
  type ArtistMediaFetchLike,
  type ArtistMediaSleepFn,
  type DownloadedArtistImage,
  isSafeRemoteImageUrl,
};

export const DEFAULT_MEDIA_DEEZER_BASE_URL = "https://api.deezer.com";
export const DEFAULT_MEDIA_WIKIPEDIA_BASE_URL = "https://en.wikipedia.org/api/rest_v1";
export const DEFAULT_MEDIA_THEAUDIODB_BASE_URL = "https://www.theaudiodb.com/api/v1/json/2";
export const DEFAULT_ARTIST_MEDIA_TIMEOUT_MS = 8000;
export const DEFAULT_ARTIST_MEDIA_IMAGE_TIMEOUT_MS = 12_000;
export const DEFAULT_ARTIST_MEDIA_MIN_INTERVAL_MS = 250;
export const DEFAULT_ARTIST_MEDIA_MAX_RETRIES = 2;
export const DEFAULT_ARTIST_MEDIA_BASE_BACKOFF_MS = 500;
export const DEFAULT_ARTIST_MEDIA_MAX_BACKOFF_MS = 8000;

export interface FetchedArtistMediaPayload {
  readonly bio: string | null;
  readonly portraitUrl: string | null;
  readonly heroImageUrl: string | null;
  readonly wordmarkUrl: string | null;
  readonly relatedArtistNames: readonly string[];
  readonly source: ArtistMediaSource;
  readonly sourcesHit: readonly ("deezer" | "wikipedia" | "theaudiodb")[];
}

export interface ArtistMediaFetcherOptions {
  readonly serverVersion: string;
  readonly fetchImpl?: ArtistMediaFetchLike | undefined;
  readonly deezerBaseUrl?: string | undefined;
  readonly wikipediaBaseUrl?: string | undefined;
  readonly theAudioDbBaseUrl?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly imageTimeoutMs?: number | undefined;
  readonly minIntervalMs?: number | undefined;
  readonly maxRetries?: number | undefined;
  readonly baseBackoffMs?: number | undefined;
  readonly maxBackoffMs?: number | undefined;
  readonly maxImageBytes?: number | undefined;
  readonly sleep?: ArtistMediaSleepFn | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly random?: (() => number) | undefined;
}

export interface ArtistMediaFetcher {
  fetchArtistMedia(artistName: string, signal?: AbortSignal): Promise<FetchedArtistMediaPayload>;
  downloadImage(url: string, signal?: AbortSignal): Promise<DownloadedArtistImage | null>;
}

const DeezerErrorSchema = z.object({
  type: z.string().optional(),
  message: z.string().optional(),
  code: z.number().optional(),
});

const DeezerArtistSearchResponseSchema = z.object({
  data: z
    .array(
      z.object({
        id: z.number().int().positive(),
        name: z.string(),
        nb_fan: z.number().nonnegative().optional(),
        picture_xl: z.string().optional(),
        picture_big: z.string().optional(),
        picture_medium: z.string().optional(),
      }),
    )
    .optional(),
  error: DeezerErrorSchema.optional(),
});

const DeezerRelatedArtistsResponseSchema = z.object({
  data: z
    .array(
      z.object({
        id: z.number().int().positive().optional(),
        name: z.string(),
      }),
    )
    .optional(),
  error: DeezerErrorSchema.optional(),
});

const WikipediaSummaryResponseSchema = z.object({
  type: z.string().optional(),
  title: z.string().optional(),
  description: z.string().optional(),
  extract: z.string().optional(),
  originalimage: z.object({ source: z.string() }).optional(),
  thumbnail: z.object({ source: z.string() }).optional(),
});

const TheAudioDbSearchResponseSchema = z.object({
  artists: z
    .array(
      z.object({
        strArtist: z.string().nullable().optional(),
        strBiographyEN: z.string().nullable().optional(),
        strArtistThumb: z.string().nullable().optional(),
        strArtistFanart: z.string().nullable().optional(),
        strArtistFanart2: z.string().nullable().optional(),
        strArtistFanart3: z.string().nullable().optional(),
        strArtistWideThumb: z.string().nullable().optional(),
        strArtistBanner: z.string().nullable().optional(),
        strArtistClearart: z.string().nullable().optional(),
        strArtistLogo: z.string().nullable().optional(),
      }),
    )
    .nullable()
    .optional(),
});

function isDeezerPlaceholderImage(url: string): boolean {
  return /\/images\/artist\/\/|default_artist/i.test(url);
}

function isDeezerQuotaError(data: unknown): boolean {
  if (typeof data !== "object" || data === null || !("error" in data)) {
    return false;
  }
  const parsed = DeezerErrorSchema.safeParse((data as { error?: unknown }).error);
  return parsed.success && parsed.data.code === 4;
}

export function createArtistMediaFetcher(options: ArtistMediaFetcherOptions): ArtistMediaFetcher {
  const deezerBaseUrl = (options.deezerBaseUrl ?? DEFAULT_MEDIA_DEEZER_BASE_URL).replace(
    /\/+$/,
    "",
  );
  const wikipediaBaseUrl = (options.wikipediaBaseUrl ?? DEFAULT_MEDIA_WIKIPEDIA_BASE_URL).replace(
    /\/+$/,
    "",
  );
  const theAudioDbBaseUrl = (
    options.theAudioDbBaseUrl ?? DEFAULT_MEDIA_THEAUDIODB_BASE_URL
  ).replace(/\/+$/, "");

  const http = createArtistMediaHttpClient({
    userAgent: `hum-music-server/${options.serverVersion} (https://github.com/hum-music/hum)`,
    fetchFn: options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init)),
    timeoutMs: Math.max(50, Math.trunc(options.timeoutMs ?? DEFAULT_ARTIST_MEDIA_TIMEOUT_MS)),
    imageTimeoutMs: Math.max(
      50,
      Math.trunc(options.imageTimeoutMs ?? DEFAULT_ARTIST_MEDIA_IMAGE_TIMEOUT_MS),
    ),
    minIntervalMs: Math.max(
      0,
      Math.trunc(options.minIntervalMs ?? DEFAULT_ARTIST_MEDIA_MIN_INTERVAL_MS),
    ),
    maxRetries: Math.min(
      5,
      Math.max(0, Math.trunc(options.maxRetries ?? DEFAULT_ARTIST_MEDIA_MAX_RETRIES)),
    ),
    baseBackoffMs: Math.max(
      0,
      Math.trunc(options.baseBackoffMs ?? DEFAULT_ARTIST_MEDIA_BASE_BACKOFF_MS),
    ),
    maxBackoffMs: Math.max(
      options.baseBackoffMs ?? DEFAULT_ARTIST_MEDIA_BASE_BACKOFF_MS,
      Math.trunc(options.maxBackoffMs ?? DEFAULT_ARTIST_MEDIA_MAX_BACKOFF_MS),
    ),
    maxImageBytes: Math.max(1024, Math.trunc(options.maxImageBytes ?? MAX_ARTIST_IMAGE_BYTES)),
    sleepFn: options.sleep ?? defaultArtistMediaSleep,
    nowMs: options.nowMs ?? (() => Date.now()),
    randomFn: options.random ?? (() => Math.random()),
  });

  async function fetchFromDeezer(
    cleanedArtist: string,
    signal?: AbortSignal,
  ): Promise<{
    readonly portraitUrl: string | null;
    readonly relatedArtistNames: readonly string[];
  }> {
    const searchUrl = `${deezerBaseUrl}/search/artist?q=${encodeURIComponent(cleanedArtist)}&limit=10`;
    const searchRes = await http.fetchJsonWithRetry({
      url: searchUrl,
      bucket: "deezer",
      signal,
      isQuotaJsonError: isDeezerQuotaError,
    });
    if (searchRes.kind !== "ok") {
      return { portraitUrl: null, relatedArtistNames: [] };
    }

    const parsedSearch = DeezerArtistSearchResponseSchema.safeParse(searchRes.data);
    if (!parsedSearch.success || parsedSearch.data.error) {
      return { portraitUrl: null, relatedArtistNames: [] };
    }

    let bestCandidate: NonNullable<typeof parsedSearch.data.data>[number] | null = null;
    let bestScore = 0;
    let bestFans = -1;

    for (const candidate of parsedSearch.data.data ?? []) {
      const matchScore = scoreArtistNameMatch(cleanedArtist, candidate.name);
      if (matchScore <= 0) {
        continue;
      }
      const fans = candidate.nb_fan ?? 0;
      if (matchScore > bestScore || (matchScore === bestScore && fans > bestFans)) {
        bestCandidate = candidate;
        bestScore = matchScore;
        bestFans = fans;
      }
    }

    if (bestCandidate === null) {
      return { portraitUrl: null, relatedArtistNames: [] };
    }

    const rawPicture =
      bestCandidate.picture_xl ?? bestCandidate.picture_big ?? bestCandidate.picture_medium ?? null;
    const safePicture = isSafeRemoteImageUrl(rawPicture);
    const portraitUrl =
      safePicture !== null && !isDeezerPlaceholderImage(safePicture) ? safePicture : null;

    const relatedUrl = `${deezerBaseUrl}/artist/${bestCandidate.id}/related?limit=25`;
    const relatedRes = await http.fetchJsonWithRetry({
      url: relatedUrl,
      bucket: "deezer",
      signal,
      isQuotaJsonError: isDeezerQuotaError,
    });

    const relatedArtistNames: string[] = [];
    if (relatedRes.kind === "ok") {
      const parsedRelated = DeezerRelatedArtistsResponseSchema.safeParse(relatedRes.data);
      if (parsedRelated.success && !parsedRelated.data.error) {
        for (const item of parsedRelated.data.data ?? []) {
          const trimmed = item.name.trim();
          if (trimmed.length > 0) {
            relatedArtistNames.push(trimmed);
          }
        }
      }
    }

    return { portraitUrl, relatedArtistNames };
  }

  async function fetchWikipediaSummaryCandidate(
    pageTitle: string,
    requireMusicHint: boolean,
    signal?: AbortSignal,
  ): Promise<{
    readonly bio: string | null;
    readonly portraitUrl: string | null;
  }> {
    const slug = encodeURIComponent(pageTitle.replace(/\s+/g, "_"));
    const res = await http.fetchJsonWithRetry({
      url: `${wikipediaBaseUrl}/page/summary/${slug}`,
      bucket: "wikipedia",
      signal,
    });
    if (res.kind !== "ok") {
      return { bio: null, portraitUrl: null };
    }

    const parsed = WikipediaSummaryResponseSchema.safeParse(res.data);
    if (!parsed.success || parsed.data.type === "disambiguation") {
      return { bio: null, portraitUrl: null };
    }

    const extract = parsed.data.extract ?? "";
    if (requireMusicHint && !looksMusicRelatedSummary(parsed.data.description, extract)) {
      return { bio: null, portraitUrl: null };
    }

    return {
      bio: cleanConciseBio(extract),
      portraitUrl: isSafeRemoteImageUrl(
        parsed.data.originalimage?.source ?? parsed.data.thumbnail?.source ?? null,
      ),
    };
  }

  async function fetchFromWikipedia(
    cleanedArtist: string,
    signal?: AbortSignal,
  ): Promise<{ readonly bio: string | null; readonly portraitUrl: string | null }> {
    const primary = await fetchWikipediaSummaryCandidate(cleanedArtist, true, signal);
    if (primary.bio !== null || primary.portraitUrl !== null) {
      return primary;
    }

    for (const suffix of ["(musician)", "(band)"]) {
      const disambiguated = await fetchWikipediaSummaryCandidate(
        `${cleanedArtist} ${suffix}`,
        false,
        signal,
      );
      if (disambiguated.bio !== null || disambiguated.portraitUrl !== null) {
        return disambiguated;
      }
    }

    return { bio: null, portraitUrl: null };
  }

  async function fetchFromTheAudioDb(
    cleanedArtist: string,
    signal?: AbortSignal,
  ): Promise<{
    readonly bio: string | null;
    readonly portraitUrl: string | null;
    readonly heroImageUrl: string | null;
    readonly wordmarkUrl: string | null;
  }> {
    const res = await http.fetchJsonWithRetry({
      url: `${theAudioDbBaseUrl}/search.php?s=${encodeURIComponent(cleanedArtist)}`,
      bucket: "theaudiodb",
      signal,
    });
    if (res.kind !== "ok") {
      return { bio: null, portraitUrl: null, heroImageUrl: null, wordmarkUrl: null };
    }

    const parsed = TheAudioDbSearchResponseSchema.safeParse(res.data);
    if (!parsed.success || !parsed.data.artists) {
      return { bio: null, portraitUrl: null, heroImageUrl: null, wordmarkUrl: null };
    }

    let best: NonNullable<typeof parsed.data.artists>[number] | null = null;
    let bestScore = 0;
    for (const candidate of parsed.data.artists) {
      if (!candidate.strArtist) {
        continue;
      }
      const matchScore = scoreArtistNameMatch(cleanedArtist, candidate.strArtist);
      if (matchScore > bestScore) {
        best = candidate;
        bestScore = matchScore;
      }
    }

    if (best === null) {
      return { bio: null, portraitUrl: null, heroImageUrl: null, wordmarkUrl: null };
    }

    return {
      bio: cleanConciseBio(best.strBiographyEN),
      portraitUrl: isSafeRemoteImageUrl(best.strArtistThumb),
      heroImageUrl:
        isSafeRemoteImageUrl(best.strArtistFanart) ??
        isSafeRemoteImageUrl(best.strArtistFanart2) ??
        isSafeRemoteImageUrl(best.strArtistFanart3) ??
        isSafeRemoteImageUrl(best.strArtistWideThumb) ??
        isSafeRemoteImageUrl(best.strArtistBanner),
      wordmarkUrl:
        isSafeRemoteImageUrl(best.strArtistLogo) ?? isSafeRemoteImageUrl(best.strArtistClearart),
    };
  }

  return {
    async fetchArtistMedia(
      artistName: string,
      signal?: AbortSignal,
    ): Promise<FetchedArtistMediaPayload> {
      const cleaned = cleanArtistForLookup(artistName).trim();
      if (cleaned.length === 0) {
        return {
          bio: null,
          portraitUrl: null,
          heroImageUrl: null,
          wordmarkUrl: null,
          relatedArtistNames: [],
          source: "none",
          sourcesHit: [],
        };
      }

      const [deezer, wikipedia, theAudioDb] = await Promise.all([
        fetchFromDeezer(cleaned, signal),
        fetchFromWikipedia(cleaned, signal),
        fetchFromTheAudioDb(cleaned, signal),
      ]);

      const sourcesHit: ("deezer" | "wikipedia" | "theaudiodb")[] = [];
      if (deezer.portraitUrl !== null || deezer.relatedArtistNames.length > 0) {
        sourcesHit.push("deezer");
      }
      if (wikipedia.bio !== null || wikipedia.portraitUrl !== null) {
        sourcesHit.push("wikipedia");
      }
      if (
        theAudioDb.heroImageUrl !== null ||
        theAudioDb.wordmarkUrl !== null ||
        theAudioDb.portraitUrl !== null ||
        theAudioDb.bio !== null
      ) {
        sourcesHit.push("theaudiodb");
      }

      let source: ArtistMediaSource;
      if (sourcesHit.length === 0) {
        source = "none";
      } else if (sourcesHit.length === 1) {
        source = sourcesHit[0] ?? "none";
      } else {
        source = "mixed";
      }

      return {
        bio: wikipedia.bio ?? theAudioDb.bio ?? null,
        portraitUrl: deezer.portraitUrl ?? wikipedia.portraitUrl ?? theAudioDb.portraitUrl ?? null,
        heroImageUrl: theAudioDb.heroImageUrl ?? wikipedia.portraitUrl ?? null,
        wordmarkUrl: theAudioDb.wordmarkUrl ?? null,
        relatedArtistNames: deezer.relatedArtistNames,
        source,
        sourcesHit,
      };
    },

    downloadImage(url: string, signal?: AbortSignal): Promise<DownloadedArtistImage | null> {
      return http.downloadImage(url, signal);
    },
  };
}
