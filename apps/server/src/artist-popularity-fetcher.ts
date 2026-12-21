import {
  type ArtistTopTrackSource,
  type ExternalRankedTrack,
  cleanArtistForLookup,
  normalizeTrackTitleForMatch,
  scoreArtistNameMatch,
} from "@hum/domain";
import { z } from "zod";
import { computeBackoffDelayMs, parseRetryAfterMs } from "./musicbrainz-client.js";

export const DEFAULT_DEEZER_BASE_URL = "https://api.deezer.com";
export const DEFAULT_LISTENBRAINZ_BASE_URL = "https://api.listenbrainz.org";
export const DEFAULT_MB_ARTIST_BASE_URL = "https://musicbrainz.org";
export const DEFAULT_POPULARITY_TIMEOUT_MS = 6000;
export const DEFAULT_DEEZER_MIN_INTERVAL_MS = 250;
export const DEFAULT_LISTENBRAINZ_MIN_INTERVAL_MS = 1100;
export const DEFAULT_POPULARITY_MAX_RETRIES = 2;
export const DEFAULT_POPULARITY_BASE_BACKOFF_MS = 500;
export const DEFAULT_POPULARITY_MAX_BACKOFF_MS = 8000;
export const DEFAULT_POPULARITY_FETCH_LIMIT = 50;

export type PopularityFetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type PopularitySleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

export type PopularityFetchResult =
  | {
      readonly kind: "found";
      readonly source: ArtistTopTrackSource;
      readonly entries: readonly ExternalRankedTrack[];
    }
  | { readonly kind: "not_found" }
  | { readonly kind: "transient_error" };

export interface ArtistPopularityFetcherOptions {
  readonly serverVersion: string;
  readonly fetchImpl?: PopularityFetchLike | undefined;
  readonly deezerBaseUrl?: string | undefined;
  readonly listenBrainzBaseUrl?: string | undefined;
  readonly musicBrainzBaseUrl?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly deezerMinIntervalMs?: number | undefined;
  readonly listenBrainzMinIntervalMs?: number | undefined;
  readonly maxRetries?: number | undefined;
  readonly baseBackoffMs?: number | undefined;
  readonly maxBackoffMs?: number | undefined;
  readonly sleep?: PopularitySleepFn | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly random?: (() => number) | undefined;
}

export interface ArtistPopularityFetcher {
  fetchArtistTopTracks(artistName: string, signal?: AbortSignal): Promise<PopularityFetchResult>;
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
      }),
    )
    .optional(),
  error: DeezerErrorSchema.optional(),
});

const DeezerArtistTopResponseSchema = z.object({
  data: z
    .array(
      z.object({
        id: z.number().optional(),
        title: z.string(),
        title_short: z.string().optional(),
        rank: z.number().optional(),
      }),
    )
    .optional(),
  error: DeezerErrorSchema.optional(),
});

const MusicBrainzArtistSearchResponseSchema = z.object({
  artists: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string(),
        score: z.number().optional(),
      }),
    )
    .optional(),
});

const ListenBrainzTopRecordingsResponseSchema = z.array(
  z.object({
    recording_mbid: z.string().optional(),
    recording_name: z.string().optional(),
    total_listen_count: z.number().optional(),
  }),
);

