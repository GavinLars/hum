import type { HumDatabase } from "@hum/db";
import {
  type MetadataEnrichmentState,
  type MetadataEnrichmentStatus,
  MetadataEnrichmentStatusSchema,
  cleanAlbumTitleForLookup,
  normalizeMusicBrainzTags,
  parseReleaseYear,
} from "@hum/domain";
import { z } from "zod";

export const DEFAULT_MUSICBRAINZ_BASE_URL = "https://musicbrainz.org";
export const DEFAULT_MUSICBRAINZ_MIN_INTERVAL_MS = 1100;
export const DEFAULT_MUSICBRAINZ_TIMEOUT_MS = 10_000;
export const MUSICBRAINZ_USER_AGENT_PRODUCT = "hum-music-server";

const MIN_ACCEPTABLE_MATCH_SCORE = 70;
const MAX_RETRY_AFTER_MS = 10_000;
const RELEASE_GROUP_SEARCH_LIMIT = 5;

export type MetadataEnricherFetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type MetadataEnricherSleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface MetadataEnricherOptions {
  readonly db: HumDatabase;
  readonly serverVersion: string;
  readonly fetchImpl?: MetadataEnricherFetchLike | undefined;
  readonly musicBrainzBaseUrl?: string | undefined;
  /** Minimum delay between consecutive MusicBrainz HTTP requests in ms. Defaults to 1100ms. */
  readonly minRequestIntervalMs?: number | undefined;
  /** Per-request HTTP timeout in ms. Defaults to 10000ms. */
  readonly timeoutMs?: number | undefined;
  readonly sleep?: MetadataEnricherSleepFn | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly nowIso?: (() => string) | undefined;
}

export interface StartMetadataEnrichmentOptions {
  readonly overwrite?: boolean | undefined;
}

export interface MetadataEnricher {
  start(options?: StartMetadataEnrichmentOptions): MetadataEnrichmentStatus;
  getStatus(): MetadataEnrichmentStatus;
  waitForIdle(): Promise<void>;
  stop(): void;
}

const MusicBrainzTagSchema = z.object({
  name: z.string(),
  count: z.number().optional(),
});

const MusicBrainzReleaseGroupSchema = z.object({
  id: z.string().optional(),
  score: z.number().optional(),
  title: z.string().optional(),
  "primary-type": z.string().nullable().optional(),
  "secondary-types": z.array(z.string()).optional(),
  "first-release-date": z.string().nullable().optional(),
  tags: z.array(MusicBrainzTagSchema).optional(),
});

const MusicBrainzReleaseGroupSearchResponseSchema = z.object({
  "release-groups": z.array(MusicBrainzReleaseGroupSchema).optional(),
});

type MusicBrainzReleaseGroup = z.infer<typeof MusicBrainzReleaseGroupSchema>;

type AlbumLookupOutcome =
  | {
      readonly kind: "found";
      readonly year: number | null;
      readonly genres: readonly string[];
    }
  | { readonly kind: "not_found" }
  | { readonly kind: "error" };

const PENALIZED_SECONDARY_TYPES = new Set([
  "compilation",
  "live",
  "remix",
  "dj-mix",
  "mixtape/street",
]);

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

function buildReleaseGroupQuery(primaryArtist: string, album: string): string {
  const cleanedAlbum = cleanAlbumTitleForLookup(album);
  return `releasegroup:"${escapeLucenePhrase(cleanedAlbum)}" AND artist:"${escapeLucenePhrase(primaryArtist)}"`;
}

function parseRetryAfterMs(headerValue: string | null, fallbackMs: number): number {
  if (!headerValue) {
    return fallbackMs;
  }
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(MAX_RETRY_AFTER_MS, Math.max(fallbackMs, seconds * 1000));
    }
  }
  return fallbackMs;
}

