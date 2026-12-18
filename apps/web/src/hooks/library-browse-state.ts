import type { AlbumSummary, ArtistSummary, Track } from "@hum/domain";

export type LibraryBrowseMode = "tracks" | "albums" | "artists";

export interface SelectedAlbumTarget {
  readonly album: string;
  readonly artist: string | null;
  readonly summary: AlbumSummary | null;
  /** Optional artist to return to when user navigated from Artist Detail -> Album Detail. */
  readonly returnToArtist: ArtistSummary | null;
}

export interface PaginatedGridState<T> {
  readonly items: readonly T[];
  readonly totalCount: number;
  readonly nextCursor: string | null;
  readonly isInitialLoading: boolean;
  readonly isLoadingMore: boolean;
  readonly errorMessage: string | null;
}

export type PaginatedGridAction<T> =
  | { readonly type: "initialStart" }
  | {
      readonly type: "initialSuccess";
      readonly items: readonly T[];
      readonly totalCount: number;
      readonly nextCursor: string | null;
    }
  | { readonly type: "initialError"; readonly message: string }
  | { readonly type: "loadMoreStart" }
  | {
      readonly type: "loadMoreSuccess";
      readonly items: readonly T[];
      readonly totalCount: number;
      readonly nextCursor: string | null;
    }
  | { readonly type: "loadMoreError"; readonly message: string };

export function createInitialGridState<T>(): PaginatedGridState<T> {
  return {
    items: [],
    totalCount: 0,
    nextCursor: null,
    isInitialLoading: false,
    isLoadingMore: false,
    errorMessage: null,
  };
}

function reducePaginatedGrid<T>(
  state: PaginatedGridState<T>,
  action: PaginatedGridAction<T>,
  keyFn: (item: T) => string,
): PaginatedGridState<T> {
  switch (action.type) {
    case "initialStart":
      return {
        ...state,
        isInitialLoading: true,
        isLoadingMore: false,
        errorMessage: null,
      };
    case "initialSuccess":
      return {
        items: action.items,
        totalCount: action.totalCount,
        nextCursor: action.nextCursor,
        isInitialLoading: false,
        isLoadingMore: false,
        errorMessage: null,
      };
    case "initialError":
      return {
        ...state,
        isInitialLoading: false,
        errorMessage: action.message,
      };
    case "loadMoreStart":
      return {
        ...state,
        isLoadingMore: true,
      };
    case "loadMoreSuccess": {
      const seen = new Set(state.items.map(keyFn));
      const appended = action.items.filter((item) => !seen.has(keyFn(item)));
      return {
        items: [...state.items, ...appended],
        totalCount: action.totalCount,
        nextCursor: action.nextCursor,
        isInitialLoading: false,
        isLoadingMore: false,
        errorMessage: null,
      };
    }
    case "loadMoreError":
      return {
        ...state,
        isLoadingMore: false,
        errorMessage: action.message,
      };
  }
}

export function albumsReducer(
  state: PaginatedGridState<AlbumSummary>,
  action: PaginatedGridAction<AlbumSummary>,
): PaginatedGridState<AlbumSummary> {
  return reducePaginatedGrid(state, action, (item) => item.album);
}

export function artistsReducer(
  state: PaginatedGridState<ArtistSummary>,
  action: PaginatedGridAction<ArtistSummary>,
): PaginatedGridState<ArtistSummary> {
  return reducePaginatedGrid(state, action, (item) => item.artist);
}

export interface BrowseDetailState {
  readonly tracks: readonly Track[];
  readonly artistAlbums: readonly AlbumSummary[];
  readonly isLoading: boolean;
  readonly errorMessage: string | null;
}

export type BrowseDetailAction =
  | { readonly type: "loadStart" }
  | {
      readonly type: "loadSuccess";
      readonly tracks: readonly Track[];
      readonly artistAlbums: readonly AlbumSummary[];
    }
  | { readonly type: "loadError"; readonly message: string }
  | { readonly type: "syncTrack"; readonly track: Track }
  | { readonly type: "reset" };

export const INITIAL_BROWSE_DETAIL_STATE: BrowseDetailState = {
  tracks: [],
  artistAlbums: [],
  isLoading: false,
  errorMessage: null,
};

export function browseDetailReducer(
  state: BrowseDetailState,
  action: BrowseDetailAction,
): BrowseDetailState {
  switch (action.type) {
    case "loadStart":
      return {
        ...state,
        isLoading: true,
        errorMessage: null,
      };
    case "loadSuccess":
      return {
        tracks: action.tracks,
        artistAlbums: action.artistAlbums,
        isLoading: false,
        errorMessage: null,
      };
    case "loadError":
      return {
        ...state,
        isLoading: false,
        errorMessage: action.message,
      };
    case "syncTrack":
      return {
        ...state,
        tracks: state.tracks.map((track) => (track.id === action.track.id ? action.track : track)),
      };
    case "reset":
      return INITIAL_BROWSE_DETAIL_STATE;
  }
}