type HttpJsonResult =
  | { readonly kind: "ok"; readonly data: unknown }
  | { readonly kind: "not_found" }
  | { readonly kind: "transient_error" };

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function escapeLucenePhrase(value: string): string {
  return value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .trim();
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

function deduplicateRankedTitles(rawTitles: readonly string[]): readonly ExternalRankedTrack[] {
  const seenNormalized = new Set<string>();
  const entries: ExternalRankedTrack[] = [];
  for (const rawTitle of rawTitles) {
    const trimmed = rawTitle.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const normalized = normalizeTrackTitleForMatch(trimmed);
    if (normalized.length === 0 || seenNormalized.has(normalized)) {
      continue;
    }
    seenNormalized.add(normalized);
    entries.push({
      rank: entries.length + 1,
      title: trimmed.slice(0, 500),
    });
    if (entries.length >= DEFAULT_POPULARITY_FETCH_LIMIT) {
      break;
    }
  }
  return entries;
}

export function createArtistPopularityFetcher(
  options: ArtistPopularityFetcherOptions,
): ArtistPopularityFetcher {
  const fetchFn: PopularityFetchLike =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const deezerBaseUrl = (options.deezerBaseUrl ?? DEFAULT_DEEZER_BASE_URL).replace(/\/+$/, "");
  const listenBrainzBaseUrl = (
    options.listenBrainzBaseUrl ?? DEFAULT_LISTENBRAINZ_BASE_URL
  ).replace(/\/+$/, "");
  const musicBrainzBaseUrl = (options.musicBrainzBaseUrl ?? DEFAULT_MB_ARTIST_BASE_URL).replace(
    /\/+$/,
    "",
  );
  const timeoutMs = Math.max(50, Math.trunc(options.timeoutMs ?? DEFAULT_POPULARITY_TIMEOUT_MS));
  const deezerMinIntervalMs = Math.max(
    0,
    Math.trunc(options.deezerMinIntervalMs ?? DEFAULT_DEEZER_MIN_INTERVAL_MS),
  );
  const listenBrainzMinIntervalMs = Math.max(
    0,
    Math.trunc(options.listenBrainzMinIntervalMs ?? DEFAULT_LISTENBRAINZ_MIN_INTERVAL_MS),
  );
  const maxRetries = Math.min(
    5,
    Math.max(0, Math.trunc(options.maxRetries ?? DEFAULT_POPULARITY_MAX_RETRIES)),
  );
  const baseBackoffMs = Math.max(
    0,
    Math.trunc(options.baseBackoffMs ?? DEFAULT_POPULARITY_BASE_BACKOFF_MS),
  );
  const maxBackoffMs = Math.max(
    baseBackoffMs,
    Math.trunc(options.maxBackoffMs ?? DEFAULT_POPULARITY_MAX_BACKOFF_MS),
  );
  const sleepFn: PopularitySleepFn = options.sleep ?? defaultSleep;
  const nowMs = options.nowMs ?? (() => Date.now());
  const randomFn = options.random ?? (() => Math.random());
  const userAgent = `hum-music-server/${options.serverVersion} (https://github.com/hum-music/hum)`;

  const lastRequestByBucket = new Map<string, number>();

  async function waitForRateLimit(
    bucket: string,
    minIntervalMs: number,
    signal?: AbortSignal,
  ): Promise<void> {
    if (minIntervalMs <= 0) {
      return;
    }
    const lastMs = lastRequestByBucket.get(bucket);
    if (lastMs !== undefined) {
      const remaining = minIntervalMs - (nowMs() - lastMs);
      if (remaining > 0) {
        await sleepFn(remaining, signal);
      }
    }
    lastRequestByBucket.set(bucket, nowMs());
  }

  async function fetchJsonWithRetry(params: {
    readonly url: string;
    readonly bucket: string;
    readonly minIntervalMs: number;
    readonly signal?: AbortSignal | undefined;
    readonly isQuotaJsonError?: ((data: unknown) => boolean) | undefined;
  }): Promise<HttpJsonResult> {
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (params.signal?.aborted) {
        return { kind: "transient_error" };
      }

      await waitForRateLimit(params.bucket, params.minIntervalMs, params.signal);
      if (params.signal?.aborted) {
        return { kind: "transient_error" };
      }

      const controller = new AbortController();
      const onExternalAbort = (): void => {
        controller.abort();
      };
      params.signal?.addEventListener("abort", onExternalAbort, { once: true });
      const timer = setTimeout(() => {
        controller.abort();
      }, timeoutMs);

      let retryAfterMs: number | null = null;
      let shouldRetry = false;

      try {
        const response = await fetchFn(params.url, {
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

        if (isRetryableStatus(response.status)) {
          retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"), nowMs());
          shouldRetry = true;
        } else if (!response.ok) {
          return { kind: "transient_error" };
        } else {
          const data: unknown = await response.json();
          if (params.isQuotaJsonError?.(data)) {
            shouldRetry = true;
          } else {
            return { kind: "ok", data };
          }
        }
      } catch {
        shouldRetry = !params.signal?.aborted;
      } finally {
        clearTimeout(timer);
        params.signal?.removeEventListener("abort", onExternalAbort);
      }

      if (!shouldRetry || attempt >= maxRetries) {
        return { kind: "transient_error" };
      }

      const delayMs = computeBackoffDelayMs({
        retryIndex: attempt,
        baseBackoffMs,
        maxBackoffMs,
        minRequestIntervalMs: params.minIntervalMs,
        retryAfterMs,
        randomValue: randomFn(),
      });
      await sleepFn(delayMs, params.signal);
    }

    return { kind: "transient_error" };
  }

  function isDeezerQuotaError(data: unknown): boolean {
    if (typeof data !== "object" || data === null || !("error" in data)) {
      return false;
    }
    const parsed = DeezerErrorSchema.safeParse((data as { error?: unknown }).error);
    return parsed.success && parsed.data.code === 4;
  }

  async function fetchFromDeezer(
    cleanedArtist: string,
    signal?: AbortSignal,
  ): Promise<PopularityFetchResult> {
    const searchUrl = `${deezerBaseUrl}/search/artist?q=${encodeURIComponent(cleanedArtist)}&limit=10`;
    const searchRes = await fetchJsonWithRetry({
      url: searchUrl,
      bucket: "deezer",
      minIntervalMs: deezerMinIntervalMs,
      signal,
      isQuotaJsonError: isDeezerQuotaError,
    });

    if (searchRes.kind !== "ok") {
      return searchRes;
    }

    const parsedSearch = DeezerArtistSearchResponseSchema.safeParse(searchRes.data);
    if (!parsedSearch.success) {
      return { kind: "transient_error" };
    }
    if (parsedSearch.data.error) {
      return { kind: "transient_error" };
    }

    const candidates = parsedSearch.data.data ?? [];
    let bestArtistId: number | null = null;
    let bestScore = 0;
    let bestFans = -1;

    for (const candidate of candidates) {
      const matchScore = scoreArtistNameMatch(cleanedArtist, candidate.name);
      if (matchScore <= 0) {
        continue;
      }
      const fans = candidate.nb_fan ?? 0;
      if (matchScore > bestScore || (matchScore === bestScore && fans > bestFans)) {
        bestArtistId = candidate.id;
        bestScore = matchScore;
        bestFans = fans;
      }
    }

    if (bestArtistId === null) {
      return { kind: "not_found" };
    }

    const topUrl = `${deezerBaseUrl}/artist/${bestArtistId}/top?limit=${DEFAULT_POPULARITY_FETCH_LIMIT}`;
    const topRes = await fetchJsonWithRetry({
      url: topUrl,
      bucket: "deezer",
      minIntervalMs: deezerMinIntervalMs,
      signal,
      isQuotaJsonError: isDeezerQuotaError,
    });

    if (topRes.kind !== "ok") {
      return topRes;
    }

    const parsedTop = DeezerArtistTopResponseSchema.safeParse(topRes.data);
    if (!parsedTop.success || parsedTop.data.error) {
      return { kind: "transient_error" };
    }

    const titles = (parsedTop.data.data ?? []).map((item) => item.title);
    const entries = deduplicateRankedTitles(titles);
    if (entries.length === 0) {
      return { kind: "not_found" };
    }

    return {
      kind: "found",
      source: "deezer",
      entries,
    };
  }

  async function fetchFromListenBrainz(
    cleanedArtist: string,
    signal?: AbortSignal,
  ): Promise<PopularityFetchResult> {
    const mbQuery = `artist:"${escapeLucenePhrase(cleanedArtist)}"`;
    const mbUrl = `${musicBrainzBaseUrl}/ws/2/artist?query=${encodeURIComponent(mbQuery)}&fmt=json&limit=5`;
    const mbRes = await fetchJsonWithRetry({
      url: mbUrl,
      bucket: "musicbrainz",
      minIntervalMs: listenBrainzMinIntervalMs,
      signal,
    });

    if (mbRes.kind !== "ok") {
      return mbRes;
    }

    const parsedMb = MusicBrainzArtistSearchResponseSchema.safeParse(mbRes.data);
    if (!parsedMb.success) {
      return { kind: "transient_error" };
    }

    let bestMbid: string | null = null;
    let bestScore = 0;
    for (const candidate of parsedMb.data.artists ?? []) {
      const mbScore = candidate.score ?? 100;
      if (mbScore < 75) {
        continue;
      }
      const nameScore = scoreArtistNameMatch(cleanedArtist, candidate.name);
      if (nameScore <= 0) {
        continue;
      }
      const combined = nameScore * 10 + mbScore;
      if (combined > bestScore) {
        bestScore = combined;
        bestMbid = candidate.id;
      }
    }

    if (bestMbid === null) {
      return { kind: "not_found" };
    }

    const lbUrl = `${listenBrainzBaseUrl}/1/popularity/top-recordings-for-artist/${encodeURIComponent(bestMbid)}`;
    const lbRes = await fetchJsonWithRetry({
      url: lbUrl,
      bucket: "listenbrainz",
      minIntervalMs: listenBrainzMinIntervalMs,
      signal,
    });

    if (lbRes.kind !== "ok") {
      return lbRes;
    }

    const parsedLb = ListenBrainzTopRecordingsResponseSchema.safeParse(lbRes.data);
    if (!parsedLb.success) {
      return { kind: "transient_error" };
    }

    const ordered = [...parsedLb.data].sort(
      (a, b) => (b.total_listen_count ?? 0) - (a.total_listen_count ?? 0),
    );
    const titles = ordered
      .map((item) => item.recording_name ?? "")
      .filter((title) => title.trim().length > 0);
    const entries = deduplicateRankedTitles(titles);
    if (entries.length === 0) {
      return { kind: "not_found" };
    }

    return {
      kind: "found",
      source: "listenbrainz",
      entries,
    };
  }

  return {
    async fetchArtistTopTracks(
      artistName: string,
      signal?: AbortSignal,
    ): Promise<PopularityFetchResult> {
      const cleaned = cleanArtistForLookup(artistName).trim();
      if (cleaned.length === 0) {
        return { kind: "not_found" };
      }

      const deezerResult = await fetchFromDeezer(cleaned, signal);
      if (deezerResult.kind === "found") {
        return deezerResult;
      }

      const listenBrainzResult = await fetchFromListenBrainz(cleaned, signal);
      if (listenBrainzResult.kind === "found") {
        return listenBrainzResult;
      }

      if (
        deezerResult.kind === "transient_error" ||
        listenBrainzResult.kind === "transient_error"
      ) {
        return { kind: "transient_error" };
      }

      return { kind: "not_found" };
    },
  };
}
