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
  type VibeId,
} from "@hum/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";
import {
  type AlbumBundleTarget,
  type OfflineBundleDownloadProgress,
  type OfflineBundleManager,
  type PendingPlayEventInput,
  type StoragePersistenceInfo,
  createOfflineBundleManager,
  getBundleIdForAlbum,
  getBundleIdForPlaylist,
  getBundleIdForVibe,
} from "./offline-manager";
import type { PendingPlayEvent, PendingPreferenceMutation } from "./offline-store";
import type { OfflineDownloadQuality } from "./profile-selection";
import { resolveAudioContentType } from "./range-response";
import { ensureOfflineAppShellReady, registerHumServiceWorker } from "./sw-register";

export interface OfflineBundlesController {
  readonly isOnline: boolean;
  readonly swRegistered: boolean;
  readonly bundles: readonly OfflineBundle[];
  readonly cachedTrackIds: ReadonlySet<string>;
  readonly pendingPreferences: readonly PendingPreferenceMutation[];
  readonly pendingPlayEvents: readonly PendingPlayEvent[];
  readonly storageInfo: StoragePersistenceInfo;
  readonly activeDownload: OfflineBundleDownloadProgress | null;
  readonly isSyncingPreferences: boolean;
  readonly errorMessage: string | null;
  readonly totalCachedBytes: number;
  downloadSmartPlaylist(
    playlist: SmartPlaylist,
    quality?: OfflineDownloadQuality,
  ): Promise<OfflineBundle | null>;
  downloadPlaylist(
    playlist: PlaylistSummary,
    quality?: OfflineDownloadQuality,
  ): Promise<OfflineBundle | null>;
  downloadAlbumBundle(
    albumSummary: AlbumBundleTarget,
    tracks: readonly Track[],
    quality?: OfflineDownloadQuality,
  ): Promise<OfflineBundle | null>;
  downloadVibeBundle(
    vibe: Vibe,
    tracks: readonly Track[],
    quality?: OfflineDownloadQuality,
  ): Promise<OfflineBundle | null>;
  deleteBundle(bundleId: string): Promise<void>;
  getBundleTracks(bundleId: string): Promise<readonly Track[]>;
  getBundleForSmartPlaylist(smartPlaylistId: string): OfflineBundle | null;
  getBundleForPlaylist(playlistId: string): OfflineBundle | null;
  getBundleForAlbum(artist: string, album: string): OfflineBundle | null;
  getBundleForVibe(vibeId: VibeId): OfflineBundle | null;
  queuePreference(trackId: string, preference: Preference): Promise<void>;
  queuePlayEvent(input: PendingPlayEventInput): Promise<void>;
  syncCachedTrack(track: Track): Promise<void>;
  syncPendingPreferences(): Promise<void>;
  syncPendingPlayEvents(): Promise<void>;
  requestPersistentStorage(): Promise<void>;
  resolveOfflineAudioBlobUrl(trackId: string, variant?: StreamAudioVariant): Promise<string | null>;
  getCachedLyrics(trackId: string): Promise<Lyrics | null>;
  clearError(): void;
}

const DEFAULT_STORAGE_INFO: StoragePersistenceInfo = {
  supported: false,
  persisted: false,
  usageBytes: null,
  quotaBytes: null,
};

