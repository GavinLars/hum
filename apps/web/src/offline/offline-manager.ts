import {
  type OfflineBundle,
  type Preference,
  type SmartPlaylist,
  type StreamProfile,
  StreamProfileSchema,
  type Track,
  type TranscodeFormat,
} from "@hum/domain";
import { type FetchLike, type HumApiClient, HumApiError, defaultApiClient } from "../api/client";
import {
  type CachedTrackRecord,
  type OfflineMetadataStore,
  type PendingPreferenceMutation,
  createIndexedDbOfflineStore,
  createMemoryOfflineStore,
} from "./offline-store";
import {
  type OfflineDownloadQuality,
  selectOfflineTrackDownloadProfile,
} from "./profile-selection";
import {
  OFFLINE_AUDIO_CACHE_NAME,
  getBundleIdForSmartPlaylist,
  getCanonicalTrackCacheKey,
} from "./sw-constants";

export { OFFLINE_AUDIO_CACHE_NAME, getBundleIdForSmartPlaylist, getCanonicalTrackCacheKey };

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

export interface OfflineBundleDownloadProgress {
  readonly bundleId: string;
  readonly bundleName: string;
  readonly completedTracks: number;
  readonly totalTracks: number;
  readonly downloadedBytes: number;
  readonly currentTrackTitle: string | null;
}

export interface DownloadSmartPlaylistOptions {
  readonly quality?: OfflineDownloadQuality | undefined;
  readonly transcodeFormat?: TranscodeFormat | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: ((progress: OfflineBundleDownloadProgress) => void) | undefined;
}

export interface PreferenceSyncResult {
  readonly syncedTracks: readonly Track[];
  readonly remainingCount: number;
  readonly failedTrackIds: readonly string[];
  readonly droppedTrackIds: readonly string[];
}

export interface OfflineBundleManager {
  listBundles(): Promise<readonly OfflineBundle[]>;
  getBundleTracks(bundleId: string): Promise<readonly Track[]>;
  listCachedTracks(): Promise<readonly CachedTrackRecord[]>;
  getCachedTrackIds(): Promise<ReadonlySet<string>>;
  getCachedAudioResponse(trackId: string): Promise<Response | null>;
  getStorageInfo(): Promise<StoragePersistenceInfo>;
  requestPersistentStorage(): Promise<StoragePersistenceInfo>;
  downloadSmartPlaylist(
    playlist: SmartPlaylist,
    options?: DownloadSmartPlaylistOptions,
  ): Promise<OfflineBundle>;
  deleteBundle(bundleId: string): Promise<void>;
  queuePreference(
    trackId: string,
    preference: Preference,
  ): Promise<readonly PendingPreferenceMutation[]>;
  syncCachedTrack(updated: Track): Promise<void>;
  listPendingPreferences(): Promise<readonly PendingPreferenceMutation[]>;
  syncPendingPreferences(): Promise<PreferenceSyncResult>;
}

export function createBrowserAudioCacheAdapter(
  cacheStorage?: CacheStorage,
): OfflineAudioCacheAdapter {
  const storage = cacheStorage ?? (typeof caches !== "undefined" ? caches : undefined);

  async function openCache(): Promise<Cache> {
    if (!storage) {
      throw new Error("Cache Storage API is not available in this browser context");
    }
    return storage.open(OFFLINE_AUDIO_CACHE_NAME);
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
      const cache = await storage.open(OFFLINE_AUDIO_CACHE_NAME);
      return cache.match(cacheKey);
    },

    async delete(cacheKey: string): Promise<boolean> {
      if (!storage) {
        return false;
      }
      const cache = await storage.open(OFFLINE_AUDIO_CACHE_NAME);
      return cache.delete(cacheKey);
    },
  };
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

