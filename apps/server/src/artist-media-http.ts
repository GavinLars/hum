import { type ArtworkMimeType, MAX_ARTIST_IMAGE_BYTES } from "@hum/domain";
import { validateArtistImageBytes } from "@hum/library-indexer";
import { computeBackoffDelayMs, parseRetryAfterMs } from "./musicbrainz-client.js";

const MAX_CONCISE_BIO_CHARS = 1000;
const MAX_IMAGE_REDIRECTS = 3;
const ALLOWED_REMOTE_IMAGE_CONTENT_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
]);

export type ArtistMediaFetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type ArtistMediaSleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface DownloadedArtistImage {
  readonly mimeType: ArtworkMimeType;
  readonly data: Uint8Array;
}

export type HttpJsonOutcome =
  | { readonly kind: "ok"; readonly data: unknown }
  | { readonly kind: "not_found" }
  | { readonly kind: "error" };

export interface ArtistMediaHttpClientOptions {
  readonly userAgent: string;
  readonly fetchFn: ArtistMediaFetchLike;
  readonly timeoutMs: number;
  readonly imageTimeoutMs: number;
  readonly minIntervalMs: number;
  readonly maxRetries: number;
  readonly baseBackoffMs: number;
  readonly maxBackoffMs: number;
  readonly maxImageBytes: number;
  readonly sleepFn: ArtistMediaSleepFn;
  readonly nowMs: () => number;
  readonly randomFn: () => number;
}

export interface ArtistMediaHttpClient {
  fetchJsonWithRetry(params: {
    readonly url: string;
    readonly bucket: string;
    readonly signal?: AbortSignal | undefined;
    readonly isQuotaJsonError?: ((data: unknown) => boolean) | undefined;
  }): Promise<HttpJsonOutcome>;
  downloadImage(url: string, signal?: AbortSignal): Promise<DownloadedArtistImage | null>;
}

export function defaultArtistMediaSleep(ms: number, signal?: AbortSignal): Promise<void> {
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

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (
    lower.length === 0 ||
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal") ||
    lower.endsWith(".ts.net") ||
    lower === "::1" ||
    lower === "::" ||
    lower === "0.0.0.0" ||
    lower.startsWith("::ffff:") ||
    (lower.includes(":") && (/^fe[89ab][0-9a-f]:/.test(lower) || /^f[cd][0-9a-f]{2}:/.test(lower)))
  ) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (!ipv4Match) {
    return false;
  }
  const a = Number(ipv4Match[1]);
  const b = Number(ipv4Match[2]);
  if (a === 127 || a === 10 || a === 0) {
    return true;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true;
  }
  if (a === 169 && b === 254) {
    return true;
  }
  if (a === 192 && b === 168) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  return false;
}

/**
 * Validates that a remote image URL uses HTTPS and targets a public (non-loopback, non-RFC1918) host.
 */
export function isSafeRemoteImageUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.length > 2000) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") {
    return null;
  }
  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    return null;
  }
  return parsed.toString();
}

export function cleanConciseBio(rawBio: string | null | undefined): string | null {
  if (!rawBio) {
    return null;
  }
  const normalized = rawBio.replace(/\s+/g, " ").trim();
  if (normalized.length < 20) {
    return null;
  }
  if (normalized.length <= MAX_CONCISE_BIO_CHARS) {
    return normalized;
  }
  const clipped = normalized.slice(0, MAX_CONCISE_BIO_CHARS);
  const lastPeriod = clipped.lastIndexOf(". ");
  if (lastPeriod >= 240) {
    return clipped.slice(0, lastPeriod + 1).trim();
  }
  return `${clipped.trimEnd()}…`;
}

export function looksMusicRelatedSummary(
  description: string | undefined,
  extract: string,
): boolean {
  const combined = `${description ?? ""} ${extract}`.toLowerCase();
  return /\b(?:band|musician|singer|rapper|songwriter|producer|composer|dj|duo|trio|quartet|group|vocalist|guitarist|drummer|pianist|album|albums|record|music|musical|rock|pop|hip hop|jazz|metal|electronic|punk|folk|indie|country|r&b|soul|classical|discography)\b/.test(
    combined,
  );
}

