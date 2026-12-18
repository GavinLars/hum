import { OFFLINE_ARTWORK_CACHE_NAME, OFFLINE_AUDIO_CACHE_NAME } from "./sw-constants";

export interface OfflineAudioCacheAdapter {
  put(cacheKey: string, response: Response): Promise<void>;
  match(cacheKey: string): Promise<Response | undefined>;
  delete(cacheKey: string): Promise<boolean>;
}

export interface StoragePersistenceInfo {
  readonly supported: boolean;
  readonly persisted: boolean;
  readonly usageBytes: number | null;
  readonly quotaBytes: number | null;
}

export interface StoragePersistenceAdapter {
  getInfo(): Promise<StoragePersistenceInfo>;
  requestPersist(): Promise<StoragePersistenceInfo>;
}

function createBrowserCacheAdapter(
  cacheName: string,
  cacheStorage?: CacheStorage,
): OfflineAudioCacheAdapter {
  const storage = cacheStorage ?? (typeof caches !== "undefined" ? caches : undefined);

  async function openCache(): Promise<Cache> {
    if (!storage) {
      throw new Error("Cache Storage API is not available in this browser context");
    }
    return storage.open(cacheName);
  }

  return {
    async put(cacheKey: string, response: Response): Promise<void> {
      const cache = await openCache();
      await cache.put(cacheKey, response);
    },

    async match(cacheKey: string): Promise<Response | undefined> {
      if (!storage) {
        return undefined;
      }
      const cache = await storage.open(cacheName);
      return cache.match(cacheKey);
    },

    async delete(cacheKey: string): Promise<boolean> {
      if (!storage) {
        return false;
      }
      const cache = await storage.open(cacheName);
      return cache.delete(cacheKey);
    },
  };
}

export function createBrowserAudioCacheAdapter(
  cacheStorage?: CacheStorage,
): OfflineAudioCacheAdapter {
  return createBrowserCacheAdapter(OFFLINE_AUDIO_CACHE_NAME, cacheStorage);
}

export function createBrowserArtworkCacheAdapter(
  cacheStorage?: CacheStorage,
): OfflineAudioCacheAdapter {
  return createBrowserCacheAdapter(OFFLINE_ARTWORK_CACHE_NAME, cacheStorage);
}

export function createMemoryAudioCacheAdapter(): OfflineAudioCacheAdapter {
  const entries = new Map<
    string,
    { readonly bytes: ArrayBuffer; readonly headers: [string, string][] }
  >();

  return {
    async put(cacheKey: string, response: Response): Promise<void> {
      const bytes = await response.clone().arrayBuffer();
      const headers: [string, string][] = [];
      response.headers.forEach((value, key) => {
        headers.push([key, value]);
      });
      entries.set(cacheKey, { bytes, headers });
    },

    async match(cacheKey: string): Promise<Response | undefined> {
      const entry = entries.get(cacheKey);
      if (!entry) {
        return undefined;
      }
      return new Response(entry.bytes.slice(0), {
        status: 200,
        headers: new Headers(entry.headers),
      });
    },

    async delete(cacheKey: string): Promise<boolean> {
      return entries.delete(cacheKey);
    },
  };
}

export function createBrowserStoragePersistenceAdapter(): StoragePersistenceAdapter {
  async function readInfo(requestPersistFirst: boolean): Promise<StoragePersistenceInfo> {
    const storageManager =
      typeof navigator !== "undefined" && "storage" in navigator ? navigator.storage : undefined;

    if (!storageManager) {
      return {
        supported: false,
        persisted: false,
        usageBytes: null,
        quotaBytes: null,
      };
    }

    let persisted = false;
    try {
      if (typeof storageManager.persisted === "function") {
        persisted = await storageManager.persisted();
      }
      if (!persisted && requestPersistFirst && typeof storageManager.persist === "function") {
        persisted = await storageManager.persist();
      }
    } catch {
      persisted = false;
    }

    let usageBytes: number | null = null;
    let quotaBytes: number | null = null;
    try {
      if (typeof storageManager.estimate === "function") {
        const estimate = await storageManager.estimate();
        usageBytes = typeof estimate.usage === "number" ? estimate.usage : null;
        quotaBytes = typeof estimate.quota === "number" ? estimate.quota : null;
      }
    } catch {
      // Ignore quota estimation failures in restricted contexts.
    }

    return {
      supported: typeof storageManager.persist === "function",
      persisted,
      usageBytes,
      quotaBytes,
    };
  }

  return {
    getInfo: () => readInfo(false),
    requestPersist: () => readInfo(true),
  };
}
