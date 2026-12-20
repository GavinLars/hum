import {
  type Lyrics,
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
  type OfflineAudioCacheAdapter,
  type StoragePersistenceAdapter,
  type StoragePersistenceInfo,
  createBrowserArtworkCacheAdapter,
  createBrowserAudioCacheAdapter,
  createBrowserStoragePersistenceAdapter,
  createMemoryAudioCacheAdapter,
} from "./offline-cache";
import {
  type CachedTrackRecord,
  type OfflineMetadataStore,
  type PendingPlayEvent,
  type PendingPreferenceMutation,
  createIndexedDbOfflineStore,
  createMemoryOfflineStore,
} from "./offline-store";
import {
  flushPendingQueue,
  isQuotaExceededError,
  updateCachedTrackSnapshot,
} from "./offline-sync-helpers";
import {
  type OfflineDownloadQuality,
  selectOfflineTrackDownloadProfile,
} from "./profile-selection";
import { resolveAudioContentType } from "./range-response";
import {
  OFFLINE_ARTWORK_CACHE_NAME,
  OFFLINE_AUDIO_CACHE_NAME,
  getBundleIdForAlbum,
  getBundleIdForSmartPlaylist,
  getCanonicalArtworkCacheKey,
  getCanonicalSquareArtworkCacheKey,
  getCanonicalTrackCacheKey,
  isAlbumBundleId,
} from "./sw-constants";

export {
  OFFLINE_ARTWORK_CACHE_NAME,
  OFFLINE_AUDIO_CACHE_NAME,
  type OfflineAudioCacheAdapter,
  type StoragePersistenceAdapter,
  type StoragePersistenceInfo,
  createBrowserArtworkCacheAdapter,
  createBrowserAudioCacheAdapter,
  createBrowserStoragePersistenceAdapter,
  createMemoryAudioCacheAdapter,
  getBundleIdForAlbum,
  getBundleIdForSmartPlaylist,
  getCanonicalArtworkCacheKey,
  getCanonicalSquareArtworkCacheKey,
  getCanonicalTrackCacheKey,
  isAlbumBundleId,
};

export interface OfflineBundleDownloadProgress {
  readonly bundleId: string;
  readonly bundleName: string;
  readonly completedTracks: number;
  readonly totalTracks: number;
  readonly downloadedBytes: number;
  readonly currentTrackTitle: string | null;
}

export interface DownloadOfflineBundleOptions {
  readonly quality?: OfflineDownloadQuality | undefined;
  readonly transcodeFormat?: TranscodeFormat | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: ((progress: OfflineBundleDownloadProgress) => void) | undefined;
}

export type DownloadSmartPlaylistOptions = DownloadOfflineBundleOptions;

export interface AlbumBundleTarget {
  readonly album: string;
  readonly artist: string | null;
}

export interface PreferenceSyncResult {
  readonly syncedTracks: readonly Track[];
  readonly remainingCount: number;
  readonly failedTrackIds: readonly string[];
  readonly droppedTrackIds: readonly string[];
}

export interface PendingPlayEventInput {
  readonly trackId: string;
  readonly listenedSeconds: number;
  readonly completed: boolean;
  readonly playedAt?: string | undefined;
}

export interface PlayEventSyncResult {
  readonly syncedTracks: readonly Track[];
  readonly remainingCount: number;
  readonly failedEventIds: readonly string[];
  readonly droppedEventIds: readonly string[];
}