function selectBestReleaseGroup(
  releaseGroups: readonly MusicBrainzReleaseGroup[],
  expectedAlbumTitle: string,
): { readonly year: number | null; readonly genres: readonly string[] } | null {
  const normalizedExpected = cleanAlbumTitleForLookup(expectedAlbumTitle).trim().toLowerCase();

  let bestRank = Number.NEGATIVE_INFINITY;
  let bestResult: { readonly year: number | null; readonly genres: readonly string[] } | null =
    null;

  for (const group of releaseGroups) {
    const mbScore = group.score ?? 100;
    if (!Number.isFinite(mbScore) || mbScore < MIN_ACCEPTABLE_MATCH_SCORE) {
      continue;
    }

    const year = parseReleaseYear(group["first-release-date"]);
    const genres = normalizeMusicBrainzTags(group.tags ?? []);
    if (year === null && genres.length === 0) {
      continue;
    }

    let rank = mbScore;
    const primaryType = group["primary-type"]?.trim().toLowerCase() ?? "";
    if (primaryType === "album") {
      rank += 8;
    } else if (primaryType === "ep") {
      rank += 3;
    } else if (primaryType === "single") {
      rank += 2;
    }

    const secondaryTypes = group["secondary-types"] ?? [];
    if (secondaryTypes.some((type) => PENALIZED_SECONDARY_TYPES.has(type.trim().toLowerCase()))) {
      rank -= 10;
    }

    if (year !== null) {
      rank += 5;
    }
    if (genres.length > 0) {
      rank += 3;
    }

    const candidateTitle = group.title?.trim().toLowerCase() ?? "";
    if (candidateTitle.length > 0 && candidateTitle === normalizedExpected) {
      rank += 4;
    }

    if (rank > bestRank) {
      bestRank = rank;
      bestResult = { year, genres };
    }
  }

  return bestResult;
}

/**
 * Polite, rate-limited (1 req / 1,100ms) MusicBrainz `release-group` lookup service
 * that resolves original first-release years and normalized canonical genres for each
 * unique `(primaryArtist, album)` pair and updates SQLite non-destructively.
 */
