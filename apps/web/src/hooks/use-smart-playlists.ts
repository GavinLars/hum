import type { OfflineBundle, SmartPlaylist, Track } from "@hum/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type CreateSmartPlaylistInput, type HumApiClient, defaultApiClient } from "../api/client";

export type SmartPlaylistBuilderMode = "closed" | "create" | "edit";

export interface SmartPlaylistTracksViewState {
  readonly tracks: readonly Track[];
  readonly isLoading: boolean;
  readonly isUsingOfflineCache: boolean;
  readonly errorMessage: string | null;
}

export const EMPTY_SMART_PLAYLIST_TRACKS: SmartPlaylistTracksViewState = {
  tracks: [],
  isLoading: false,
  isUsingOfflineCache: false,
  errorMessage: null,
};

export function upsertSmartPlaylistInList(
  playlists: readonly SmartPlaylist[],
  saved: SmartPlaylist,
): readonly SmartPlaylist[] {
  const without = playlists.filter((item) => item.id !== saved.id);
  return [saved, ...without];
}

export function syncTrackInPlaylistTracksState(
  state: SmartPlaylistTracksViewState,
  updated: Track,
): SmartPlaylistTracksViewState {
  if (!state.tracks.some((item) => item.id === updated.id)) {
    return state;
  }
  return {
    ...state,
    tracks: state.tracks.map((item) => (item.id === updated.id ? updated : item)),
  };
}

export interface UseSmartPlaylistsOptions {
  readonly apiClient?: HumApiClient | undefined;
  readonly isAuthenticated: boolean;
  readonly isOnline: boolean;
  readonly isActiveSection: boolean;
  readonly getBundleForSmartPlaylist: (smartPlaylistId: string) => OfflineBundle | null;
  readonly getBundleTracks: (bundleId: string) => Promise<readonly Track[]>;
}

export interface SmartPlaylistsController {
  readonly smartPlaylists: readonly SmartPlaylist[];
  readonly selectedPlaylistId: string | null;
  readonly selectedPlaylist: SmartPlaylist | null;
  readonly builderMode: SmartPlaylistBuilderMode;
  readonly builderSeedDraft: CreateSmartPlaylistInput | null;
  readonly tracksState: SmartPlaylistTracksViewState;
  selectPlaylist(playlistId: string | null): void;
  openCreate(seedDraft?: CreateSmartPlaylistInput): void;
  openEdit(playlist: SmartPlaylist): void;
  closeBuilder(): void;
  savePlaylist(input: CreateSmartPlaylistInput, existingId: string | null): Promise<SmartPlaylist>;
  deletePlaylist(playlist: SmartPlaylist): Promise<void>;
  refreshList(): void;
  triggerTracksRefresh(): void;
  syncTrack(updated: Track): void;
}

/**
 * Manages SmartPlaylist collection CRUD, builder mode, and server track evaluation
 * with automatic OfflineBundle fallback when offline or unreachable.
 */