export interface OfflineBundleManager {
  listBundles(): Promise<readonly OfflineBundle[]>;
  getBundleTracks(bundleId: string): Promise<readonly Track[]>;
  listCachedTracks(): Promise<readonly CachedTrackRecord[]>;
  getCachedTrackIds(): Promise<ReadonlySet<string>>;
  getCachedAudioResponse(trackId: string): Promise<Response | null>;
  getCachedArtworkResponse(
    artworkHash: string,
    options?: { readonly square?: boolean | undefined },
  ): Promise<Response | null>;
  getCachedLyrics(trackId: string): Promise<Lyrics | null>;
  getStorageInfo(): Promise<StoragePersistenceInfo>;
  requestPersistentStorage(): Promise<StoragePersistenceInfo>;
  downloadSmartPlaylist(
    playlist: SmartPlaylist,
    options?: DownloadSmartPlaylistOptions,
  ): Promise<OfflineBundle>;
  downloadAlbumBundle(
    albumSummary: AlbumBundleTarget,
    tracks: readonly Track[],
    options?: DownloadOfflineBundleOptions,
  ): Promise<OfflineBundle>;
  deleteBundle(bundleId: string): Promise<void>;
  queuePreference(
    trackId: string,
    preference: Preference,
  ): Promise<readonly PendingPreferenceMutation[]>;
  syncCachedTrack(updated: Track): Promise<void>;
  listPendingPreferences(): Promise<readonly PendingPreferenceMutation[]>;
  syncPendingPreferences(): Promise<PreferenceSyncResult>;
  queuePlayEvent(input: PendingPlayEventInput): Promise<readonly PendingPlayEvent[]>;
  listPendingPlayEvents(): Promise<readonly PendingPlayEvent[]>;
  syncPendingPlayEvents(): Promise<PlayEventSyncResult>;
}

export interface CreateOfflineBundleManagerOptions {
  readonly apiClient?: HumApiClient | undefined;
  readonly store?: OfflineMetadataStore | undefined;
  readonly audioCache?: OfflineAudioCacheAdapter | undefined;
  readonly artworkCache?: OfflineAudioCacheAdapter | undefined;
  readonly storagePersistence?: StoragePersistenceAdapter | undefined;
  readonly fetchImpl?: FetchLike | undefined;
  readonly now?: (() => string) | undefined;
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
  const artworkCache = options.artworkCache ?? createBrowserArtworkCacheAdapter();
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

    const candidateArtworkHashes = new Set<string>();
    for (const trackId of candidateTrackIds) {
      if (!referenced.has(trackId)) {
        const record = await store.getCachedTrack(trackId);
        if (record?.track.artworkHash) {
          candidateArtworkHashes.add(record.track.artworkHash);
        }
        await audioCache.delete(getCanonicalTrackCacheKey(trackId));
        await store.deleteCachedTrack(trackId);
        await store.deleteCachedLyrics(trackId);
      }
    }

