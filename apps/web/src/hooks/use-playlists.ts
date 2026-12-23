import type {
  AddPlaylistTracksResult,
  CreatePlaylistInput,
  OfflineBundle,
  PlaylistSummary,
  Track,
  UpdatePlaylistInput,
} from "@hum/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type AddPlaylistTracksResponse, type HumApiClient, defaultApiClient } from "../api/client";

export interface ManualPlaylistTracksViewState {
  readonly tracks: readonly Track[];
  readonly isLoading: boolean;
  readonly isUsingOfflineCache: boolean;
  readonly errorMessage: string | null;
}

export const EMPTY_MANUAL_PLAYLIST_TRACKS: ManualPlaylistTracksViewState = {
  tracks: [],
  isLoading: false,
  isUsingOfflineCache: false,
  errorMessage: null,
};

export interface AddTrackFeedbackState {
  readonly status: "added" | "duplicate";
  readonly message: string;
}

export function classifyAddTrackOutcome(
  result: AddPlaylistTracksResult,
  trackId: string,
): AddTrackFeedbackState {
  if (result.addedCount > 0) {
    return { status: "added", message: "Added" };
  }
  if (result.skippedDuplicateIds.includes(trackId)) {
    return { status: "duplicate", message: "Already in playlist" };
  }
  return { status: "duplicate", message: "Already in playlist" };
}

export function upsertPlaylistInList(
  playlists: readonly PlaylistSummary[],
  saved: PlaylistSummary,
): readonly PlaylistSummary[] {
  const without = playlists.filter((item) => item.id !== saved.id);
  return [saved, ...without];
}

export function reorderTracksInList(
  tracks: readonly Track[],
  fromIndex: number,
  toIndex: number,
): readonly Track[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= tracks.length ||
    toIndex >= tracks.length
  ) {
    return tracks;
  }
  const next = [...tracks];
  const [moved] = next.splice(fromIndex, 1);
  if (!moved) {
    return tracks;
  }
  next.splice(toIndex, 0, moved);
  return next;
}

export function syncTrackInManualPlaylistState(
  state: ManualPlaylistTracksViewState,
  updated: Track,
): ManualPlaylistTracksViewState {
  if (!state.tracks.some((item) => item.id === updated.id)) {
    return state;
  }
  return {
    ...state,
    tracks: state.tracks.map((item) => (item.id === updated.id ? updated : item)),
  };
}

export interface UsePlaylistsOptions {
  readonly apiClient?: HumApiClient | undefined;
  readonly isAuthenticated: boolean;
  readonly isOnline: boolean;
  readonly isActiveSection: boolean;
  readonly getBundleForPlaylist: (playlistId: string) => OfflineBundle | null;
  readonly getBundleTracks: (bundleId: string) => Promise<readonly Track[]>;
}

export interface PlaylistsController {
  readonly playlists: readonly PlaylistSummary[];
  readonly selectedPlaylistId: string | null;
  readonly selectedPlaylist: PlaylistSummary | null;
  readonly tracksState: ManualPlaylistTracksViewState;
  selectPlaylist(playlistId: string | null): void;
  createPlaylist(input: CreatePlaylistInput, coverFile?: File | null): Promise<PlaylistSummary>;
  updatePlaylist(
    id: string,
    patch: UpdatePlaylistInput,
    coverFile?: File | null,
  ): Promise<PlaylistSummary>;
  deletePlaylist(playlist: PlaylistSummary): Promise<void>;
  addTracksToPlaylist(
    playlistId: string,
    trackIds: readonly string[],
  ): Promise<AddPlaylistTracksResponse>;
  removeTrackFromPlaylist(playlistId: string, trackId: string): Promise<void>;
  reorderPlaylistTracks(playlistId: string, fromIndex: number, toIndex: number): Promise<void>;
  refreshList(): void;
  triggerTracksRefresh(): void;
  syncTrack(updated: Track): void;
}

