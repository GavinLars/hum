import type { AlbumEnrichmentTarget, AlbumTrackPosition, HumDatabase } from "@hum/db";
import {
  type MetadataEnrichmentState,
  type MetadataEnrichmentStatus,
  MetadataEnrichmentStatusSchema,
  cleanAlbumTitleForLookup,
  cleanArtistForLookup,
  cleanTrackTitleForLookup,
} from "@hum/domain";
import {
  MusicBrainzReleaseBrowseResponseSchema,
  MusicBrainzReleaseDetailResponseSchema,
  MusicBrainzReleaseGroupSearchResponseSchema,
  MusicBrainzReleaseSearchResponseSchema,
  RELEASE_GROUP_SEARCH_LIMIT,
  buildReleaseGroupQuery,
  buildReleaseQuery,
  computeBackoffDelayMs,
  extractTrackPositionsFromRelease,
  parseRetryAfterMs,
  selectBestRelease,
  selectBestReleaseGroup,
  selectBestReleaseTrackPositions,
} from "./musicbrainz-client.js";

export const DEFAULT_MUSICBRAINZ_BASE_URL = "https://musicbrainz.org";
export const DEFAULT_MUSICBRAINZ_MIN_INTERVAL_MS = 1100;
export const DEFAULT_MUSICBRAINZ_TIMEOUT_MS = 10_000;
export const DEFAULT_MUSICBRAINZ_MAX_RETRIES = 3;
export const DEFAULT_MUSICBRAINZ_BASE_BACKOFF_MS = 1500;
export const DEFAULT_MUSICBRAINZ_MAX_BACKOFF_MS = 30_000;
export const MUSICBRAINZ_USER_AGENT_PRODUCT = "hum-music-server";

const MAX_CONFIGURED_RETRIES = 10;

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
  /** Maximum retries on 429/503/transient network errors. Defaults to 3. */
  readonly maxRetries?: number | undefined;
  /** Base exponential backoff delay in ms. Defaults to 1500ms. */
  readonly baseBackoffMs?: number | undefined;
  /** Upper bound for exponential backoff and Retry-After delays in ms. Defaults to 30000ms. */
  readonly maxBackoffMs?: number | undefined;
  readonly sleep?: MetadataEnricherSleepFn | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly nowIso?: (() => string) | undefined;
  readonly random?: (() => number) | undefined;
}

export interface StartMetadataEnrichmentOptions {
  readonly overwrite?: boolean | undefined;
  readonly retryMissed?: boolean | undefined;
}

export interface MetadataEnricher {
  start(options?: StartMetadataEnrichmentOptions): MetadataEnrichmentStatus;
  getStatus(): MetadataEnrichmentStatus;
  waitForIdle(): Promise<void>;
  stop(): void;
}

type AlbumLookupOutcome =
  | {
      readonly kind: "found";
      readonly year: number | null;
      readonly genres: readonly string[];
      readonly releaseGroupId?: string | null | undefined;
      readonly releaseId?: string | null | undefined;
      readonly trackPositions?: readonly AlbumTrackPosition[] | undefined;
    }
  | { readonly kind: "not_found" }
  | { readonly kind: "error" };

type JsonFetchOutcome =
  | { readonly kind: "ok"; readonly data: unknown }
  | { readonly kind: "not_found" }
  | { readonly kind: "error" };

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