    if (candidateArtworkHashes.size > 0) {
      const remainingTracks = await store.listCachedTracks();
      const referencedArtworkHashes = new Set<string>();
      for (const record of remainingTracks) {
        if (record.track.artworkHash) {
          referencedArtworkHashes.add(record.track.artworkHash);
        }
      }
      for (const hash of candidateArtworkHashes) {
        if (!referencedArtworkHashes.has(hash)) {
          await artworkCache.delete(getCanonicalArtworkCacheKey(hash));
          await artworkCache.delete(getCanonicalSquareArtworkCacheKey(hash));
        }
      }
    }
  }

  async function cacheArtworkVariantIfMissing(
    artworkCacheKey: string,
    artworkUrl: string,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const existing = await artworkCache.match(artworkCacheKey);
    if (existing) {
      return;
    }

    const response = await fetchFn(artworkUrl, {
      method: "GET",
      credentials: "same-origin",
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) {
      return;
    }

    const artworkBytes = await response.arrayBuffer();
    const contentType = response.headers.get("Content-Type") ?? "image/jpeg";
    const cacheResponse = new Response(artworkBytes, {
      status: 200,
      headers: new Headers({
        "Content-Type": contentType,
        "Content-Length": String(artworkBytes.byteLength),
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Hum-Offline-Cached": "1",
      }),
    });
    await artworkCache.put(artworkCacheKey, cacheResponse);
  }

  async function cacheArtworkIfMissing(
    artworkHash: string,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    await cacheArtworkVariantIfMissing(
      getCanonicalArtworkCacheKey(artworkHash),
      apiClient.getArtworkUrl(artworkHash),
      signal,
    );
    await cacheArtworkVariantIfMissing(
      getCanonicalSquareArtworkCacheKey(artworkHash),
      apiClient.getArtworkUrl(artworkHash, { square: true }),
      signal,
    );
  }

  function formatAlbumBundleName(albumSummary: AlbumBundleTarget): string {
    const albumTitle = albumSummary.album.trim() || "Unknown Album";
    const artistName = albumSummary.artist?.trim() ?? "";
    const combined =
      artistName && artistName.toLowerCase() !== "unknown artist"
        ? `${albumTitle} — ${artistName}`
        : albumTitle;
    return combined.length > 200 ? `${combined.slice(0, 199)}…` : combined;
  }

  async function downloadTracksIntoBundle(params: {
    readonly bundleId: string;
    readonly bundleName: string;
    readonly smartPlaylistId: string | null;
    readonly tracks: readonly Track[];
    readonly downloadOptions: DownloadOfflineBundleOptions;
  }): Promise<OfflineBundle> {
    const { bundleId, bundleName, smartPlaylistId, tracks, downloadOptions } = params;
    const quality = downloadOptions.quality ?? "mobile-compact";
    const transcodeFormat: TranscodeFormat = downloadOptions.transcodeFormat ?? "aac";

    // Request persistent storage (best effort; reduces iOS PWA cache eviction risk).
    await storagePersistence.requestPersist().catch(() => undefined);

    const trackIds = tracks.map((track) => track.id);
    const previousBundle = await store.getBundle(bundleId);

    let resolvedBundleProfile: StreamProfile = "direct";
    const cachedTrackIds: string[] = [];
    let downloadedBytes = 0;

    const syncingBundle: OfflineBundle = {
      id: bundleId,
      name: bundleName,
      smartPlaylistId,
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
      bundleName,
      completedTracks: 0,
      totalTracks: tracks.length,
      downloadedBytes: 0,
      currentTrackTitle: tracks[0]?.metadata.title ?? null,
    });

    let hadError = false;
    let fatalError: Error | null = null;
    const handledArtworkHashes = new Set<string>();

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
        bundleName,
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
        if (audioBytes.byteLength === 0) {
          hadError = true;
          continue;
        }
        const headerProfile = StreamProfileSchema.safeParse(
          response.headers.get("X-Hum-Stream-Profile"),
        );
        const actualProfile: StreamProfile = headerProfile.success
          ? headerProfile.data
          : selected.profile;
        const contentType = resolveAudioContentType(
          audioBytes,
          response.headers.get("Content-Type"),
          actualProfile,
        );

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

        if (track.artworkHash && !handledArtworkHashes.has(track.artworkHash)) {
          handledArtworkHashes.add(track.artworkHash);
          try {
            await cacheArtworkIfMissing(track.artworkHash, downloadOptions.signal);
          } catch (artErr: unknown) {
            if (isQuotaExceededError(artErr)) {
              throw artErr;
            }
            // Non-fatal artwork fetch failure should not block audio caching.
          }
        }

        try {
          const lyrics = await apiClient.getTrackLyrics(track.id, downloadOptions.signal);
          await store.putCachedLyrics(lyrics);
        } catch (lyricsErr: unknown) {
          if (isQuotaExceededError(lyricsErr)) {
            throw lyricsErr;
          }
          // Non-fatal lyrics fetch failure should not block audio caching.
        }

        cachedTrackIds.push(track.id);
        downloadedBytes += audioBytes.byteLength;

        await store.putBundle({
          id: bundleId,
          name: bundleName,
          smartPlaylistId,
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
      name: bundleName,
      smartPlaylistId,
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
      bundleName,
      completedTracks: cachedTrackIds.length,
      totalTracks: tracks.length,
      downloadedBytes: finalTotalBytes,
      currentTrackTitle: null,
    });

    if (fatalError) {
      throw fatalError;
    }

    return finalBundle;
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

    async getCachedArtworkResponse(
      artworkHash: string,
      artworkOptions?: { readonly square?: boolean | undefined },
    ): Promise<Response | null> {
      const cacheKey = artworkOptions?.square
        ? getCanonicalSquareArtworkCacheKey(artworkHash)
        : getCanonicalArtworkCacheKey(artworkHash);
      const matched = await artworkCache.match(cacheKey);
      return matched ?? null;
    },

    getCachedLyrics(trackId: string): Promise<Lyrics | null> {
      return store.getCachedLyrics(trackId);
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
      const evaluated = await apiClient.evaluateSmartPlaylistTracks(
        playlist.id,
        downloadOptions.signal,
      );
      return downloadTracksIntoBundle({
        bundleId: getBundleIdForSmartPlaylist(playlist.id),
        bundleName: playlist.name,
        smartPlaylistId: playlist.id,
        tracks: evaluated.items,
        downloadOptions,
      });
    },

    async downloadAlbumBundle(
      albumSummary: AlbumBundleTarget,
      tracks: readonly Track[],
      downloadOptions: DownloadOfflineBundleOptions = {},
    ): Promise<OfflineBundle> {
      const artistKey =
        albumSummary.artist ?? tracks[0]?.metadata.albumArtist ?? tracks[0]?.metadata.artist ?? "";
      return downloadTracksIntoBundle({
        bundleId: getBundleIdForAlbum(artistKey, albumSummary.album),
        bundleName: formatAlbumBundleName(albumSummary),
        smartPlaylistId: null,
        tracks,
        downloadOptions,
      });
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
      await updateCachedTrackSnapshot(store, updated);
    },

    listPendingPreferences(): Promise<readonly PendingPreferenceMutation[]> {
      return store.listPendingPreferences();
    },

    async syncPendingPreferences(): Promise<PreferenceSyncResult> {
      const result = await flushPendingQueue({
        store,
        listPending: () => store.listPendingPreferences(),
        getKey: (item) => item.trackId,
        send: (item) => apiClient.setTrackPreference(item.trackId, item.preference),
        remove: (trackId) => store.deletePendingPreference(trackId),
      });
      return {
        syncedTracks: result.syncedTracks,
        remainingCount: result.remainingCount,
        failedTrackIds: result.failedKeys,
        droppedTrackIds: result.droppedKeys,
      };
    },

    async queuePlayEvent(input: PendingPlayEventInput): Promise<readonly PendingPlayEvent[]> {
      const id =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `pe-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      await store.putPendingPlayEvent({
        id,
        trackId: input.trackId,
        listenedSeconds: input.listenedSeconds,
        completed: input.completed,
        playedAt: input.playedAt ?? now(),
      });
      return store.listPendingPlayEvents();
    },

    listPendingPlayEvents(): Promise<readonly PendingPlayEvent[]> {
      return store.listPendingPlayEvents();
    },

    async syncPendingPlayEvents(): Promise<PlayEventSyncResult> {
      const result = await flushPendingQueue({
        store,
        listPending: () => store.listPendingPlayEvents(),
        getKey: (item) => item.id,
        send: async (item) => {
          const saved = await apiClient.recordTrackPlayEvent(item.trackId, {
            listenedSeconds: item.listenedSeconds,
            completed: item.completed,
            playedAt: item.playedAt,
          });
          return saved.track;
        },
        remove: (eventId) => store.deletePendingPlayEvent(eventId),
      });
      return {
        syncedTracks: result.syncedTracks,
        remainingCount: result.remainingCount,
        failedEventIds: result.failedKeys,
        droppedEventIds: result.droppedKeys,
      };
    },
  };
}
