import { describe, expect, it, vi } from "vitest";
import {
  APP_SHELL_CACHE_NAME,
  OFFLINE_ARTWORK_CACHE_NAME,
  OFFLINE_AUDIO_CACHE_NAME,
  extractAppShellAssetUrlsFromHtml,
  getCanonicalArtworkCacheKey,
  getCanonicalSquareArtworkCacheKey,
  getCanonicalTrackCacheKey,
} from "./sw-constants.js";
import {
  type SwCacheLike,
  type SwCacheStorageLike,
  createServiceWorkerHandlers,
} from "./sw-handler.js";

function createMemorySwCacheStorage(origin: string): SwCacheStorageLike {
  const stores = new Map<
    string,
    Map<string, { bytes: ArrayBuffer; headers: [string, string][] }>
  >();

  function normalizeKey(input: RequestInfo | URL): string {
    const raw =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, origin);
    return `${url.origin}${url.pathname}${url.search}`;
  }

  function stripSearch(key: string): string {
    const url = new URL(key, origin);
    return `${url.origin}${url.pathname}`;
  }

  function getStore(
    name: string,
  ): Map<string, { bytes: ArrayBuffer; headers: [string, string][] }> {
    let store = stores.get(name);
    if (!store) {
      store = new Map();
      stores.set(name, store);
    }
    return store;
  }

  return {
    async open(cacheName: string): Promise<SwCacheLike> {
      const store = getStore(cacheName);
      return {
        async add(request: RequestInfo | URL): Promise<void> {
          const key = normalizeKey(request);
          store.set(key, {
            bytes: new TextEncoder().encode(`asset:${key}`).buffer,
            headers: [["Content-Type", "text/html"]],
          });
        },
        async put(request: RequestInfo | URL, response: Response): Promise<void> {
          const key = normalizeKey(request);
          const bytes = await response.clone().arrayBuffer();
          const headers: [string, string][] = [];
          response.headers.forEach((value, headerKey) => {
            headers.push([headerKey, value]);
          });
          store.set(key, { bytes, headers });
        },
        async match(
          request: RequestInfo | URL,
          options?: CacheQueryOptions,
        ): Promise<Response | undefined> {
          const key = normalizeKey(request);
          let entry = store.get(key);
          if (!entry && options?.ignoreSearch) {
            const targetPath = stripSearch(key);
            for (const [existingKey, existingValue] of store.entries()) {
              if (stripSearch(existingKey) === targetPath) {
                entry = existingValue;
                break;
              }
            }
          }
          if (!entry) {
            return undefined;
          }
          return new Response(entry.bytes.slice(0), {
            status: 200,
            headers: new Headers(entry.headers),
          });
        },
      };
    },
    async keys(): Promise<string[]> {
      return Array.from(stores.keys());
    },
    async delete(cacheName: string): Promise<boolean> {
      return stores.delete(cacheName);
    },
  };
}

