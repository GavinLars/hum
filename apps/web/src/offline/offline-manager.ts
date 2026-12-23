import {
  DEFAULT_PROFILE_ID,
  type Lyrics,
  type OfflineBundle,
  type PlaylistSummary,
  type Preference,
  type SmartPlaylist,
  type StreamAudioVariant,
  type Track,
  type Vibe,
} from "@hum/domain";
import { type FetchLike, type HumApiClient, defaultApiClient } from "../api/client";
import {
  type DownloadOfflineBundleOptions,
  type OfflineBundleDownloadProgress,
  downloadTracksIntoBundle,
  pruneUnreferencedTracks,
} from "./offline-bundle-downloader";
import {
  type OfflineAudioCacheAdapter,
  type StoragePersistenceAdapter,
  type StoragePersistenceInfo,
  cacheArtworkVariantsIfMissing,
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
  type AlbumBundleTarget,
  flushPendingQueue,
  formatAlbumBundleName,
  updateCachedTrackSnapshot,
} from "./offline-sync-helpers";
import {
  OFFLINE_ARTWORK_CACHE_NAME,
  OFFLINE_AUDIO_CACHE_NAME,
  getBundleIdForAlbum,
  getBundleIdForPlaylist,
  getBundleIdForSmartPlaylist,
  getBundleIdForVibe,
  getCanonicalArtworkCacheKey,
  getCanonicalSquareArtworkCacheKey,
  getCanonicalTrackCacheKey,
  isAlbumBundleId,
  isPlaylistBundleId,
  isVibeBundleId,
} from "./sw-constants";
import { ensureOfflineAppShellReady } from "./sw-register";

export {
  OFFLINE_ARTWORK_CACHE_NAME,
  OFFLINE_AUDIO_CACHE_NAME,
  type AlbumBundleTarget,
  type DownloadOfflineBundleOptions,
  type OfflineAudioCacheAdapter,
  type OfflineBundleDownloadProgress,
  type StoragePersistenceAdapter,
  type StoragePersistenceInfo,
  createBrowserArtworkCacheAdapter,
  createBrowserAudioCacheAdapter,
  createBrowserStoragePersistenceAdapter,
  createMemoryAudioCacheAdapter,
  getBundleIdForAlbum,
  getBundleIdForPlaylist,
  getBundleIdForSmartPlaylist,
  getBundleIdForVibe,
  getCanonicalArtworkCacheKey,
  getCanonicalSquareArtworkCacheKey,
  getCanonicalTrackCacheKey,
  isAlbumBundleId,
  isPlaylistBundleId,
  isVibeBundleId,
};

export type DownloadSmartPlaylistOptions = DownloadOfflineBundleOptions;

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
  readonly profileId?: string | undefined;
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
  getCachedAudioResponse(trackId: string, variant?: StreamAudioVariant): Promise<Response | null>;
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
  downloadPlaylist(
    playlist: PlaylistSummary,
    options?: DownloadOfflineBundleOptions,
  ): Promise<OfflineBundle>;
  downloadAlbumBundle(
    albumSummary: AlbumBundleTarget,
    tracks: readonly Track[],
    options?: DownloadOfflineBundleOptions,
  ): Promise<OfflineBundle>;
  downloadVibeBundle(
    vibe: Vibe,
    tracks: readonly Track[],
    options?: DownloadOfflineBundleOptions,
  ): Promise<OfflineBundle>;
  deleteBundle(bundleId: string): Promise<void>;
  queuePreference(
    trackId: string,
    preference: Preference,
    profileId?: string,
  ): Promise<readonly PendingPreferenceMutation[]>;
  syncCachedTrack(updated: Track): Promise<void>;
  listPendingPreferences(profileId?: string): Promise<readonly PendingPreferenceMutation[]>;
  syncPendingPreferences(profileId?: string): Promise<PreferenceSyncResult>;
  queuePlayEvent(input: PendingPlayEventInput): Promise<readonly PendingPlayEvent[]>;
  listPendingPlayEvents(profileId?: string): Promise<readonly PendingPlayEvent[]>;
  syncPendingPlayEvents(profileId?: string): Promise<PlayEventSyncResult>;
}

export interface CreateOfflineBundleManagerOptions {
  readonly apiClient?: HumApiClient | undefined;
  readonly store?: OfflineMetadataStore | undefined;
  readonly audioCache?: OfflineAudioCacheAdapter | undefined;
  readonly artworkCache?: OfflineAudioCacheAdapter | undefined;
  readonly storagePersistence?: StoragePersistenceAdapter | undefined;
  readonly fetchImpl?: FetchLike | undefined;
  readonly now?: (() => string) | undefined;
  readonly ensureAppShellReady?: ((signal?: AbortSignal) => Promise<void>) | undefined;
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