export function usePlaylists(options: UsePlaylistsOptions): PlaylistsController {
  const apiClient = options.apiClient ?? defaultApiClient;
  const { isAuthenticated, isOnline, isActiveSection, getBundleForPlaylist, getBundleTracks } =
    options;

  const [playlists, setPlaylists] = useState<readonly PlaylistSummary[]>([]);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);
  const [tracksState, setTracksState] = useState<ManualPlaylistTracksViewState>(
    EMPTY_MANUAL_PLAYLIST_TRACKS,
  );
  const [tracksRefreshNonce, setTracksRefreshNonce] = useState(0);
  const listReqVersionRef = useRef(0);

  const refreshList = useCallback((): void => {
    listReqVersionRef.current += 1;
    const reqVersion = listReqVersionRef.current;
    if (!isAuthenticated) {
      setPlaylists([]);
      setSelectedPlaylistId(null);
      setTracksState(EMPTY_MANUAL_PLAYLIST_TRACKS);
      return;
    }
    if (!isOnline) {
      return;
    }
    void apiClient
      .listPlaylists()
      .then((items) => {
        if (listReqVersionRef.current === reqVersion) {
          setPlaylists(items);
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
    () => playlists.find((item) => item.id === selectedPlaylistId) ?? null,
    [playlists, selectedPlaylistId],
  );

  // Load selected manual Playlist tracks (with automatic OfflineBundle fallback when offline).
  // biome-ignore lint/correctness/useExhaustiveDependencies: tracksRefreshNonce intentionally retriggers load.
  useEffect(() => {
    if (!isAuthenticated || !isActiveSection || !selectedPlaylistId) {
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    const loadOfflineFallback = async (fallbackReason: string): Promise<void> => {
      const bundle = getBundleForPlaylist(selectedPlaylistId);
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
        "Offline mode: this Playlist has not been downloaded as an Offline Bundle.",
      );
      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    void apiClient
      .getPlaylist(selectedPlaylistId, controller.signal)
      .then((detail) => {
        if (!cancelled) {
          setPlaylists((prev) =>
            prev.some((item) => item.id === detail.playlist.id)
              ? prev.map((item) => (item.id === detail.playlist.id ? detail.playlist : item))
              : [detail.playlist, ...prev],
          );
          setTracksState({
            tracks: detail.items,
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
        const message = err instanceof Error ? err.message : "Failed to load Playlist tracks";
        void loadOfflineFallback(message);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    apiClient,
    getBundleForPlaylist,
    getBundleTracks,
    isActiveSection,
    isAuthenticated,
    isOnline,
    selectedPlaylistId,
    tracksRefreshNonce,
  ]);

  const selectPlaylist = useCallback((playlistId: string | null): void => {
    setSelectedPlaylistId(playlistId);
  }, []);

  const createPlaylist = useCallback(
    async (input: CreatePlaylistInput, coverFile?: File | null): Promise<PlaylistSummary> => {
      let created = await apiClient.createPlaylist(input);
      if (coverFile) {
        created = await apiClient.uploadPlaylistCover(created.id, coverFile);
      }
      setPlaylists((prev) => upsertPlaylistInList(prev, created));
      return created;
    },
    [apiClient],
  );

  const updatePlaylist = useCallback(
    async (
      id: string,
      patch: UpdatePlaylistInput,
      coverFile?: File | null,
    ): Promise<PlaylistSummary> => {
      let updated: PlaylistSummary | null = null;
      if (Object.keys(patch).length > 0) {
        updated = await apiClient.updatePlaylist(id, patch);
      }
      if (coverFile) {
        updated = await apiClient.uploadPlaylistCover(id, coverFile);
      }
      if (!updated) {
        const detail = await apiClient.getPlaylist(id);
        updated = detail.playlist;
      }
      const saved = updated;
      setPlaylists((prev) => upsertPlaylistInList(prev, saved));
      return saved;
    },
    [apiClient],
  );

  const deletePlaylist = useCallback(
    async (playlist: PlaylistSummary): Promise<void> => {
      await apiClient.deletePlaylist(playlist.id);
      setPlaylists((prev) => prev.filter((item) => item.id !== playlist.id));
      if (selectedPlaylistId === playlist.id) {
        setSelectedPlaylistId(null);
        setTracksState(EMPTY_MANUAL_PLAYLIST_TRACKS);
      }
    },
    [apiClient, selectedPlaylistId],
  );

  const addTracksToPlaylist = useCallback(
    async (playlistId: string, trackIds: readonly string[]): Promise<AddPlaylistTracksResponse> => {
      const response = await apiClient.addPlaylistTracks(playlistId, trackIds);
      setPlaylists((prev) => upsertPlaylistInList(prev, response.playlist));
      if (selectedPlaylistId === playlistId && response.addedCount > 0) {
        setTracksRefreshNonce((prev) => prev + 1);
      }
      return response;
    },
    [apiClient, selectedPlaylistId],
  );

  const removeTrackFromPlaylist = useCallback(
    async (playlistId: string, trackId: string): Promise<void> => {
      const updated = await apiClient.removePlaylistTrack(playlistId, trackId);
      setPlaylists((prev) => upsertPlaylistInList(prev, updated));
      if (selectedPlaylistId === playlistId) {
        setTracksState((prev) => ({
          ...prev,
          tracks: prev.tracks.filter((track) => track.id !== trackId),
        }));
      }
    },
    [apiClient, selectedPlaylistId],
  );

  const reorderPlaylistTracks = useCallback(
    async (playlistId: string, fromIndex: number, toIndex: number): Promise<void> => {
      if (fromIndex === toIndex) {
        return;
      }
      const previousTracks = tracksState.tracks;
      const reordered = reorderTracksInList(previousTracks, fromIndex, toIndex);
      if (reordered === previousTracks) {
        return;
      }

      setTracksState((prev) => ({ ...prev, tracks: reordered, errorMessage: null }));
      try {
        const detail = await apiClient.reorderPlaylistTracks(
          playlistId,
          reordered.map((track) => track.id),
        );
        setPlaylists((prev) => upsertPlaylistInList(prev, detail.playlist));
        setTracksState({
          tracks: detail.items,
          isLoading: false,
          isUsingOfflineCache: false,
          errorMessage: null,
        });
      } catch (err: unknown) {
        setTracksState({
          tracks: previousTracks,
          isLoading: false,
          isUsingOfflineCache: false,
          errorMessage: err instanceof Error ? err.message : "Failed to reorder Playlist tracks",
        });
      }
    },
    [apiClient, tracksState.tracks],
  );

  const triggerTracksRefresh = useCallback((): void => {
    setTracksRefreshNonce((prev) => prev + 1);
  }, []);

  const syncTrack = useCallback((updated: Track): void => {
    setTracksState((prev) => syncTrackInManualPlaylistState(prev, updated));
  }, []);

  return useMemo(
    () => ({
      playlists,
      selectedPlaylistId,
      selectedPlaylist,
      tracksState,
      selectPlaylist,
      createPlaylist,
      updatePlaylist,
      deletePlaylist,
      addTracksToPlaylist,
      removeTrackFromPlaylist,
      reorderPlaylistTracks,
      refreshList,
      triggerTracksRefresh,
      syncTrack,
    }),
    [
      addTracksToPlaylist,
      createPlaylist,
      deletePlaylist,
      playlists,
      refreshList,
      removeTrackFromPlaylist,
      reorderPlaylistTracks,
      selectPlaylist,
      selectedPlaylist,
      selectedPlaylistId,
      syncTrack,
      tracksState,
      triggerTracksRefresh,
      updatePlaylist,
    ],
  );
}
