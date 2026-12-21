import {
  type AlbumListSortField,
  type AlbumSummary,
  type ArtistListSortField,
  type ArtistSummary,
  type SortDirection,
  type Track,
  extractPrimaryArtist,
} from "@hum/domain";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";
import {
  INITIAL_BROWSE_DETAIL_STATE,
  type LibraryBrowseMode,
  type SelectedAlbumTarget,
  albumsReducer,
  artistsReducer,
  browseDetailReducer,
  createInitialGridState,
} from "./library-browse-state";

export type { LibraryBrowseMode, SelectedAlbumTarget };

export type AlbumDetailSortMode = "canonical" | "title";

export interface UseLibraryBrowseOptions {
  readonly searchQuery: string;
  readonly enabled: boolean;
  readonly apiClient?: HumApiClient | undefined;
}

export interface LibraryBrowseController {
  readonly mode: LibraryBrowseMode;
  readonly albumSortBy: AlbumListSortField;
  readonly albumSortDirection: SortDirection;
  readonly artistSortBy: ArtistListSortField;
  readonly artistSortDirection: SortDirection;
  readonly albums: readonly AlbumSummary[];
  readonly albumsTotalCount: number;
  readonly albumsHasMore: boolean;
  readonly albumsLoading: boolean;
  readonly albumsLoadingMore: boolean;
  readonly albumsError: string | null;
  readonly artists: readonly ArtistSummary[];
  readonly artistsTotalCount: number;
  readonly artistsHasMore: boolean;
  readonly artistsLoading: boolean;
  readonly artistsLoadingMore: boolean;
  readonly artistsError: string | null;
  readonly selectedAlbum: SelectedAlbumTarget | null;
  readonly albumDetailSort: AlbumDetailSortMode;
  readonly selectedArtist: ArtistSummary | null;
  readonly detailTracks: readonly Track[];
  readonly artistAlbums: readonly AlbumSummary[];
  readonly detailLoading: boolean;
  readonly detailError: string | null;
  setMode(nextMode: LibraryBrowseMode): void;
  setAlbumSortBy(field: AlbumListSortField): void;
  toggleAlbumSortDirection(): void;
  setAlbumDetailSort(sort: AlbumDetailSortMode): void;
  setArtistSortBy(field: ArtistListSortField): void;
  toggleArtistSortDirection(): void;
  loadMoreAlbums(): void;
  loadMoreArtists(): void;
  openAlbum(album: AlbumSummary, returnToArtist?: ArtistSummary | null): void;
  openAlbumByKey(albumName: string, artist?: string | null): void;
  openArtist(artist: ArtistSummary): void;
  openArtistByName(artistName: string): void;
  closeDetail(): void;
  resetToRoot(): void;
  syncTrack(updated: Track): void;
  refresh(): void;
}

const BROWSE_PAGE_SIZE = 60;