  const ensureAppShellReady =
    options.ensureAppShellReady ??
    (typeof window !== "undefined" && typeof caches !== "undefined"
      ? async (signal?: AbortSignal): Promise<void> => {
          await ensureOfflineAppShellReady({ signal });
        }
      : undefined);

  const downloaderDeps = {
    apiClient,
    store,
    audioCache,
    artworkCache,
    storagePersistence,
    fetchFn,
    now,
    ensureAppShellReady,
  };

  async function cacheArtworkIfMissing(
    artworkHash: string,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    await cacheArtworkVariantsIfMissing(artworkCache, apiClient, fetchFn, artworkHash, signal);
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

    async getCachedAudioResponse(
      trackId: string,
      variant: StreamAudioVariant = "original",
    ): Promise<Response | null> {
      const matched = await audioCache.match(getCanonicalTrackCacheKey(trackId, variant));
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
      return downloadTracksIntoBundle(downloaderDeps, {
        bundleId: getBundleIdForSmartPlaylist(playlist.id),
        bundleName: playlist.name,
        smartPlaylistId: playlist.id,
        tracks: evaluated.items,
        downloadOptions,
      });
    },

    async downloadPlaylist(
      playlist: PlaylistSummary,
      downloadOptions: DownloadOfflineBundleOptions = {},
    ): Promise<OfflineBundle> {
      const detail = await apiClient.getPlaylist(playlist.id, downloadOptions.signal);
      if (detail.playlist.coverStyle === "custom" && detail.playlist.coverImageHash) {
        await cacheArtworkIfMissing(detail.playlist.coverImageHash, downloadOptions.signal).catch(
          () => undefined,
        );
      }
      return downloadTracksIntoBundle(downloaderDeps, {
        bundleId: getBundleIdForPlaylist(playlist.id),
        bundleName: detail.playlist.name,
        smartPlaylistId: null,
        tracks: detail.items,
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
      return downloadTracksIntoBundle(downloaderDeps, {
        bundleId: getBundleIdForAlbum(artistKey, albumSummary.album),
        bundleName: formatAlbumBundleName(albumSummary),
        smartPlaylistId: null,
        tracks,
        downloadOptions,
      });
    },

    async downloadVibeBundle(
      vibe: Vibe,
      tracks: readonly Track[],
      downloadOptions: DownloadOfflineBundleOptions = {},
    ): Promise<OfflineBundle> {
      return downloadTracksIntoBundle(downloaderDeps, {
        bundleId: getBundleIdForVibe(vibe.id),
        bundleName: `${vibe.label} Vibe`,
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
      await pruneUnreferencedTracks(downloaderDeps, candidateIds);
    },

    async queuePreference(
      trackId: string,
      preference: Preference,
      profileId = DEFAULT_PROFILE_ID,
    ): Promise<readonly PendingPreferenceMutation[]> {
      await store.putPendingPreference({
        trackId,
        preference,
        queuedAt: now(),
        profileId,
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

    async listPendingPreferences(
      profileId?: string,
    ): Promise<readonly PendingPreferenceMutation[]> {
      const all = await store.listPendingPreferences();
      if (profileId === undefined) {
        return all;
      }
      return all.filter((item) => (item.profileId ?? DEFAULT_PROFILE_ID) === profileId);
    },

    async syncPendingPreferences(profileId?: string): Promise<PreferenceSyncResult> {
      const listScoped = async (): Promise<readonly PendingPreferenceMutation[]> => {
        const all = await store.listPendingPreferences();
        if (profileId === undefined) {
          return all;
        }
        return all.filter((item) => (item.profileId ?? DEFAULT_PROFILE_ID) === profileId);
      };
      const result = await flushPendingQueue({
        store,
        listPending: listScoped,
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
        profileId: input.profileId ?? DEFAULT_PROFILE_ID,
      });
      return store.listPendingPlayEvents();
    },

    async listPendingPlayEvents(profileId?: string): Promise<readonly PendingPlayEvent[]> {
      const all = await store.listPendingPlayEvents();
      if (profileId === undefined) {
        return all;
      }
      return all.filter((item) => (item.profileId ?? DEFAULT_PROFILE_ID) === profileId);
    },

    async syncPendingPlayEvents(profileId?: string): Promise<PlayEventSyncResult> {
      const listScoped = async (): Promise<readonly PendingPlayEvent[]> => {
        const all = await store.listPendingPlayEvents();
        if (profileId === undefined) {
          return all;
        }
        return all.filter((item) => (item.profileId ?? DEFAULT_PROFILE_ID) === profileId);
      };
      const result = await flushPendingQueue({
        store,
        listPending: listScoped,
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