async function readResponseBytesWithCap(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const rawContentLength = response.headers.get("content-length");
  if (rawContentLength !== null) {
    const parsedLength = Number.parseInt(rawContentLength.trim(), 10);
    if (Number.isFinite(parsedLength) && (parsedLength <= 0 || parsedLength > maxBytes)) {
      return null;
    }
  }

  if (response.body === null) {
    const buf = new Uint8Array(await response.arrayBuffer());
    return buf.byteLength > 0 && buf.byteLength <= maxBytes ? buf : null;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const next = await reader.read();
      if (next.done) {
        break;
      }
      const chunk = next.value;
      total += chunk.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }

  if (total === 0) {
    return null;
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export function createArtistMediaHttpClient(
  options: ArtistMediaHttpClientOptions,
): ArtistMediaHttpClient {
  const {
    userAgent,
    fetchFn,
    timeoutMs,
    imageTimeoutMs,
    minIntervalMs,
    maxRetries,
    baseBackoffMs,
    maxBackoffMs,
    sleepFn,
    nowMs,
    randomFn,
  } = options;
  const maxImageBytes = Math.max(1024, Math.trunc(options.maxImageBytes || MAX_ARTIST_IMAGE_BYTES));
  const lastRequestByBucket = new Map<string, number>();

  async function waitForRateLimit(bucket: string, signal?: AbortSignal): Promise<void> {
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

  return {
    async fetchJsonWithRetry(params): Promise<HttpJsonOutcome> {
      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        if (params.signal?.aborted) {
          return { kind: "error" };
        }

        await waitForRateLimit(params.bucket, params.signal);
        if (params.signal?.aborted) {
          return { kind: "error" };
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
            return { kind: "error" };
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
          return { kind: "error" };
        }

        const delayMs = computeBackoffDelayMs({
          retryIndex: attempt,
          baseBackoffMs,
          maxBackoffMs,
          minRequestIntervalMs: minIntervalMs,
          retryAfterMs,
          randomValue: randomFn(),
        });
        await sleepFn(delayMs, params.signal);
      }

      return { kind: "error" };
    },

    async downloadImage(url: string, signal?: AbortSignal): Promise<DownloadedArtistImage | null> {
      const initialSafeUrl = isSafeRemoteImageUrl(url);
      if (initialSafeUrl === null) {
        return null;
      }

      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        if (signal?.aborted) {
          return null;
        }
        await waitForRateLimit("image", signal);
        if (signal?.aborted) {
          return null;
        }

        const controller = new AbortController();
        const onExternalAbort = (): void => {
          controller.abort();
        };
        signal?.addEventListener("abort", onExternalAbort, { once: true });
        const timer = setTimeout(() => {
          controller.abort();
        }, imageTimeoutMs);

        let retryAfterMs: number | null = null;
        let shouldRetry = false;

        try {
          let currentUrl = initialSafeUrl;
          let response: Response | null = null;

          for (let hop = 0; hop <= MAX_IMAGE_REDIRECTS; hop += 1) {
            const candidateResponse = await fetchFn(currentUrl, {
              method: "GET",
              redirect: "manual",
              headers: {
                Accept: "image/webp,image/png,image/jpeg,*/*;q=0.1",
                "User-Agent": userAgent,
              },
              signal: controller.signal,
            });

            if (
              candidateResponse.status === 301 ||
              candidateResponse.status === 302 ||
              candidateResponse.status === 303 ||
              candidateResponse.status === 307 ||
              candidateResponse.status === 308
            ) {
              const location = candidateResponse.headers.get("location");
              if (!location || hop === MAX_IMAGE_REDIRECTS) {
                return null;
              }
              let resolvedNext: string;
              try {
                resolvedNext = new URL(location, currentUrl).toString();
              } catch {
                return null;
              }
              const safeNext = isSafeRemoteImageUrl(resolvedNext);
              if (safeNext === null) {
                return null;
              }
              currentUrl = safeNext;
              continue;
            }

            response = candidateResponse;
            break;
          }

          if (response === null) {
            return null;
          }

          if (isRetryableStatus(response.status)) {
            retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"), nowMs());
            shouldRetry = true;
          } else if (!response.ok) {
            return null;
          } else {
            const rawContentType = response.headers.get("content-type") ?? undefined;
            if (rawContentType !== undefined) {
              const baseMime = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";
              if (baseMime.length > 0 && !ALLOWED_REMOTE_IMAGE_CONTENT_TYPES.has(baseMime)) {
                return null;
              }
            }
            const bytes = await readResponseBytesWithCap(response, maxImageBytes);
            if (bytes === null) {
              return null;
            }
            return validateArtistImageBytes(rawContentType, bytes, maxImageBytes);
          }
        } catch {
          shouldRetry = !signal?.aborted;
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onExternalAbort);
        }

        if (!shouldRetry || attempt >= maxRetries) {
          return null;
        }

        const delayMs = computeBackoffDelayMs({
          retryIndex: attempt,
          baseBackoffMs,
          maxBackoffMs,
          minRequestIntervalMs: minIntervalMs,
          retryAfterMs,
          randomValue: randomFn(),
        });
        await sleepFn(delayMs, signal);
      }

      return null;
    },
  };
}
