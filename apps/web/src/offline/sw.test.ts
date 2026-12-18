import { describe, expect, it, vi } from "vitest";
import { OFFLINE_AUDIO_CACHE_NAME, getCanonicalTrackCacheKey } from "./sw-constants.js";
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
    expect(oob?.headers.get("Content-Range")).toBe("bytes */10");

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
    expect(remainingKeys).toContain("hum-app-shell-v1");
  });
});