export interface CreateOfflineBundleManagerOptions {
  readonly apiClient?: HumApiClient | undefined;
  readonly store?: OfflineMetadataStore | undefined;
  readonly audioCache?: OfflineAudioCacheAdapter | undefined;
  readonly storagePersistence?: StoragePersistenceAdapter | undefined;
  readonly fetchImpl?: FetchLike | undefined;
  readonly now?: (() => string) | undefined;
}

function isQuotaExceededError(err: unknown): boolean {
  if (err instanceof DOMException) {
    return err.name === "QuotaExceededError" || err.name === "NS_ERROR_DOM_QUOTA_REACHED";
  }
  return err instanceof Error && err.name === "QuotaExceededError";
}

function isPermanentClientSyncError(err: unknown): boolean {
  if (!(err instanceof HumApiError)) {
    return false;
  }
  return (
    err.status >= 400 &&
    err.status < 500 &&
    err.status !== 401 &&
    err.status !== 408 &&
    err.status !== 429
  );
}

export function createOfflineBundleManager(
  options: CreateOfflineBundleManagerOptions = {},
): OfflineBundleManager {
  const apiClient = options.apiClient ?? defaultApiClient;
  const store =
    options.store ??
    (typeof indexedDB !== "undefined"
      ? createIndexedDbOfflineStore(indexedDB)
      : createMemoryOfflineStore());
  const audioCache = options.audioCache ?? createBrowserAudioCacheAdapter();
  const storagePersistence = options.storagePersistence ?? createBrowserStoragePersistenceAdapter();
  const fetchFn: FetchLike = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const now = options.now ?? (() => new Date().toISOString());

  async function recomputeBundleBytes(trackIds: readonly string[]): Promise<number> {
    let total = 0;
    for (const trackId of trackIds) {
      const record = await store.getCachedTrack(trackId);
      if (record) {
        total += record.cachedBytes;
      }
    }
    return total;
  }

  async function pruneUnreferencedTracks(candidateTrackIds: readonly string[]): Promise<void> {
    if (candidateTrackIds.length === 0) {
      return;
    }
    const remainingBundles = await store.listBundles();
    const referenced = new Set<string>();
    for (const bundle of remainingBundles) {
      for (const id of bundle.trackIds) {
        referenced.add(id);
      }
      for (const id of bundle.cachedTrackIds) {
        referenced.add(id);
      }
    }

    for (const trackId of candidateTrackIds) {
      if (!referenced.has(trackId)) {
        await audioCache.delete(getCanonicalTrackCacheKey(trackId));
        await store.deleteCachedTrack(trackId);
      }
    }
  }

  return {
    listBundles(): Promise<readonly OfflineBundle[]> {
      return store.listBundles();
    },

    async getBundleTracks(bundleId: string): Promise<readonly Track[]> {
      const bundle = await store.getBundle(bundleId);
      if (!bundle) {
        return [];
      }
      const tracks: Track[] = [];
      for (const trackId of bundle.trackIds) {
        const record = await store.getCachedTrack(trackId);
        if (record) {
          tracks.push(record.track);
        }
      }
      return tracks;
    },

    listCachedTracks(): Promise<readonly CachedTrackRecord[]> {
      return store.listCachedTracks();
    },

    async getCachedTrackIds(): Promise<ReadonlySet<string>> {
      const records = await store.listCachedTracks();
      return new Set(records.map((r) => r.id));
    },

    async getCachedAudioResponse(trackId: string): Promise<Response | null> {
      const matched = await audioCache.match(getCanonicalTrackCacheKey(trackId));
      return matched ?? null;
    },

    getStorageInfo(): Promise<StoragePersistenceInfo> {
      return storagePersistence.getInfo();
    },

    requestPersistentStorage(): Promise<StoragePersistenceInfo> {
      return storagePersistence.requestPersist();
    },

    async downloadSmartPlaylist(
      playlist: SmartPlaylist,
      downloadOptions: DownloadSmartPlaylistOptions = {},
    ): Promise<OfflineBundle> {
      const quality = downloadOptions.quality ?? "mobile-compact";
      const transcodeFormat: TranscodeFormat = downloadOptions.transcodeFormat ?? "aac";
      const bundleId = getBundleIdForSmartPlaylist(playlist.id);

      // Request persistent storage (best effort; reduces iOS PWA cache eviction risk).
      await storagePersistence.requestPersist().catch(() => undefined);

      const evaluated = await apiClient.evaluateSmartPlaylistTracks(
        playlist.id,
        downloadOptions.signal,
      );
      const tracks = evaluated.items;
      const trackIds = tracks.map((track) => track.id);
      const previousBundle = await store.getBundle(bundleId);

      let resolvedBundleProfile: StreamProfile = "direct";
      const cachedTrackIds: string[] = [];
      let downloadedBytes = 0;

      const syncingBundle: OfflineBundle = {
        id: bundleId,
        name: playlist.name,
        smartPlaylistId: playlist.id,
        trackIds,
        streamProfile: resolvedBundleProfile,
        status: "syncing",
        totalBytes: 0,
        cachedTrackIds: [],
        updatedAt: now(),
      };
      await store.putBundle(syncingBundle);

      downloadOptions.onProgress?.({
        bundleId,
        bundleName: playlist.name,
        completedTracks: 0,
        totalTracks: tracks.length,
        downloadedBytes: 0,
        currentTrackTitle: tracks[0]?.metadata.title ?? null,
      });

      let hadError = false;
      let fatalError: Error | null = null;

      for (let index = 0; index < tracks.length; index += 1) {
        if (downloadOptions.signal?.aborted) {
          hadError = true;
          break;
        }
        const track = tracks[index];
        if (!track) {
          continue;
        }

        downloadOptions.onProgress?.({
          bundleId,
          bundleName: playlist.name,
          completedTracks: cachedTrackIds.length,
          totalTracks: tracks.length,
          downloadedBytes,
          currentTrackTitle: track.metadata.title,
        });

        const selected = selectOfflineTrackDownloadProfile(track, quality, transcodeFormat);
        const streamUrl = apiClient.getTrackStreamUrl(track.id, selected.streamOptions);
        const cacheKey = getCanonicalTrackCacheKey(track.id);

        try {
          const response = await fetchFn(streamUrl, {
            method: "GET",
            credentials: "same-origin",
            ...(downloadOptions.signal ? { signal: downloadOptions.signal } : {}),
          });
          if (response.status === 401) {
            hadError = true;
            fatalError = new HumApiError(
              401,
              "UNAUTHORIZED",
              "Session expired while downloading Offline Bundle. Sign in again to resume.",
            );
            break;
          }
          if (!response.ok) {
            hadError = true;
            continue;
          }

          const audioBytes = await response.arrayBuffer();
          const contentType = response.headers.get("Content-Type") ?? "audio/mpeg";
          const headerProfile = StreamProfileSchema.safeParse(
            response.headers.get("X-Hum-Stream-Profile"),
          );
          const actualProfile: StreamProfile = headerProfile.success
            ? headerProfile.data
            : selected.profile;

          if (actualProfile === "transcoded") {
            resolvedBundleProfile = "transcoded";
          }

          const cacheResponse = new Response(audioBytes, {
            status: 200,
            headers: new Headers({
              "Content-Type": contentType,
              "Content-Length": String(audioBytes.byteLength),
              "Accept-Ranges": "bytes",
              "X-Hum-Stream-Profile": actualProfile,
              "X-Hum-Offline-Cached": "1",
            }),
          });

          await audioCache.put(cacheKey, cacheResponse);
          await store.putCachedTrack({
            id: track.id,
            track,
            cachedBytes: audioBytes.byteLength,
            streamProfile: actualProfile,
            cachedAt: now(),
          });

          cachedTrackIds.push(track.id);
          downloadedBytes += audioBytes.byteLength;

          await store.putBundle({
            id: bundleId,
            name: playlist.name,
            smartPlaylistId: playlist.id,
            trackIds,
            streamProfile: resolvedBundleProfile,
            status: "syncing",
            totalBytes: downloadedBytes,
            cachedTrackIds: [...cachedTrackIds],
            updatedAt: now(),
          });
        } catch (err: unknown) {
          hadError = true;
          if (isQuotaExceededError(err)) {
            fatalError = new Error(
              "Device storage quota exceeded while caching Offline Bundle. Evict an existing bundle or free device space.",
            );
            break;
          }
        }
      }

      const finalTotalBytes = await recomputeBundleBytes(cachedTrackIds);
      const finalBundle: OfflineBundle = {
        id: bundleId,
        name: playlist.name,
        smartPlaylistId: playlist.id,
        trackIds,
        streamProfile: resolvedBundleProfile,
        status: hadError ? "error" : "ready",
        totalBytes: finalTotalBytes,
        cachedTrackIds,
        updatedAt: now(),
      };
      await store.putBundle(finalBundle);

      // Evict tracks that used to belong to this bundle if no other bundle references them.
      if (previousBundle) {
        const removedFromBundle = previousBundle.trackIds.filter((id) => !trackIds.includes(id));
        await pruneUnreferencedTracks(removedFromBundle);
      }

      downloadOptions.onProgress?.({
        bundleId,
        bundleName: playlist.name,
        completedTracks: cachedTrackIds.length,
        totalTracks: tracks.length,
        downloadedBytes: finalTotalBytes,
        currentTrackTitle: null,
      });

      if (fatalError) {
        throw fatalError;
      }

      return finalBundle;
    },

    async deleteBundle(bundleId: string): Promise<void> {
      const existing = await store.getBundle(bundleId);
      if (!existing) {
        return;
      }
      await store.deleteBundle(bundleId);
      const candidateIds = Array.from(new Set([...existing.trackIds, ...existing.cachedTrackIds]));
      await pruneUnreferencedTracks(candidateIds);
    },

    async queuePreference(
      trackId: string,
      preference: Preference,
    ): Promise<readonly PendingPreferenceMutation[]> {
      await store.putPendingPreference({
        trackId,
        preference,
        queuedAt: now(),
      });

      // Keep the offline cached Track snapshot consistent with the queued Preference.
      const cached = await store.getCachedTrack(trackId);
      if (cached) {
        await store.putCachedTrack({
          ...cached,
          track: {
            ...cached.track,
            preference,
            updatedAt: now(),
          },
        });
      }

      return store.listPendingPreferences();
    },

    async syncCachedTrack(updated: Track): Promise<void> {
      const cached = await store.getCachedTrack(updated.id);
      if (!cached) {
        return;
      }
      await store.putCachedTrack({
        ...cached,
        track: updated,
      });
    },

    listPendingPreferences(): Promise<readonly PendingPreferenceMutation[]> {
      return store.listPendingPreferences();
    },

    async syncPendingPreferences(): Promise<PreferenceSyncResult> {
      const pending = await store.listPendingPreferences();
      const syncedTracks: Track[] = [];
      const failedTrackIds: string[] = [];
      const droppedTrackIds: string[] = [];

      for (const item of pending) {
        try {
          const saved = await apiClient.setTrackPreference(item.trackId, item.preference);
          await store.deletePendingPreference(item.trackId);
          syncedTracks.push(saved);

          const cached = await store.getCachedTrack(item.trackId);
          if (cached) {
            await store.putCachedTrack({
              ...cached,
              track: saved,
            });
          }
        } catch (err: unknown) {
          if (isPermanentClientSyncError(err)) {
            await store.deletePendingPreference(item.trackId);
            droppedTrackIds.push(item.trackId);
          } else {
            failedTrackIds.push(item.trackId);
          }
        }
      }

      const remaining = await store.listPendingPreferences();
      return {
        syncedTracks,
        remainingCount: remaining.length,
        failedTrackIds,
        droppedTrackIds,
      };
    },
  };
}
