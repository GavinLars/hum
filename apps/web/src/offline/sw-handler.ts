import { buildRangedAudioResponse } from "./range-response";
import {
  APP_SHELL_CACHE_NAME,
  APP_SHELL_CACHE_PREFIX,
  ARTWORK_PATH_PATTERN,
  OFFLINE_ARTWORK_CACHE_NAME,
  OFFLINE_AUDIO_CACHE_NAME,
  PRECACHE_URLS,
  TRACK_STREAM_PATH_PATTERN,
} from "./sw-constants";

export interface SwCacheLike {
  add(request: RequestInfo | URL): Promise<void>;
  put(request: RequestInfo | URL, response: Response): Promise<void>;
  match(request: RequestInfo | URL, options?: CacheQueryOptions): Promise<Response | undefined>;
}

export interface SwCacheStorageLike {
  open(cacheName: string): Promise<SwCacheLike>;
  keys(): Promise<string[]>;
  delete(cacheName: string): Promise<boolean>;
}

export type SwFetchLike = (request: Request) => Promise<Response>;

export interface ServiceWorkerHandlerDeps {
  readonly caches: SwCacheStorageLike;
  readonly fetchImpl: SwFetchLike;
  readonly origin: string;
}

export interface ServiceWorkerHandlers {
  handleInstall(): Promise<void>;
  handleActivate(): Promise<void>;
  /**
   * Returns a Response promise when the Service Worker should intercept `request`,
   * or `null` when the request must pass straight through to the network (e.g. `/api/*` JSON/auth).
   */
  handleFetch(request: Request): Promise<Response> | null;
}

export function createServiceWorkerHandlers(deps: ServiceWorkerHandlerDeps): ServiceWorkerHandlers {
  async function handleTrackStreamRequest(request: Request, url: URL): Promise<Response> {
    const cache = await deps.caches.open(OFFLINE_AUDIO_CACHE_NAME);
    const canonicalUrl = `${url.origin}${url.pathname}`;
    const cached =
      (await cache.match(canonicalUrl)) ?? (await cache.match(request, { ignoreSearch: true }));

    if (cached && cached.headers.get("Content-Length") !== "0") {
      return buildRangedAudioResponse(cached, request);
    }

    return deps.fetchImpl(request);
  }

  async function handleArtworkRequest(request: Request, url: URL): Promise<Response> {
    const cache = await deps.caches.open(OFFLINE_ARTWORK_CACHE_NAME);
    const isSquare = url.searchParams.get("square") === "1";
    const canonicalUrl = isSquare
      ? `${url.origin}${url.pathname}?square=1`
      : `${url.origin}${url.pathname}`;
    const cached = await cache.match(canonicalUrl);

    if (cached) {
      if (request.method === "HEAD") {
        return new Response(null, {
          status: cached.status,
          headers: new Headers(cached.headers),
        });
      }
      return cached;
    }

    return deps.fetchImpl(request);
  }

  async function handleAppShellRequest(request: Request): Promise<Response> {
    const cache = await deps.caches.open(APP_SHELL_CACHE_NAME);
    try {
      const networkResponse = await deps.fetchImpl(request);
      if (
        networkResponse.ok &&
        (networkResponse.type === "basic" || networkResponse.type === "default")
      ) {
        await cache.put(request, networkResponse.clone());
      }
      return networkResponse;
    } catch (err: unknown) {
      const cached = await cache.match(request);
      if (cached) {
        return cached;
      }
      if (request.mode === "navigate") {
        const indexFallback = await cache.match("/");
        if (indexFallback) {
          return indexFallback;
        }
      }
      throw err;
    }
  }

  return {
    async handleInstall(): Promise<void> {
      const cache = await deps.caches.open(APP_SHELL_CACHE_NAME);
      await Promise.allSettled(PRECACHE_URLS.map((assetUrl) => cache.add(assetUrl)));
    },

    async handleActivate(): Promise<void> {
      const keys = await deps.caches.keys();
      await Promise.all(
        keys
          .filter(
            (key) =>
              key.startsWith(APP_SHELL_CACHE_PREFIX) &&
              key !== APP_SHELL_CACHE_NAME &&
              key !== OFFLINE_AUDIO_CACHE_NAME &&
              key !== OFFLINE_ARTWORK_CACHE_NAME,
          )
          .map((key) => deps.caches.delete(key)),
      );
    },

    handleFetch(request: Request): Promise<Response> | null {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return null;
      }

      const url = new URL(request.url);
      if (url.origin !== deps.origin) {
        return null;
      }

      if (TRACK_STREAM_PATH_PATTERN.test(url.pathname)) {
        return handleTrackStreamRequest(request, url);
      }

      if (ARTWORK_PATH_PATTERN.test(url.pathname)) {
        return handleArtworkRequest(request, url);
      }

      // Never cache dynamic API JSON or auth endpoints in the Service Worker.
      if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
        return null;
      }

      if (request.method === "GET") {
        return handleAppShellRequest(request);
      }

      return null;
    },
  };
}