export function useSmartPlaylists(options: UseSmartPlaylistsOptions): SmartPlaylistsController {
  const apiClient = options.apiClient ?? defaultApiClient;
  const { isAuthenticated, isOnline, isActiveSection, getBundleForSmartPlaylist, getBundleTracks } =
    options;

  const [smartPlaylists, setSmartPlaylists] = useState<readonly SmartPlaylist[]>([]);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);
  const [builderMode, setBuilderMode] = useState<SmartPlaylistBuilderMode>("closed");
  const [builderSeedDraft, setBuilderSeedDraft] = useState<CreateSmartPlaylistInput | null>(null);
  const [tracksState, setTracksState] = useState<SmartPlaylistTracksViewState>(
    EMPTY_SMART_PLAYLIST_TRACKS,
  );
  const [tracksRefreshNonce, setTracksRefreshNonce] = useState(0);
  const listReqVersionRef = useRef(0);

  const refreshList = useCallback((): void => {
    listReqVersionRef.current += 1;
    const reqVersion = listReqVersionRef.current;
    if (!isAuthenticated) {
      setSmartPlaylists([]);
      setSelectedPlaylistId(null);
      setBuilderMode("closed");
      setBuilderSeedDraft(null);
      setTracksState(EMPTY_SMART_PLAYLIST_TRACKS);
      return;
    }
    if (!isOnline) {
      return;
    }
    void apiClient
      .listSmartPlaylists()
      .then((items) => {
        if (listReqVersionRef.current === reqVersion) {
          setSmartPlaylists(items);
        }
      })
      .catch(() => {
        // Non-fatal when offline; previously loaded list stays visible.
      });
  }, [apiClient, isAuthenticated, isOnline]);

  useEffect(() => {
    refreshList();
  }, [refreshList]);

  const selectedPlaylist = useMemo(
    () => smartPlaylists.find((item) => item.id === selectedPlaylistId) ?? null,
    [selectedPlaylistId, smartPlaylists],
  );

  // Evaluate selected SmartPlaylist tracks (with automatic OfflineBundle fallback when offline).
  // biome-ignore lint/correctness/useExhaustiveDependencies: tracksRefreshNonce intentionally retriggers evaluation.
  useEffect(() => {
    if (!isAuthenticated || !isActiveSection || !selectedPlaylistId || builderMode !== "closed") {
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    const loadOfflineFallback = async (fallbackReason: string): Promise<void> => {
      const bundle = getBundleForSmartPlaylist(selectedPlaylistId);
      if (bundle) {
        const cachedTracks = await getBundleTracks(bundle.id);
        if (!cancelled) {
          setTracksState({
            tracks: cachedTracks,
            isLoading: false,
            isUsingOfflineCache: true,
            errorMessage: null,
          });
        }
        return;
      }
      if (!cancelled) {
        setTracksState({
          tracks: [],
          isLoading: false,
          isUsingOfflineCache: false,
          errorMessage: fallbackReason,
        });
      }
    };

    setTracksState((prev) => ({
      ...prev,
      isLoading: true,
      errorMessage: null,
    }));

    if (!isOnline) {
      void loadOfflineFallback(
        "Offline mode: this Smart Playlist has not been downloaded as an Offline Bundle.",
      );
      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    void apiClient
      .evaluateSmartPlaylistTracks(selectedPlaylistId, controller.signal)
      .then((result) => {
        if (!cancelled) {
          setTracksState({
            tracks: result.items,
            isLoading: false,
            isUsingOfflineCache: false,
            errorMessage: null,
          });
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || cancelled) {
          return;
        }
        const message =
          err instanceof Error ? err.message : "Failed to evaluate Smart Playlist tracks";
        void loadOfflineFallback(message);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    apiClient,
    builderMode,
    getBundleForSmartPlaylist,
    getBundleTracks,
    isActiveSection,
    isAuthenticated,
    isOnline,
    selectedPlaylistId,
    tracksRefreshNonce,
  ]);

  const selectPlaylist = useCallback((playlistId: string | null): void => {
    setBuilderMode("closed");
    setBuilderSeedDraft(null);
    setSelectedPlaylistId(playlistId);
  }, []);

  const openCreate = useCallback((seedDraft?: CreateSmartPlaylistInput): void => {
    setSelectedPlaylistId(null);
    setBuilderSeedDraft(seedDraft ?? null);
    setBuilderMode("create");
  }, []);

  const openEdit = useCallback((playlist: SmartPlaylist): void => {
    setSelectedPlaylistId(playlist.id);
    setBuilderSeedDraft(null);
    setBuilderMode("edit");
  }, []);

  const closeBuilder = useCallback((): void => {
    setBuilderMode("closed");
    setBuilderSeedDraft(null);
  }, []);

  const savePlaylist = useCallback(
    async (input: CreateSmartPlaylistInput, existingId: string | null): Promise<SmartPlaylist> => {
      const saved = existingId
        ? await apiClient.updateSmartPlaylist(existingId, input)
        : await apiClient.createSmartPlaylist(input);

      setSmartPlaylists((prev) => upsertSmartPlaylistInList(prev, saved));
      setSelectedPlaylistId(saved.id);
      setBuilderMode("closed");
      setBuilderSeedDraft(null);
      setTracksRefreshNonce((prev) => prev + 1);
      return saved;
    },
    [apiClient],
  );

  const deletePlaylist = useCallback(
    async (playlist: SmartPlaylist): Promise<void> => {
      await apiClient.deleteSmartPlaylist(playlist.id);
      setSmartPlaylists((prev) => prev.filter((item) => item.id !== playlist.id));
      if (selectedPlaylistId === playlist.id) {
        setSelectedPlaylistId(null);
        setBuilderMode("closed");
        setTracksState(EMPTY_SMART_PLAYLIST_TRACKS);
      }
    },
    [apiClient, selectedPlaylistId],
  );

  const triggerTracksRefresh = useCallback((): void => {
    setTracksRefreshNonce((prev) => prev + 1);
  }, []);

  const syncTrack = useCallback((updated: Track): void => {
    setTracksState((prev) => syncTrackInPlaylistTracksState(prev, updated));
  }, []);

  return useMemo(
    () => ({
      smartPlaylists,
      selectedPlaylistId,
      selectedPlaylist,
      builderMode,
      builderSeedDraft,
      tracksState,
      selectPlaylist,
      openCreate,
      openEdit,
      closeBuilder,
      savePlaylist,
      deletePlaylist,
      refreshList,
      triggerTracksRefresh,
      syncTrack,
    }),
    [
      builderMode,
      builderSeedDraft,
      closeBuilder,
      deletePlaylist,
      openCreate,
      openEdit,
      refreshList,
      savePlaylist,
      selectPlaylist,
      selectedPlaylist,
      selectedPlaylistId,
      smartPlaylists,
      syncTrack,
      tracksState,
      triggerTracksRefresh,
    ],
  );
}