/**
 * Polite, rate-limited (1 req / 1,100ms) MusicBrainz `release-group` + `release` fallback lookup
 * service with jittered exponential backoff and retry-missed filtering that resolves original
 * release years and normalized canonical genres and updates SQLite non-destructively.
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
  const maxRetries = Math.min(
    MAX_CONFIGURED_RETRIES,
    Math.max(0, Math.trunc(options.maxRetries ?? DEFAULT_MUSICBRAINZ_MAX_RETRIES)),
  );
  const baseBackoffMs = Math.max(
    0,
    Math.trunc(options.baseBackoffMs ?? DEFAULT_MUSICBRAINZ_BASE_BACKOFF_MS),
  );
  const maxBackoffMs = Math.max(
    baseBackoffMs,
    Math.trunc(options.maxBackoffMs ?? DEFAULT_MUSICBRAINZ_MAX_BACKOFF_MS),
  );
  const sleepFn: MetadataEnricherSleepFn = options.sleep ?? defaultSleep;
  const nowMs = options.nowMs ?? (() => Date.now());
  const nowIso = options.nowIso ?? (() => new Date().toISOString());
  const randomFn = options.random ?? (() => Math.random());
  const userAgent = `${MUSICBRAINZ_USER_AGENT_PRODUCT}/${serverVersion}`;

  let state: MetadataEnrichmentState = "idle";
  let totalAlbums = 0;
  let processedAlbums = 0;
  let updatedTracks = 0;
  let skippedAlbums = 0;
  let failedAlbums = 0;
  let attempted = 0;
  let enriched = 0;
  let stillMissed = 0;
  let overwrite = false;
  let retryMissed = false;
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

  async function fetchOnce(url: string, batchSignal: AbortSignal): Promise<Response> {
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

  async function fetchJsonWithBackoff(
    url: string,
    batchSignal: AbortSignal,
  ): Promise<JsonFetchOutcome> {
    const totalAttempts = maxRetries + 1;

    for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
      if (batchSignal.aborted) {
        return { kind: "error" };
      }

      await waitForRateLimitSlot(batchSignal);
      if (batchSignal.aborted) {
        return { kind: "error" };
      }

      let response: Response;
      try {
        response = await fetchOnce(url, batchSignal);
      } catch {
        if (batchSignal.aborted || attempt >= maxRetries) {
          return { kind: "error" };
        }
        const retryDelayMs = computeBackoffDelayMs({
          retryIndex: attempt,
          baseBackoffMs,
          maxBackoffMs,
          minRequestIntervalMs,
          retryAfterMs: null,
          randomValue: randomFn(),
        });
        await sleepFn(retryDelayMs, batchSignal);
        continue;
      }

      if (response.status === 429 || response.status === 503) {
        const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"), nowMs());
        await response.body?.cancel().catch(() => undefined);
        if (attempt >= maxRetries) {
          return { kind: "error" };
        }
        const retryDelayMs = computeBackoffDelayMs({
          retryIndex: attempt,
          baseBackoffMs,
          maxBackoffMs,
          minRequestIntervalMs,
          retryAfterMs,
          randomValue: randomFn(),
        });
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

      return { kind: "ok", data: rawJson };
    }

    return { kind: "error" };
  }

  async function lookupReleaseGroup(
    cleanedArtist: string,
    cleanedAlbum: string,
    batchSignal: AbortSignal,
  ): Promise<AlbumLookupOutcome> {
    const params = new URLSearchParams({
      query: buildReleaseGroupQuery(cleanedArtist, cleanedAlbum),
      fmt: "json",
      limit: String(RELEASE_GROUP_SEARCH_LIMIT),
    });
    const url = `${baseUrl}/ws/2/release-group?${params.toString()}`;
    const fetched = await fetchJsonWithBackoff(url, batchSignal);
    if (fetched.kind !== "ok") {
      return fetched;
    }

    const parsed = MusicBrainzReleaseGroupSearchResponseSchema.safeParse(fetched.data);
    if (!parsed.success) {
      return { kind: "error" };
    }

    const selected = selectBestReleaseGroup(parsed.data["release-groups"] ?? [], cleanedAlbum);
    if (selected === null) {
      return { kind: "not_found" };
    }

    return {
      kind: "found",
      year: selected.year,
      genres: selected.genres,
      releaseGroupId: selected.releaseGroupId,
    };
  }

  async function lookupReleaseFallback(
    cleanedArtist: string,
    cleanedTitle: string,
    batchSignal: AbortSignal,
  ): Promise<AlbumLookupOutcome> {
    const params = new URLSearchParams({
      query: buildReleaseQuery(cleanedArtist, cleanedTitle),
      fmt: "json",
      limit: String(RELEASE_GROUP_SEARCH_LIMIT),
    });
    const url = `${baseUrl}/ws/2/release?${params.toString()}`;
    const fetched = await fetchJsonWithBackoff(url, batchSignal);
    if (fetched.kind !== "ok") {
      return fetched;
    }

    const parsed = MusicBrainzReleaseSearchResponseSchema.safeParse(fetched.data);
    if (!parsed.success) {
      return { kind: "error" };
    }

    const selected = selectBestRelease(parsed.data.releases ?? [], cleanedTitle);
    if (selected === null) {
      return { kind: "not_found" };
    }

    return {
      kind: "found",
      year: selected.year,
      genres: selected.genres,
      releaseId: selected.releaseId,
      releaseGroupId: selected.releaseGroupId,
    };
  }

  async function lookupReleaseTrackPositions(
    releaseId: string | null,
    releaseGroupId: string | null,
    batchSignal: AbortSignal,
  ): Promise<readonly AlbumTrackPosition[]> {
    if (releaseId !== null) {
      const url = `${baseUrl}/ws/2/release/${encodeURIComponent(releaseId)}?inc=recordings&fmt=json`;
      const fetched = await fetchJsonWithBackoff(url, batchSignal);
      if (fetched.kind === "ok") {
        const parsed = MusicBrainzReleaseDetailResponseSchema.safeParse(fetched.data);
        if (parsed.success) {
          const positions = extractTrackPositionsFromRelease(parsed.data);
          if (positions.length > 0) {
            return positions;
          }
        }
      }
    }

    if (releaseGroupId !== null && !batchSignal.aborted) {
      const params = new URLSearchParams({
        "release-group": releaseGroupId,
        inc: "recordings",
        fmt: "json",
        limit: String(RELEASE_GROUP_SEARCH_LIMIT),
      });
      const url = `${baseUrl}/ws/2/release?${params.toString()}`;
      const fetched = await fetchJsonWithBackoff(url, batchSignal);
      if (fetched.kind === "ok") {
        const parsed = MusicBrainzReleaseBrowseResponseSchema.safeParse(fetched.data);
        if (parsed.success) {
          return selectBestReleaseTrackPositions(parsed.data.releases ?? []);
        }
      }
    }

    return [];
  }

  async function lookupAlbum(
    target: AlbumEnrichmentTarget,
    batchSignal: AbortSignal,
  ): Promise<AlbumLookupOutcome> {
    const cleanedArtist = cleanArtistForLookup(target.primaryArtist);
    const cleanedAlbum = cleanAlbumTitleForLookup(target.album);
    if (cleanedArtist.length === 0 || cleanedAlbum.length === 0) {
      return { kind: "not_found" };
    }

    let outcome = await lookupReleaseGroup(cleanedArtist, cleanedAlbum, batchSignal);
    if (outcome.kind === "not_found" && !batchSignal.aborted) {
      outcome = await lookupReleaseFallback(cleanedArtist, cleanedAlbum, batchSignal);
    }

    if (
      outcome.kind === "not_found" &&
      !batchSignal.aborted &&
      target.trackCount === 1 &&
      target.sampleTrackTitle !== null
    ) {
      const cleanedTrackTitle = cleanTrackTitleForLookup(target.sampleTrackTitle);
      if (
        cleanedTrackTitle.length > 0 &&
        cleanedTrackTitle.toLowerCase() !== cleanedAlbum.toLowerCase()
      ) {
        outcome = await lookupReleaseFallback(cleanedArtist, cleanedTrackTitle, batchSignal);
      }
    }

    if (
      outcome.kind === "found" &&
      target.missingTrackNumberCount > 0 &&
      !batchSignal.aborted &&
      ((outcome.releaseId ?? null) !== null || (outcome.releaseGroupId ?? null) !== null)
    ) {
      const trackPositions = await lookupReleaseTrackPositions(
        outcome.releaseId ?? null,
        outcome.releaseGroupId ?? null,
        batchSignal,
      );
      if (trackPositions.length > 0) {
        return {
          ...outcome,
          trackPositions,
        };
      }
    }

    return outcome;
  }

  function getStatus(): MetadataEnrichmentStatus {
    return MetadataEnrichmentStatusSchema.parse({
      state,
      totalAlbums,
      processedAlbums,
      updatedTracks,
      skippedAlbums,
      failedAlbums,
      attempted,
      enriched,
      stillMissed,
      overwrite,
      retryMissed,
      startedAt,
      finishedAt,
    });
  }

  function start(startOptions?: StartMetadataEnrichmentOptions): MetadataEnrichmentStatus {
    if (state === "running") {
      return getStatus();
    }

    const shouldOverwrite = startOptions?.overwrite === true;
    const shouldRetryMissed = startOptions?.retryMissed === true;
    const targets = db.metadataEnrichment.listAlbumTargets({
      onlyUnenriched: shouldRetryMissed,
    });
    const now = nowIso();

    totalAlbums = targets.length;
    processedAlbums = 0;
    updatedTracks = 0;
    skippedAlbums = 0;
    failedAlbums = 0;
    attempted = 0;
    enriched = 0;
    stillMissed = 0;
    overwrite = shouldOverwrite;
    retryMissed = shouldRetryMissed;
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

        const outcome = await lookupAlbum(target, batchAbortController.signal);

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
              trackPositions: outcome.trackPositions,
            });
            if (result.updatedTracks > 0) {
              updatedTracks += result.updatedTracks;
              enriched += 1;
            } else {
              skippedAlbums += 1;
              if (shouldRetryMissed) {
                stillMissed += 1;
              }
            }
          } catch {
            failedAlbums += 1;
            stillMissed += 1;
          }
        } else if (outcome.kind === "not_found") {
          skippedAlbums += 1;
          stillMissed += 1;
        } else {
          failedAlbums += 1;
          stillMissed += 1;
        }

        attempted += 1;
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