export function useOfflineBundles(options: {
  readonly apiClient?: HumApiClient | undefined;
  readonly enabled: boolean;
  readonly activeProfileId?: string | undefined;
  readonly getActiveProfileId?: (() => string) | undefined;
  readonly getFamilyMode?: (() => boolean) | undefined;
  readonly onPreferencesSynced?: ((tracks: readonly Track[]) => void) | undefined;
  readonly onPlayEventsSynced?: ((tracks: readonly Track[]) => void) | undefined;
}): OfflineBundlesController {
  const apiClient = options.apiClient ?? defaultApiClient;
  const activeProfileIdProp = options.activeProfileId;
  const getActiveProfileIdRef = useRef(options.getActiveProfileId);
  getActiveProfileIdRef.current = options.getActiveProfileId;
  const getFamilyModeRef = useRef(options.getFamilyMode);
  getFamilyModeRef.current = options.getFamilyMode;
  const onPreferencesSyncedRef = useRef(options.onPreferencesSynced);
  onPreferencesSyncedRef.current = options.onPreferencesSynced;
  const onPlayEventsSyncedRef = useRef(options.onPlayEventsSynced);
  onPlayEventsSyncedRef.current = options.onPlayEventsSynced;

  const resolveActiveProfileId = useCallback(
    (): string => activeProfileIdProp ?? getActiveProfileIdRef.current?.() ?? DEFAULT_PROFILE_ID,
    [activeProfileIdProp],
  );

  const managerRef = useRef<OfflineBundleManager | null>(null);
  const getManager = useCallback((): OfflineBundleManager => {
    if (!managerRef.current) {
      managerRef.current = createOfflineBundleManager({ apiClient });
    }
    return managerRef.current;
  }, [apiClient]);

  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== "undefined" ? navigator.onLine : true,
  );
  const [swRegistered, setSwRegistered] = useState(false);
  const [bundles, setBundles] = useState<readonly OfflineBundle[]>([]);
  const [cachedTrackIds, setCachedTrackIds] = useState<ReadonlySet<string>>(() => new Set());
  const [totalCachedBytes, setTotalCachedBytes] = useState(0);
  const [pendingPreferences, setPendingPreferences] = useState<
    readonly PendingPreferenceMutation[]
  >([]);
  const [pendingPlayEvents, setPendingPlayEvents] = useState<readonly PendingPlayEvent[]>([]);
  const [storageInfo, setStorageInfo] = useState<StoragePersistenceInfo>(DEFAULT_STORAGE_INFO);
  const [activeDownload, setActiveDownload] = useState<OfflineBundleDownloadProgress | null>(null);
  const [isSyncingPreferences, setIsSyncingPreferences] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const refreshState = useCallback(async (): Promise<void> => {
    const manager = getManager();
    const profileId = resolveActiveProfileId();
    try {
      const [nextBundles, nextCachedTracks, nextPending, nextPendingPlays, nextStorage] =
        await Promise.all([
          manager.listBundles(),
          manager.listCachedTracks(),
          manager.listPendingPreferences(profileId),
          manager.listPendingPlayEvents(profileId),
          manager.getStorageInfo(),
        ]);
      setBundles(nextBundles);
      setCachedTrackIds(new Set(nextCachedTracks.map((record) => record.id)));
      setTotalCachedBytes(nextCachedTracks.reduce((sum, record) => sum + record.cachedBytes, 0));
      setPendingPreferences(nextPending);
      setPendingPlayEvents(nextPendingPlays);
      setStorageInfo(nextStorage);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Unable to read offline bundle storage");
    }
  }, [getManager, resolveActiveProfileId]);

  const syncPendingPreferences = useCallback(async (): Promise<void> => {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      return;
    }
    const manager = getManager();
    const profileId = resolveActiveProfileId();
    let pending: readonly PendingPreferenceMutation[];
    try {
      pending = await manager.listPendingPreferences(profileId);
    } catch {
      return;
    }
    if (pending.length === 0) {
      return;
    }

    setIsSyncingPreferences(true);
    try {
      const result = await manager.syncPendingPreferences(profileId);
      if (result.syncedTracks.length > 0) {
        onPreferencesSyncedRef.current?.(result.syncedTracks);
      }
      await refreshState();
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to sync queued offline preferences",
      );
    } finally {
      setIsSyncingPreferences(false);
    }
  }, [getManager, refreshState, resolveActiveProfileId]);

  const syncPendingPlayEvents = useCallback(async (): Promise<void> => {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      return;
    }
    const manager = getManager();
    const profileId = resolveActiveProfileId();
    let pending: readonly PendingPlayEvent[];
    try {
      pending = await manager.listPendingPlayEvents(profileId);
    } catch {
      return;
    }
    if (pending.length === 0) {
      return;
    }

    try {
      const result = await manager.syncPendingPlayEvents(profileId);
      if (result.syncedTracks.length > 0) {
        onPlayEventsSyncedRef.current?.(result.syncedTracks);
      }
      await refreshState();
    } catch {
      // Non-fatal; queued play events remain stored for the next reconnect.
    }
  }, [getManager, refreshState, resolveActiveProfileId]);

  // Register Service Worker once on mount and warm the offline app shell immediately.
  useEffect(() => {
    void registerHumServiceWorker().then((res) => {
      setSwRegistered(res.registered);
      if (res.registered) {
        void ensureOfflineAppShellReady();
      }
    });
  }, []);

  // Track browser online / offline transitions and auto-flush queued mutations when back online.
  useEffect(() => {
    const handleOnline = (): void => {
      setIsOnline(true);
      if (options.enabled) {
        void syncPendingPreferences();
        void syncPendingPlayEvents();
      }
    };
    const handleOffline = (): void => {
      setIsOnline(false);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [options.enabled, syncPendingPlayEvents, syncPendingPreferences]);

  // Load IndexedDB manifest unconditionally so cold-start offline mode can discover local bundles.
  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  // Attempt initial sync only when authenticated (`options.enabled`) and online.
  useEffect(() => {
    if (!options.enabled) {
      return;
    }
    if (typeof navigator === "undefined" || navigator.onLine) {
      void syncPendingPreferences();
      void syncPendingPlayEvents();
    }
  }, [options.enabled, syncPendingPlayEvents, syncPendingPreferences]);

  const downloadSmartPlaylist = useCallback(
    async (
      playlist: SmartPlaylist,
      quality: OfflineDownloadQuality = "mobile-compact",
    ): Promise<OfflineBundle | null> => {
      setErrorMessage(null);
      const manager = getManager();
      try {
        const result = await manager.downloadSmartPlaylist(playlist, {
          quality,
          familyMode: getFamilyModeRef.current?.() ?? false,
          onProgress: (progress) => {
            setActiveDownload(progress);
          },
        });
        await refreshState();
        return result;
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to download Offline Bundle");
        await refreshState();
        return null;
      } finally {
        setActiveDownload(null);
      }
    },
    [getManager, refreshState],
  );

  const downloadPlaylist = useCallback(
    async (
      playlist: PlaylistSummary,
      quality: OfflineDownloadQuality = "mobile-compact",
    ): Promise<OfflineBundle | null> => {
      setErrorMessage(null);
      const manager = getManager();
      try {
        const result = await manager.downloadPlaylist(playlist, {
          quality,
          familyMode: getFamilyModeRef.current?.() ?? false,
          onProgress: (progress) => {
            setActiveDownload(progress);
          },
        });
        await refreshState();
        return result;
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to download Playlist Offline");
        await refreshState();
        return null;
      } finally {
        setActiveDownload(null);
      }
    },
    [getManager, refreshState],
  );

  const downloadAlbumBundle = useCallback(
    async (
      albumSummary: AlbumBundleTarget,
      tracks: readonly Track[],
      quality: OfflineDownloadQuality = "mobile-compact",
    ): Promise<OfflineBundle | null> => {
      setErrorMessage(null);
      const manager = getManager();
      try {
        const result = await manager.downloadAlbumBundle(albumSummary, tracks, {
          quality,
          familyMode: getFamilyModeRef.current?.() ?? false,
          onProgress: (progress) => {
            setActiveDownload(progress);
          },
        });
        await refreshState();
        return result;
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to download Album Offline");
        await refreshState();
        return null;
      } finally {
        setActiveDownload(null);
      }
    },
    [getManager, refreshState],
  );

  const downloadVibeBundle = useCallback(
    async (
      vibe: Vibe,
      tracks: readonly Track[],
      quality: OfflineDownloadQuality = "mobile-compact",
    ): Promise<OfflineBundle | null> => {
      setErrorMessage(null);
      const manager = getManager();
      try {
        const result = await manager.downloadVibeBundle(vibe, tracks, {
          quality,
          familyMode: getFamilyModeRef.current?.() ?? false,
          onProgress: (progress) => {
            setActiveDownload(progress);
          },
        });
        await refreshState();
        return result;
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to download Vibe Offline");
        await refreshState();
        return null;
      } finally {
        setActiveDownload(null);
      }
    },
    [getManager, refreshState],
  );

  const deleteBundle = useCallback(
    async (bundleId: string): Promise<void> => {
      setErrorMessage(null);
      try {
        await getManager().deleteBundle(bundleId);
        await refreshState();
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to delete Offline Bundle");
      }
    },
    [getManager, refreshState],
  );

  const getBundleTracks = useCallback(
    (bundleId: string): Promise<readonly Track[]> => {
      return getManager().getBundleTracks(bundleId);
    },
    [getManager],
  );

  const getBundleForSmartPlaylist = useCallback(
    (smartPlaylistId: string): OfflineBundle | null => {
      return bundles.find((bundle) => bundle.smartPlaylistId === smartPlaylistId) ?? null;
    },
    [bundles],
  );

  const getBundleForPlaylist = useCallback(
    (playlistId: string): OfflineBundle | null => {
      const targetId = getBundleIdForPlaylist(playlistId);
      return bundles.find((bundle) => bundle.id === targetId) ?? null;
    },
    [bundles],
  );

  const getBundleForAlbum = useCallback(
    (artist: string, album: string): OfflineBundle | null => {
      const targetId = getBundleIdForAlbum(artist, album);
      return bundles.find((bundle) => bundle.id === targetId) ?? null;
    },
    [bundles],
  );

  const getBundleForVibe = useCallback(
    (vibeId: VibeId): OfflineBundle | null => {
      const targetId = getBundleIdForVibe(vibeId);
      return bundles.find((bundle) => bundle.id === targetId) ?? null;
    },
    [bundles],
  );

  const queuePreference = useCallback(
    async (trackId: string, preference: Preference): Promise<void> => {
      const profileId = resolveActiveProfileId();
      await getManager().queuePreference(trackId, preference, profileId);
      const scoped = await getManager().listPendingPreferences(profileId);
      setPendingPreferences(scoped);
    },
    [getManager, resolveActiveProfileId],
  );

  const queuePlayEvent = useCallback(
    async (input: PendingPlayEventInput): Promise<void> => {
      const profileId = input.profileId ?? resolveActiveProfileId();
      await getManager().queuePlayEvent({
        ...input,
        profileId,
      });
      const scoped = await getManager().listPendingPlayEvents(resolveActiveProfileId());
      setPendingPlayEvents(scoped);
    },
    [getManager, resolveActiveProfileId],
  );

  const syncCachedTrack = useCallback(
    async (track: Track): Promise<void> => {
      await getManager().syncCachedTrack(track);
    },
    [getManager],
  );

  const requestPersistentStorage = useCallback(async (): Promise<void> => {
    const info = await getManager().requestPersistentStorage();
    setStorageInfo(info);
  }, [getManager]);

  const resolveOfflineAudioBlobUrl = useCallback(
    async (trackId: string, variant?: StreamAudioVariant): Promise<string | null> => {
      try {
        const cached = await getManager().getCachedAudioResponse(trackId, variant);
        if (!cached) {
          return null;
        }
        const buffer = await cached.arrayBuffer();
        if (buffer.byteLength === 0) {
          return null;
        }
        const streamProfile = cached.headers.get("X-Hum-Stream-Profile") ?? "direct";
        const contentType = resolveAudioContentType(
          buffer,
          cached.headers.get("Content-Type"),
          streamProfile,
        );
        const blob = new Blob([buffer], { type: contentType });
        return URL.createObjectURL(blob);
      } catch {
        return null;
      }
    },
    [getManager],
  );

  const getCachedLyrics = useCallback(
    async (trackId: string): Promise<Lyrics | null> => {
      try {
        return await getManager().getCachedLyrics(trackId);
      } catch {
        return null;
      }
    },
    [getManager],
  );

  const clearError = useCallback((): void => {
    setErrorMessage(null);
  }, []);

  return useMemo(
    () => ({
      isOnline,
      swRegistered,
      bundles,
      cachedTrackIds,
      pendingPreferences,
      pendingPlayEvents,
      storageInfo,
      activeDownload,
      isSyncingPreferences,
      errorMessage,
      totalCachedBytes,
      downloadSmartPlaylist,
      downloadPlaylist,
      downloadAlbumBundle,
      downloadVibeBundle,
      deleteBundle,
      getBundleTracks,
      getBundleForSmartPlaylist,
      getBundleForPlaylist,
      getBundleForAlbum,
      getBundleForVibe,
      queuePreference,
      queuePlayEvent,
      syncCachedTrack,
      syncPendingPreferences,
      syncPendingPlayEvents,
      requestPersistentStorage,
      resolveOfflineAudioBlobUrl,
      getCachedLyrics,
      clearError,
    }),
    [
      activeDownload,
      bundles,
      cachedTrackIds,
      clearError,
      deleteBundle,
      downloadAlbumBundle,
      downloadPlaylist,
      downloadSmartPlaylist,
      downloadVibeBundle,
      errorMessage,
      getBundleForAlbum,
      getBundleForPlaylist,
      getBundleForSmartPlaylist,
      getBundleForVibe,
      getBundleTracks,
      getCachedLyrics,
      isOnline,
      isSyncingPreferences,
      pendingPlayEvents,
      pendingPreferences,
      queuePlayEvent,
      queuePreference,
      requestPersistentStorage,
      resolveOfflineAudioBlobUrl,
      storageInfo,
      swRegistered,
      syncCachedTrack,
      syncPendingPlayEvents,
      syncPendingPreferences,
      totalCachedBytes,
    ],
  );
}