describe("Service Worker fetch & cache contract", () => {
  const origin = "http://127.0.0.1:4173";

  it("serves cached OfflineBundle tracks with 200, 206 Range, HEAD, and 416 responses using OFFLINE_AUDIO_CACHE_NAME", async () => {
    const cacheStorage = createMemorySwCacheStorage(origin);
    const networkFetch = vi.fn(async () => new Response("network", { status: 200 }));
    const handlers = createServiceWorkerHandlers({
      caches: cacheStorage,
      fetchImpl: networkFetch,
      origin,
    });

    const audioCache = await cacheStorage.open(OFFLINE_AUDIO_CACHE_NAME);
    const payload = new Uint8Array([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    await audioCache.put(
      getCanonicalTrackCacheKey("trk-42"),
      new Response(payload, {
        status: 200,
        headers: {
          "Content-Type": "audio/mp4",
          "X-Hum-Stream-Profile": "transcoded",
        },
      }),
    );

    // Full 200 response
    const full = await handlers.handleFetch(new Request(`${origin}/api/tracks/trk-42/stream`));
    if (!full) {
      throw new Error("Expected cached full Response");
    }
    expect(full.status).toBe(200);
    expect(full.headers.get("Content-Type")).toBe("audio/mp4");
    expect(full.headers.get("Accept-Ranges")).toBe("bytes");
    expect(full.headers.get("Content-Length")).toBe("10");

    // 206 partial seek even when query string differs (canonical cache match)
    const partialPromise = handlers.handleFetch(
      new Request(`${origin}/api/tracks/trk-42/stream?profile=direct`, {
        headers: { Range: "bytes=2-5" },
      }),
    );
    expect(partialPromise).not.toBeNull();
    const partial = await partialPromise;
    if (!partial) {
      throw new Error("Expected cached partial Response");
    }
    expect(partial.status).toBe(206);
    expect(partial.headers.get("Content-Type")).toBe("audio/mp4");
    expect(partial.headers.get("Accept-Ranges")).toBe("bytes");
    expect(partial.headers.get("Content-Length")).toBe("4");
    expect(partial.headers.get("Content-Range")).toBe("bytes 2-5/10");
    expect(partial.headers.get("X-Hum-Offline-Cached")).toBe("1");
    expect(new Uint8Array(await partial.arrayBuffer())).toEqual(new Uint8Array([12, 13, 14, 15]));

    // 416 unsatisfiable range
    const oob = await handlers.handleFetch(
      new Request(`${origin}/api/tracks/trk-42/stream`, {
        headers: { Range: "bytes=50-60" },
      }),
    );
    expect(oob?.status).toBe(416);
    expect(oob?.headers.get("Content-Type")).toBe("audio/mp4");
    expect(oob?.headers.get("Accept-Ranges")).toBe("bytes");
    expect(oob?.headers.get("Content-Range")).toBe("bytes */10");
    expect(oob?.headers.get("Content-Length")).toBe("0");

    // HEAD probe
    const head = await handlers.handleFetch(
      new Request(`${origin}/api/tracks/trk-42/stream`, {
        method: "HEAD",
        headers: { Range: "bytes=0-1" },
      }),
    );
    if (!head) {
      throw new Error("Expected cached HEAD Response");
    }
    expect(head.status).toBe(206);
    expect(head.headers.get("Content-Type")).toBe("audio/mp4");
    expect(head.headers.get("Accept-Ranges")).toBe("bytes");
    expect(head.headers.get("Content-Range")).toBe("bytes 0-1/10");
    expect(head.headers.get("Content-Length")).toBe("2");
    expect((await head.arrayBuffer()).byteLength).toBe(0);

    // Network was never touched for cached tracks
    expect(networkFetch).not.toHaveBeenCalled();
  });

  it("never intercepts or caches /api/* JSON/auth endpoints, non-GET/HEAD requests, or cross-origin requests", () => {
    const cacheStorage = createMemorySwCacheStorage(origin);
    const networkFetch = vi.fn(async () => new Response("ok", { status: 200 }));
    const handlers = createServiceWorkerHandlers({
      caches: cacheStorage,
      fetchImpl: networkFetch,
      origin,
    });

    expect(handlers.handleFetch(new Request(`${origin}/api/auth/status`))).toBeNull();
    expect(handlers.handleFetch(new Request(`${origin}/api/tracks`))).toBeNull();
    expect(handlers.handleFetch(new Request(`${origin}/api/tracks/trk-1/lyrics`))).toBeNull();
    expect(handlers.handleFetch(new Request(`${origin}/api/smart-playlists`))).toBeNull();
    expect(
      handlers.handleFetch(new Request(`${origin}/api/tracks/trk-1/preference`, { method: "PUT" })),
    ).toBeNull();
    expect(handlers.handleFetch(new Request("https://example.com/assets/app.js"))).toBeNull();
    expect(networkFetch).not.toHaveBeenCalled();
  });

  it("preserves OFFLINE_AUDIO_CACHE_NAME while pruning stale app-shell caches on activate", async () => {
    const cacheStorage = createMemorySwCacheStorage(origin);
    const oldShell = await cacheStorage.open("hum-app-shell-v0");
    await oldShell.put("/old.js", new Response("old"));
    const audioCache = await cacheStorage.open(OFFLINE_AUDIO_CACHE_NAME);
    await audioCache.put(getCanonicalTrackCacheKey("trk-1"), new Response(new Uint8Array([1, 2])));

    const handlers = createServiceWorkerHandlers({
      caches: cacheStorage,
      fetchImpl: async () => new Response("ok"),
      origin,
    });

    await handlers.handleInstall();
    await handlers.handleActivate();

    const remainingKeys = await cacheStorage.keys();
    expect(remainingKeys).not.toContain("hum-app-shell-v0");
    expect(remainingKeys).toContain(OFFLINE_AUDIO_CACHE_NAME);
    expect(remainingKeys).toContain(APP_SHELL_CACHE_NAME);
  });

  it("precaches index.html, eager JS/CSS bundles, and manifest on first install and serves offline reload navigation without blank screens", async () => {
    const cacheStorage = createMemorySwCacheStorage(origin);
    const indexHtml = `<!doctype html>
      <html>
        <head>
          <link rel="manifest" href="/manifest.webmanifest" />
          <link rel="stylesheet" crossorigin href="/assets/index-abc123.css" />
          <link rel="modulepreload" crossorigin href="/assets/vendor-react-def456.js" />
          <script type="module" crossorigin src="/assets/index-xyz789.js"></script>
        </head>
        <body><div id="root"></div></body>
      </html>`;

    expect(extractAppShellAssetUrlsFromHtml(indexHtml, origin)).toEqual([
      "/assets/index-xyz789.js",
      "/manifest.webmanifest",
      "/assets/index-abc123.css",
      "/assets/vendor-react-def456.js",
    ]);

    let online = true;
    const networkFetch = vi.fn(async (request: Request) => {
      if (!online) {
        throw new TypeError("Failed to fetch (offline)");
      }
      const pathname = new URL(request.url).pathname;
      if (pathname === "/" || pathname === "/index.html") {
        return new Response(indexHtml, {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }
      if (pathname.endsWith(".js")) {
        return new Response("console.log('hum boot');", {
          status: 200,
          headers: { "Content-Type": "text/javascript; charset=utf-8" },
        });
      }
      if (pathname.endsWith(".css")) {
        return new Response("body { background: #090a0f; }", {
          status: 200,
          headers: { "Content-Type": "text/css; charset=utf-8" },
        });
      }
      return new Response("{}", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const handlers = createServiceWorkerHandlers({
      caches: cacheStorage,
      fetchImpl: networkFetch,
      origin,
    });

    // First-load install while online precaches root HTML + all eager JS/CSS/manifest assets.
    await handlers.handleInstall();
    await handlers.handleActivate();

    // Immediately disconnect network (without a second online reload!).
    online = false;

    const navRequest = new Request(`${origin}/offline`, { method: "GET" });
    Object.defineProperty(navRequest, "mode", { value: "navigate" });
    const offlineNavRes = await handlers.handleFetch(navRequest);
    expect(offlineNavRes?.status).toBe(200);
    expect(await offlineNavRes?.text()).toContain("/assets/index-xyz789.js");

    const mainJsRes = await handlers.handleFetch(new Request(`${origin}/assets/index-xyz789.js`));
    expect(mainJsRes?.status).toBe(200);
    expect(await mainJsRes?.text()).toContain("hum boot");

    const vendorJsRes = await handlers.handleFetch(
      new Request(`${origin}/assets/vendor-react-def456.js`),
    );
    expect(vendorJsRes?.status).toBe(200);

    const cssRes = await handlers.handleFetch(new Request(`${origin}/assets/index-abc123.css`));
    expect(cssRes?.status).toBe(200);

    const manifestRes = await handlers.handleFetch(new Request(`${origin}/manifest.webmanifest`));
    expect(manifestRes?.status).toBe(200);
  });

  it("normalizes SPA route navigations onto the canonical root shell so offline reloads never serve stale per-route HTML after a deploy", async () => {
    const cacheStorage = createMemorySwCacheStorage(origin);
    let buildVersion = "v1";
    let online = true;

    const networkFetch = vi.fn(async () => {
      if (!online) {
        throw new TypeError("Failed to fetch (offline)");
      }
      return new Response(`<script src="/assets/index-${buildVersion}.js"></script>`, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    });

    const handlers = createServiceWorkerHandlers({
      caches: cacheStorage,
      fetchImpl: networkFetch,
      origin,
    });

    const makeNavRequest = (routePath: string): Request => {
      const req = new Request(`${origin}${routePath}`, { method: "GET" });
      Object.defineProperty(req, "mode", { value: "navigate" });
      return req;
    };

    // Visit /settings while on build v1.
    const v1Settings = await handlers.handleFetch(makeNavRequest("/settings"));
    expect(await v1Settings?.text()).toContain("index-v1.js");

    // Server deploys build v2 and user refreshes "/" online.
    buildVersion = "v2";
    const v2Root = await handlers.handleFetch(makeNavRequest("/"));
    expect(await v2Root?.text()).toContain("index-v2.js");

    // Go offline and reload /settings — must serve the fresh v2 shell, never stale v1 HTML.
    online = false;
    const offlineSettings = await handlers.handleFetch(makeNavRequest("/settings"));
    expect(offlineSettings?.status).toBe(200);
    expect(await offlineSettings?.text()).toContain("index-v2.js");
  });

  it("serves cached OfflineBundle artwork from OFFLINE_ARTWORK_CACHE_NAME for GET and HEAD and preserves it on activate", async () => {
    const cacheStorage = createMemorySwCacheStorage(origin);
    const networkFetch = vi.fn(async () => new Response("network", { status: 200 }));
    const handlers = createServiceWorkerHandlers({
      caches: cacheStorage,
      fetchImpl: networkFetch,
      origin,
    });

    const hash = "b".repeat(64);
    const artworkCache = await cacheStorage.open(OFFLINE_ARTWORK_CACHE_NAME);
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const squareBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x20, 0x01, 0x02]);
    await artworkCache.put(
      getCanonicalArtworkCacheKey(hash),
      new Response(jpegBytes, {
        status: 200,
        headers: {
          "Content-Type": "image/jpeg",
          "X-Hum-Offline-Cached": "1",
        },
      }),
    );
    await artworkCache.put(
      getCanonicalSquareArtworkCacheKey(hash),
      new Response(squareBytes, {
        status: 200,
        headers: {
          "Content-Type": "image/jpeg",
          "X-Hum-Offline-Cached": "1",
        },
      }),
    );

    const getRes = await handlers.handleFetch(new Request(`${origin}/api/artwork/${hash}`));
    if (!getRes) {
      throw new Error("Expected cached artwork GET Response");
    }
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("Content-Type")).toBe("image/jpeg");
    expect(getRes.headers.get("X-Hum-Offline-Cached")).toBe("1");
    expect(new Uint8Array(await getRes.arrayBuffer())).toEqual(jpegBytes);

    const squareRes = await handlers.handleFetch(
      new Request(`${origin}/api/artwork/${hash}?square=1`),
    );
    if (!squareRes) {
      throw new Error("Expected cached square artwork GET Response");
    }
    expect(squareRes.status).toBe(200);
    expect(squareRes.headers.get("Content-Type")).toBe("image/jpeg");
    expect(new Uint8Array(await squareRes.arrayBuffer())).toEqual(squareBytes);

    const headRes = await handlers.handleFetch(
      new Request(`${origin}/api/artwork/${hash}`, { method: "HEAD" }),
    );
    if (!headRes) {
      throw new Error("Expected cached artwork HEAD Response");
    }
    expect(headRes.status).toBe(200);
    expect((await headRes.arrayBuffer()).byteLength).toBe(0);

    const squareHeadRes = await handlers.handleFetch(
      new Request(`${origin}/api/artwork/${hash}?square=1`, { method: "HEAD" }),
    );
    if (!squareHeadRes) {
      throw new Error("Expected cached square artwork HEAD Response");
    }
    expect(squareHeadRes.status).toBe(200);
    expect((await squareHeadRes.arrayBuffer()).byteLength).toBe(0);

    // Invalid artwork hash path must not be intercepted as artwork
    expect(handlers.handleFetch(new Request(`${origin}/api/artwork/not-a-sha256`))).toBeNull();
    expect(networkFetch).not.toHaveBeenCalled();

    await handlers.handleActivate();
    expect(await cacheStorage.keys()).toContain(OFFLINE_ARTWORK_CACHE_NAME);
  });

  it("isolates ?variant=clean cached audio from original audio so FamilyMode never falls back to explicit bytes", async () => {
    const cacheStorage = createMemorySwCacheStorage(origin);
    const audioCache = await cacheStorage.open(OFFLINE_AUDIO_CACHE_NAME);
    const explicitBytes = new TextEncoder().encode("EXPLICIT-BYTES");
    const cleanBytes = new TextEncoder().encode("CLEAN-VARIANT-BYTES");

    await audioCache.put(
      getCanonicalTrackCacheKey("trk-explicit", "original"),
      new Response(explicitBytes, {
        status: 200,
        headers: {
          "Content-Type": "audio/mpeg",
          "Content-Length": String(explicitBytes.byteLength),
        },
      }),
    );

    const networkFetch = vi.fn(
      async () =>
        new Response(cleanBytes, {
          status: 200,
          headers: { "Content-Type": "audio/mpeg" },
        }),
    );

    const handlers = createServiceWorkerHandlers({
      caches: cacheStorage,
      fetchImpl: networkFetch,
      origin,
    });

    // Requesting ?variant=clean when only original is cached MUST NOT return explicit cached bytes
    const missCleanRes = await handlers.handleFetch(
      new Request(`${origin}/api/tracks/trk-explicit/stream?variant=clean`),
    );
    expect(networkFetch).toHaveBeenCalledTimes(1);
    expect(await missCleanRes?.text()).toBe("CLEAN-VARIANT-BYTES");

    // Once ?variant=clean is cached, SW serves clean bytes offline while original still serves original
    await audioCache.put(
      getCanonicalTrackCacheKey("trk-explicit", "clean"),
      new Response(cleanBytes, {
        status: 200,
        headers: {
          "Content-Type": "audio/mpeg",
          "Content-Length": String(cleanBytes.byteLength),
        },
      }),
    );

    networkFetch.mockClear();
    const hitCleanRes = await handlers.handleFetch(
      new Request(`${origin}/api/tracks/trk-explicit/stream?variant=clean`),
    );
    expect(networkFetch).not.toHaveBeenCalled();
    expect(await hitCleanRes?.text()).toBe("CLEAN-VARIANT-BYTES");

    const hitOriginalRes = await handlers.handleFetch(
      new Request(`${origin}/api/tracks/trk-explicit/stream?profile=transcoded&format=aac`),
    );
    expect(networkFetch).not.toHaveBeenCalled();
    expect(await hitOriginalRes?.text()).toBe("EXPLICIT-BYTES");
  });
});
