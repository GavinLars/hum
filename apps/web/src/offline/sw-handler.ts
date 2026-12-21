import { buildRangedAudioResponse } from "./range-response";
import {
  APP_SHELL_CACHE_NAME,
  APP_SHELL_CACHE_PREFIX,
  ARTWORK_PATH_PATTERN,
  OFFLINE_ARTWORK_CACHE_NAME,
  OFFLINE_AUDIO_CACHE_NAME,
  PRECACHE_URLS,
  TRACK_STREAM_PATH_PATTERN,
  extractAppShellAssetUrlsFromHtml,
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
  readonly extraPrecacheUrls?: readonly string[] | undefined;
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
    const requestedVariant = url.searchParams.get("variant") === "clean" ? "clean" : "original";
    const canonicalUrl =
      requestedVariant === "clean"
        ? `${url.origin}${url.pathname}?variant=clean`
        : `${url.origin}${url.pathname}`;
    const cached = await cache.match(canonicalUrl);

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

  async function cacheAssetViaFetch(
    cache: SwCacheLike,
    assetPath: string,
  ): Promise<Response | null> {
    const absoluteUrl = new URL(assetPath, deps.origin).toString();
    try {
      const response = await deps.fetchImpl(new Request(absoluteUrl, { method: "GET" }));
      if (response.ok) {
        await cache.put(assetPath, response.clone());
        return response;
      }
      return null;
    } catch {
      try {
        await cache.add(assetPath);
        return (await cache.match(assetPath)) ?? null;
      } catch {
        return null;
      }
    }
  }

  async function handleAppShellRequest(request: Request): Promise<Response> {
    const cache = await deps.caches.open(APP_SHELL_CACHE_NAME);
    const url = new URL(request.url);
    const isRootHtmlPath = url.pathname === "/" || url.pathname === "/index.html";
    try {
      const networkResponse = await deps.fetchImpl(request);
      if (
        networkResponse.ok &&
        (networkResponse.type === "basic" || networkResponse.type === "default")
      ) {
        // Normalize SPA navigations onto canonical "/" & "/index.html" keys so deploys never
        // leave stale per-route HTML snapshots pointing to deleted hashed JS/CSS chunks.
        if (request.mode === "navigate" || isRootHtmlPath) {
          await cache.put("/", networkResponse.clone());
          await cache.put("/index.html", networkResponse.clone());
        } else {
          await cache.put(request, networkResponse.clone());
        }
      }
      return networkResponse;
    } catch (err: unknown) {
      if (request.mode === "navigate") {
        const indexFallback = (await cache.match("/")) ?? (await cache.match("/index.html"));
        if (indexFallback) {
          return indexFallback;
        }
      }
      const cached =
        (await cache.match(request)) ??
        (await cache.match(`${url.pathname}${url.search}`)) ??
        (await cache.match(url.pathname));
      if (cached) {
        return cached;
      }
      throw err;
    }
  }

  return {
    async handleInstall(): Promise<void> {
      const cache = await deps.caches.open(APP_SHELL_CACHE_NAME);
      const discoveredAssetUrls = new Set<string>([
        ...PRECACHE_URLS,
        ...(deps.extraPrecacheUrls ?? []),
      ]);

      const rootResponse = await cacheAssetViaFetch(cache, "/");
      if (rootResponse) {
        await cache.put("/index.html", rootResponse.clone());
        try {
          const html = await rootResponse.clone().text();
          for (const assetUrl of extractAppShellAssetUrlsFromHtml(html, deps.origin)) {
            discoveredAssetUrls.add(assetUrl);
          }
        } catch {
          // Ignore HTML parsing errors; build-time + static PRECACHE_URLS still precache.
        }
        discoveredAssetUrls.delete("/");
        discoveredAssetUrls.delete("/index.html");
      }

      await Promise.allSettled(
        Array.from(discoveredAssetUrls).map((assetUrl) => cacheAssetViaFetch(cache, assetUrl)),
      );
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