export function useLibraryBrowse({
  searchQuery,
  enabled,
  apiClient = defaultApiClient,
}: UseLibraryBrowseOptions): LibraryBrowseController {
  const [mode, setModeState] = useState<LibraryBrowseMode>("albums");
  const [albumSortBy, setAlbumSortByState] = useState<AlbumListSortField>("album");
  const [albumSortDirection, setAlbumSortDirection] = useState<SortDirection>("asc");
  const [artistSortBy, setArtistSortByState] = useState<ArtistListSortField>("artist");
  const [artistSortDirection, setArtistSortDirection] = useState<SortDirection>("asc");
  const [selectedAlbum, setSelectedAlbum] = useState<SelectedAlbumTarget | null>(null);
  const [albumDetailSort, setAlbumDetailSortState] = useState<AlbumDetailSortMode>("canonical");
  const [selectedArtist, setSelectedArtist] = useState<ArtistSummary | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const [albumsState, dispatchAlbums] = useReducer(
    albumsReducer,
    undefined,
    createInitialGridState<AlbumSummary>,
  );
  const [artistsState, dispatchArtists] = useReducer(
    artistsReducer,
    undefined,
    createInitialGridState<ArtistSummary>,
  );
  const [detailState, dispatchDetail] = useReducer(
    browseDetailReducer,
    INITIAL_BROWSE_DETAIL_STATE,
  );

  const albumsLoadingMoreRef = useRef(false);
  const artistsLoadingMoreRef = useRef(false);
  const albumsCursorRef = useRef<string | null>(null);
  const artistsCursorRef = useRef<string | null>(null);

  albumsCursorRef.current = albumsState.nextCursor;
  artistsCursorRef.current = artistsState.nextCursor;

  const setMode = useCallback((nextMode: LibraryBrowseMode): void => {
    setModeState(nextMode);
    setSelectedAlbum(null);
    setSelectedArtist(null);
  }, []);

  const setAlbumSortBy = useCallback((field: AlbumListSortField): void => {
    setAlbumSortByState(field);
    setAlbumSortDirection(field === "year" || field === "recent" ? "desc" : "asc");
  }, []);

  const toggleAlbumSortDirection = useCallback((): void => {
    setAlbumSortDirection((prev) => (prev === "asc" ? "desc" : "asc"));
  }, []);

  const setArtistSortBy = useCallback((field: ArtistListSortField): void => {
    setArtistSortByState(field);
    setArtistSortDirection(field === "trackCount" ? "desc" : "asc");
  }, []);

  const toggleArtistSortDirection = useCallback((): void => {
    setArtistSortDirection((prev) => (prev === "asc" ? "desc" : "asc"));
  }, []);

  const setAlbumDetailSort = useCallback((nextSort: AlbumDetailSortMode): void => {
    setAlbumDetailSortState(nextSort);
  }, []);

  const openAlbum = useCallback(
    (album: AlbumSummary, returnToArtist: ArtistSummary | null = null): void => {
      setSelectedArtist(null);
      setAlbumDetailSortState("canonical");
      setSelectedAlbum({
        album: album.album,
        artist: returnToArtist ? returnToArtist.artist : null,
        summary: album,
        returnToArtist,
      });
    },
    [],
  );

  const openAlbumByKey = useCallback((albumName: string, artist: string | null = null): void => {
    const trimmed = albumName.trim();
    if (trimmed.length === 0) {
      return;
    }
    setModeState("albums");
    setSelectedArtist(null);
    setAlbumDetailSortState("canonical");
    setSelectedAlbum({
      album: trimmed,
      artist,
      summary: {
        album: trimmed,
        artist,
        artworkHash: null,
        year: null,
        trackCount: 0,
        totalDurationSeconds: 0,
      },
      returnToArtist: null,
    });
  }, []);

  const openArtist = useCallback((artist: ArtistSummary): void => {
    setSelectedAlbum(null);
    setSelectedArtist(artist);
  }, []);

  const openArtistByName = useCallback((artistName: string): void => {
    const trimmed = artistName.trim();
    if (trimmed.length === 0) {
      return;
    }
    const primaryArtist = extractPrimaryArtist(trimmed) || trimmed;
    setModeState("artists");
    setSelectedAlbum(null);
    setSelectedArtist({
      artist: primaryArtist,
      artworkHash: null,
      albumCount: 0,
      trackCount: 1,
      totalDurationSeconds: 0,
    });
  }, []);

  const closeDetail = useCallback((): void => {
    if (selectedAlbum?.returnToArtist) {
      const targetArtist = selectedAlbum.returnToArtist;
      setSelectedAlbum(null);
      setSelectedArtist(targetArtist);
      return;
    }
    setSelectedAlbum(null);
    setSelectedArtist(null);
  }, [selectedAlbum]);

  const resetToRoot = useCallback((): void => {
    setSelectedAlbum(null);
    setSelectedArtist(null);
  }, []);

  const syncTrack = useCallback((updated: Track): void => {
    dispatchDetail({ type: "syncTrack", track: updated });
  }, []);

  const refresh = useCallback((): void => {
    setRefreshNonce((prev) => prev + 1);
  }, []);

  // Load paginated Albums grid when Albums mode is active and no detail view is open.
  useEffect(() => {
    if (
      !enabled ||
      mode !== "albums" ||
      selectedAlbum !== null ||
      selectedArtist !== null ||
      refreshNonce < 0
    ) {
      return;
    }
    const controller = new AbortController();
    albumsLoadingMoreRef.current = false;
    dispatchAlbums({ type: "initialStart" });

    void apiClient
      .listAlbums(
        {
          q: searchQuery.trim() || undefined,
          sortBy: albumSortBy,
          sortDirection: albumSortDirection,
          limit: BROWSE_PAGE_SIZE,
        },
        controller.signal,
      )
      .then((page) => {
        if (controller.signal.aborted) {
          return;
        }
        dispatchAlbums({
          type: "initialSuccess",
          items: page.items,
          totalCount: page.totalCount,
          nextCursor: page.nextCursor,
        });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        dispatchAlbums({
          type: "initialError",
          message: err instanceof Error ? err.message : "Failed to load albums",
        });
      });

    return () => {
      controller.abort();
    };
  }, [
    albumSortBy,
    albumSortDirection,
    apiClient,
    enabled,
    mode,
    refreshNonce,
    searchQuery,
    selectedAlbum,
    selectedArtist,
  ]);

  // Load paginated Artists grid when Artists mode is active and no detail view is open.
  useEffect(() => {
    if (
      !enabled ||
      mode !== "artists" ||
      selectedAlbum !== null ||
      selectedArtist !== null ||
      refreshNonce < 0
    ) {
      return;
    }
    const controller = new AbortController();
    artistsLoadingMoreRef.current = false;
    dispatchArtists({ type: "initialStart" });

    void apiClient
      .listArtists(
        {
          q: searchQuery.trim() || undefined,
          sortBy: artistSortBy,
          sortDirection: artistSortDirection,
          limit: BROWSE_PAGE_SIZE,
        },
        controller.signal,
      )
      .then((page) => {
        if (controller.signal.aborted) {
          return;
        }
        dispatchArtists({
          type: "initialSuccess",
          items: page.items,
          totalCount: page.totalCount,
          nextCursor: page.nextCursor,
        });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        dispatchArtists({
          type: "initialError",
          message: err instanceof Error ? err.message : "Failed to load artists",
        });
      });

    return () => {
      controller.abort();
    };
  }, [
    apiClient,
    artistSortBy,
    artistSortDirection,
    enabled,
    mode,
    refreshNonce,
    searchQuery,
    selectedAlbum,
    selectedArtist,
  ]);

  // Load Album Detail tracks or Artist Detail albums + tracks.
  useEffect(() => {
    if (!enabled || refreshNonce < 0) {
      return;
    }
    if (selectedAlbum === null && selectedArtist === null) {
      dispatchDetail({ type: "reset" });
      return;
    }

    const controller = new AbortController();
    dispatchDetail({ type: "loadStart" });

    if (selectedAlbum !== null) {
      void apiClient
        .listTracks(
          {
            album: selectedAlbum.album,
            artist: selectedAlbum.artist ?? undefined,
            sortBy: albumDetailSort === "title" ? "title" : "trackNumber",
            sortDirection: "asc",
            limit: 200,
          },
          controller.signal,
        )
        .then((page) => {
          if (controller.signal.aborted) {
            return;
          }
          dispatchDetail({
            type: "loadSuccess",
            tracks: page.items,
            artistAlbums: [],
          });
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) {
            return;
          }
          dispatchDetail({
            type: "loadError",
            message: err instanceof Error ? err.message : "Failed to load album tracks",
          });
        });
    } else if (selectedArtist !== null) {
      void Promise.all([
        apiClient.listAlbums(
          {
            artist: selectedArtist.artist,
            sortBy: "year",
            sortDirection: "desc",
            limit: 100,
          },
          controller.signal,
        ),
        apiClient.listTracks(
          {
            artist: selectedArtist.artist,
            sortBy: "trackNumber",
            sortDirection: "asc",
            limit: 200,
          },
          controller.signal,
        ),
      ])
        .then(([albumsPage, tracksPage]) => {
          if (controller.signal.aborted) {
            return;
          }
          dispatchDetail({
            type: "loadSuccess",
            tracks: tracksPage.items,
            artistAlbums: albumsPage.items,
          });
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) {
            return;
          }
          dispatchDetail({
            type: "loadError",
            message: err instanceof Error ? err.message : "Failed to load artist details",
          });
        });
    }

    return () => {
      controller.abort();
    };
  }, [albumDetailSort, apiClient, enabled, refreshNonce, selectedAlbum, selectedArtist]);

  const loadMoreAlbums = useCallback((): void => {
    const cursor = albumsCursorRef.current;
    if (!enabled || !cursor || albumsLoadingMoreRef.current) {
      return;
    }
    albumsLoadingMoreRef.current = true;
    dispatchAlbums({ type: "loadMoreStart" });

    void apiClient
      .listAlbums({
        q: searchQuery.trim() || undefined,
        sortBy: albumSortBy,
        sortDirection: albumSortDirection,
        limit: BROWSE_PAGE_SIZE,
        cursor,
      })
      .then((page) => {
        albumsLoadingMoreRef.current = false;
        dispatchAlbums({
          type: "loadMoreSuccess",
          items: page.items,
          totalCount: page.totalCount,
          nextCursor: page.nextCursor,
        });
      })
      .catch((err: unknown) => {
        albumsLoadingMoreRef.current = false;
        dispatchAlbums({
          type: "loadMoreError",
          message: err instanceof Error ? err.message : "Failed to load more albums",
        });
      });
  }, [albumSortBy, albumSortDirection, apiClient, enabled, searchQuery]);

  const loadMoreArtists = useCallback((): void => {
    const cursor = artistsCursorRef.current;
    if (!enabled || !cursor || artistsLoadingMoreRef.current) {
      return;
    }
    artistsLoadingMoreRef.current = true;
    dispatchArtists({ type: "loadMoreStart" });

    void apiClient
      .listArtists({
        q: searchQuery.trim() || undefined,
        sortBy: artistSortBy,
        sortDirection: artistSortDirection,
        limit: BROWSE_PAGE_SIZE,
        cursor,
      })
      .then((page) => {
        artistsLoadingMoreRef.current = false;
        dispatchArtists({
          type: "loadMoreSuccess",
          items: page.items,
          totalCount: page.totalCount,
          nextCursor: page.nextCursor,
        });
      })
      .catch((err: unknown) => {
        artistsLoadingMoreRef.current = false;
        dispatchArtists({
          type: "loadMoreError",
          message: err instanceof Error ? err.message : "Failed to load more artists",
        });
      });
  }, [apiClient, artistSortBy, artistSortDirection, enabled, searchQuery]);

  const hydratedSelectedAlbum = useMemo<SelectedAlbumTarget | null>(() => {
    if (!selectedAlbum) {
      return null;
    }
    if ((selectedAlbum.summary?.trackCount ?? 0) > 0 || detailState.tracks.length === 0) {
      return selectedAlbum;
    }
    const firstTrack = detailState.tracks[0];
    const artworkHash =
      detailState.tracks.find((item) => item.artworkHash !== null)?.artworkHash ?? null;
    const totalDurationSeconds = detailState.tracks.reduce(
      (sum, item) => sum + (Number.isFinite(item.durationSeconds) ? item.durationSeconds : 0),
      0,
    );
    return {
      ...selectedAlbum,
      summary: {
        album: selectedAlbum.album,
        artist:
          selectedAlbum.artist ??
          firstTrack?.metadata.albumArtist ??
          firstTrack?.metadata.artist ??
          null,
        artworkHash,
        year: firstTrack?.metadata.year ?? null,
        trackCount: detailState.tracks.length,
        totalDurationSeconds,
      },
    };
  }, [detailState.tracks, selectedAlbum]);

  return useMemo(
    (): LibraryBrowseController => ({
      mode,
      albumSortBy,
      albumSortDirection,
      artistSortBy,
      artistSortDirection,
      albums: albumsState.items,
      albumsTotalCount: albumsState.totalCount,
      albumsHasMore: albumsState.nextCursor !== null,
      albumsLoading: albumsState.isInitialLoading,
      albumsLoadingMore: albumsState.isLoadingMore,
      albumsError: albumsState.errorMessage,
      artists: artistsState.items,
      artistsTotalCount: artistsState.totalCount,
      artistsHasMore: artistsState.nextCursor !== null,
      artistsLoading: artistsState.isInitialLoading,
      artistsLoadingMore: artistsState.isLoadingMore,
      artistsError: artistsState.errorMessage,
      selectedAlbum: hydratedSelectedAlbum,
      albumDetailSort,
      selectedArtist,
      detailTracks: detailState.tracks,
      artistAlbums: detailState.artistAlbums,
      detailLoading: detailState.isLoading,
      detailError: detailState.errorMessage,
      setMode,
      setAlbumSortBy,
      toggleAlbumSortDirection,
      setAlbumDetailSort,
      setArtistSortBy,
      toggleArtistSortDirection,
      loadMoreAlbums,
      loadMoreArtists,
      openAlbum,
      openAlbumByKey,
      openArtist,
      openArtistByName,
      closeDetail,
      resetToRoot,
      syncTrack,
      refresh,
    }),
    [
      albumDetailSort,
      albumSortBy,
      albumSortDirection,
      albumsState.errorMessage,
      albumsState.isInitialLoading,
      albumsState.isLoadingMore,
      albumsState.items,
      albumsState.nextCursor,
      albumsState.totalCount,
      artistSortBy,
      artistSortDirection,
      artistsState.errorMessage,
      artistsState.isInitialLoading,
      artistsState.isLoadingMore,
      artistsState.items,
      artistsState.nextCursor,
      artistsState.totalCount,
      closeDetail,
      detailState.artistAlbums,
      detailState.errorMessage,
      detailState.isLoading,
      detailState.tracks,
      hydratedSelectedAlbum,
      loadMoreAlbums,
      loadMoreArtists,
      mode,
      openAlbum,
      openAlbumByKey,
      openArtist,
      openArtistByName,
      refresh,
      resetToRoot,
      selectedArtist,
      setAlbumDetailSort,
      setAlbumSortBy,
      setArtistSortBy,
      setMode,
      syncTrack,
      toggleAlbumSortDirection,
      toggleArtistSortDirection,
    ],
  );
}