export function createMetadataEnricher(options: MetadataEnricherOptions): MetadataEnricher {
  const { db, serverVersion } = options;
  const fetchFn: MetadataEnricherFetchLike =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const baseUrl = (options.musicBrainzBaseUrl ?? DEFAULT_MUSICBRAINZ_BASE_URL).replace(/\/+$/, "");
  const minRequestIntervalMs = Math.max(
    0,
    Math.trunc(options.minRequestIntervalMs ?? DEFAULT_MUSICBRAINZ_MIN_INTERVAL_MS),
  );
  const timeoutMs = Math.max(100, Math.trunc(options.timeoutMs ?? DEFAULT_MUSICBRAINZ_TIMEOUT_MS));
  const sleepFn: MetadataEnricherSleepFn = options.sleep ?? defaultSleep;
  const nowMs = options.nowMs ?? (() => Date.now());
  const nowIso = options.nowIso ?? (() => new Date().toISOString());
  const userAgent = `${MUSICBRAINZ_USER_AGENT_PRODUCT}/${serverVersion}`;

  let state: MetadataEnrichmentState = "idle";
  let totalAlbums = 0;
  let processedAlbums = 0;
  let updatedTracks = 0;
  let skippedAlbums = 0;
  let failedAlbums = 0;
  let overwrite = false;
  let startedAt: string | null = null;
  let finishedAt: string | null = null;

  let lastRequestAtMs: number | null = null;
  let activeRunPromise: Promise<void> | null = null;
  let activeAbortController: AbortController | null = null;

  async function waitForRateLimitSlot(signal: AbortSignal): Promise<void> {
    if (lastRequestAtMs !== null && minRequestIntervalMs > 0) {
      const elapsed = nowMs() - lastRequestAtMs;
      const remaining = minRequestIntervalMs - elapsed;
      if (remaining > 0) {
        await sleepFn(remaining, signal);
      }
    }
    if (!signal.aborted) {
      lastRequestAtMs = nowMs();
    }
  }

  async function fetchReleaseGroupOnce(url: string, batchSignal: AbortSignal): Promise<Response> {
    const requestController = new AbortController();
    const onBatchAbort = (): void => {
      requestController.abort();
    };
    if (batchSignal.aborted) {
      requestController.abort();
    } else {
      batchSignal.addEventListener("abort", onBatchAbort, { once: true });
    }

    const timer = setTimeout(() => {
      requestController.abort();
    }, timeoutMs);

    try {
      return await fetchFn(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": userAgent,
        },
        signal: requestController.signal,
      });
    } finally {
      clearTimeout(timer);
      batchSignal.removeEventListener("abort", onBatchAbort);
    }
  }

  async function lookupAlbum(
    primaryArtist: string,
    album: string,
    batchSignal: AbortSignal,
  ): Promise<AlbumLookupOutcome> {
    const query = buildReleaseGroupQuery(primaryArtist, album);
    const params = new URLSearchParams({
      query,
      fmt: "json",
      limit: String(RELEASE_GROUP_SEARCH_LIMIT),
    });
    const url = `${baseUrl}/ws/2/release-group?${params.toString()}`;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (batchSignal.aborted) {
        return { kind: "error" };
      }

      await waitForRateLimitSlot(batchSignal);
      if (batchSignal.aborted) {
        return { kind: "error" };
      }

      let response: Response;
      try {
        response = await fetchReleaseGroupOnce(url, batchSignal);
      } catch {
        return { kind: "error" };
      }

      if ((response.status === 429 || response.status === 503) && attempt === 0) {
        const retryDelayMs = parseRetryAfterMs(
          response.headers.get("retry-after"),
          Math.max(minRequestIntervalMs, 1100),
        );
        await response.body?.cancel().catch(() => undefined);
        await sleepFn(retryDelayMs, batchSignal);
        continue;
      }

      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        return { kind: "not_found" };
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return { kind: "error" };
      }

      let rawJson: unknown;
      try {
        rawJson = await response.json();
      } catch {
        return { kind: "error" };
      }

      const parsed = MusicBrainzReleaseGroupSearchResponseSchema.safeParse(rawJson);
      if (!parsed.success) {
        return { kind: "error" };
      }

      const selected = selectBestReleaseGroup(parsed.data["release-groups"] ?? [], album);
      if (selected === null) {
        return { kind: "not_found" };
      }

      return {
        kind: "found",
        year: selected.year,
        genres: selected.genres,
      };
    }

    return { kind: "error" };
  }

  function getStatus(): MetadataEnrichmentStatus {
    return MetadataEnrichmentStatusSchema.parse({
      state,
      totalAlbums,
      processedAlbums,
      updatedTracks,
      skippedAlbums,
      failedAlbums,
      overwrite,
      startedAt,
      finishedAt,
    });
  }

  function start(startOptions?: StartMetadataEnrichmentOptions): MetadataEnrichmentStatus {
    if (state === "running") {
      return getStatus();
    }

    const targets = db.metadataEnrichment.listAlbumTargets();
    const shouldOverwrite = startOptions?.overwrite === true;
    const now = nowIso();

    totalAlbums = targets.length;
    processedAlbums = 0;
    updatedTracks = 0;
    skippedAlbums = 0;
    failedAlbums = 0;
    overwrite = shouldOverwrite;
    startedAt = now;

    if (targets.length === 0) {
      state = "completed";
      finishedAt = now;
      return getStatus();
    }

    state = "running";
    finishedAt = null;

    const batchAbortController = new AbortController();
    activeAbortController = batchAbortController;

    const runPromise = (async (): Promise<void> => {
      for (const target of targets) {
        if (batchAbortController.signal.aborted) {
          break;
        }

        const outcome = await lookupAlbum(
          target.primaryArtist,
          target.album,
          batchAbortController.signal,
        );

        if (batchAbortController.signal.aborted) {
          break;
        }

        if (outcome.kind === "found") {
          try {
            const result = db.metadataEnrichment.applyAlbumEnrichment({
              primaryArtist: target.primaryArtist,
              album: target.album,
              year: outcome.year,
              genres: outcome.genres,
              overwrite: shouldOverwrite,
            });
            if (result.updatedTracks > 0) {
              updatedTracks += result.updatedTracks;
            } else {
              skippedAlbums += 1;
            }
          } catch {
            failedAlbums += 1;
          }
        } else if (outcome.kind === "not_found") {
          skippedAlbums += 1;
        } else {
          failedAlbums += 1;
        }

        processedAlbums += 1;
      }
    })()
      .then(() => {
        state = "completed";
        finishedAt = nowIso();
      })
      .finally(() => {
        if (activeRunPromise === runPromise) {
          activeRunPromise = null;
        }
        if (activeAbortController === batchAbortController) {
          activeAbortController = null;
        }
      });

    activeRunPromise = runPromise;
    return getStatus();
  }

  async function waitForIdle(): Promise<void> {
    if (activeRunPromise !== null) {
      await activeRunPromise;
    }
  }

  function stop(): void {
    activeAbortController?.abort();
  }

  return {
    start,
    getStatus,
    waitForIdle,
    stop,
  };
}
