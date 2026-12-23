import type { Preference, SortDirection, Track, TrackListSortField } from "@hum/domain";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";

export interface TrackQueryFilter {
  readonly searchQuery: string;
  readonly preference?: Preference | undefined;
  readonly tag?: string | undefined;
  readonly sortBy: TrackListSortField;
  readonly sortDirection: SortDirection;
}

export interface PaginatedTracksSnapshot {
  readonly tracks: readonly Track[];
  readonly totalCount: number;
  readonly nextCursor: string | null;
  readonly isInitialLoading: boolean;
  readonly isLoadingMore: boolean;
  readonly errorMessage: string | null;
}

export type PaginatedTracksAction =
  | { readonly type: "reset" }
  | { readonly type: "initialLoadStart" }
  | {
      readonly type: "initialLoadSuccess";
      readonly items: readonly Track[];
      readonly totalCount: number;
      readonly nextCursor: string | null;
    }
  | { readonly type: "initialLoadError"; readonly message: string }
  | { readonly type: "loadMoreStart" }
  | {
      readonly type: "loadMoreSuccess";
      readonly items: readonly Track[];
      readonly totalCount: number;
      readonly nextCursor: string | null;
    }
  | { readonly type: "loadMoreError"; readonly message: string }
  | {
      readonly type: "replaceTrack";
      readonly track: Track;
      readonly preference: Preference | undefined;
      readonly tag: string | undefined;
    }
  | {
      readonly type: "prependTrack";
      readonly track: Track;
      readonly preference: Preference | undefined;
      readonly tag: string | undefined;
      readonly searchQuery: string;
    };

export const INITIAL_PAGINATED_TRACKS_SNAPSHOT: PaginatedTracksSnapshot = {
  tracks: [],
  totalCount: 0,
  nextCursor: null,
  isInitialLoading: false,
  isLoadingMore: false,
  errorMessage: null,
};

export function paginatedTracksReducer(
  state: PaginatedTracksSnapshot,
  action: PaginatedTracksAction,
): PaginatedTracksSnapshot {
  switch (action.type) {
    case "reset":
      return INITIAL_PAGINATED_TRACKS_SNAPSHOT;
    case "initialLoadStart":
      return {
        ...state,
        isInitialLoading: true,
        isLoadingMore: false,
        errorMessage: null,
      };
    case "initialLoadSuccess":
      return {
        tracks: action.items,
        totalCount: action.totalCount,
        nextCursor: action.nextCursor,
        isInitialLoading: false,
        isLoadingMore: false,
        errorMessage: null,
      };
    case "initialLoadError":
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
      const seen = new Set(state.tracks.map((track) => track.id));
      const appended = action.items.filter((track) => !seen.has(track.id));
      return {
        ...state,
        tracks: [...state.tracks, ...appended],
        totalCount: action.totalCount,
        nextCursor: action.nextCursor,
        isLoadingMore: false,
      };
    }
    case "loadMoreError":
      return {
        ...state,
        isLoadingMore: false,
        errorMessage: action.message,
      };
    case "replaceTrack": {
      const matchesPreference =
        action.preference === undefined || action.track.preference === action.preference;
      const matchesTag = action.tag === undefined || action.track.tags.includes(action.tag);

      if (!matchesPreference || !matchesTag) {
        const existed = state.tracks.some((track) => track.id === action.track.id);
        if (!existed) {
          return state;
        }
        return {
          ...state,
          tracks: state.tracks.filter((track) => track.id !== action.track.id),
          totalCount: Math.max(0, state.totalCount - 1),
        };
      }

      return {
        ...state,
        tracks: state.tracks.map((track) => (track.id === action.track.id ? action.track : track)),
      };
    }
    case "prependTrack": {
      const matchesPreference =
        action.preference === undefined || action.track.preference === action.preference;
      const matchesTag = action.tag === undefined || action.track.tags.includes(action.tag);
      if (!matchesPreference || !matchesTag || action.searchQuery.trim().length > 0) {
        return state;
      }

      if (state.tracks.some((track) => track.id === action.track.id)) {
        return {
          ...state,
          tracks: state.tracks.map((track) =>
            track.id === action.track.id ? action.track : track,
          ),
        };
      }

      return {
        ...state,
        tracks: [action.track, ...state.tracks],
        totalCount: state.totalCount + 1,
      };
    }
  }
}

export interface PaginatedTracksState {
  readonly tracks: readonly Track[];
  readonly totalCount: number;
  readonly hasMore: boolean;
  readonly isInitialLoading: boolean;
  readonly isLoadingMore: boolean;
  readonly errorMessage: string | null;
  loadMore(): void;
  refresh(): void;
  replaceTrack(updated: Track): void;
  prependTrack(created: Track): void;
}

const PAGE_LIMIT = 100;

export function usePaginatedTracks(
  filter: TrackQueryFilter,
  enabled: boolean,
  apiClient: HumApiClient = defaultApiClient,
): PaginatedTracksState {
  const [state, dispatch] = useReducer(paginatedTracksReducer, INITIAL_PAGINATED_TRACKS_SNAPSHOT);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const loadingMoreRef = useRef(false);
  const queryVersionRef = useRef(0);

  const { searchQuery, preference, tag, sortBy, sortDirection } = filter;

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshNonce intentionally triggers a reload.
  useEffect(() => {
    if (!enabled) {
      queryVersionRef.current += 1;
      loadingMoreRef.current = false;
      dispatch({ type: "reset" });
      return;
    }

    const controller = new AbortController();
    const version = queryVersionRef.current + 1;
    queryVersionRef.current = version;
    loadingMoreRef.current = false;

    dispatch({ type: "initialLoadStart" });

    void apiClient
      .listTracks(
        {
          q: searchQuery.trim().length > 0 ? searchQuery.trim() : undefined,
          preference,
          tag,
          sortBy,
          sortDirection,
          limit: PAGE_LIMIT,
        },
        controller.signal,
      )
      .then((page) => {
        if (controller.signal.aborted || queryVersionRef.current !== version) {
          return;
        }
        dispatch({
          type: "initialLoadSuccess",
          items: page.items,
          totalCount: page.totalCount,
          nextCursor: page.nextCursor,
        });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || queryVersionRef.current !== version) {
          return;
        }
        dispatch({
          type: "initialLoadError",
          message: err instanceof Error ? err.message : "Failed to load tracks",
        });
      });

    return () => {
      controller.abort();
    };
  }, [apiClient, enabled, preference, refreshNonce, searchQuery, sortBy, sortDirection, tag]);

  const loadMore = useCallback((): void => {
    if (!enabled || !state.nextCursor || loadingMoreRef.current || state.isInitialLoading) {
      return;
    }

    loadingMoreRef.current = true;
    const version = queryVersionRef.current;
    dispatch({ type: "loadMoreStart" });

    void apiClient
      .listTracks({
        q: searchQuery.trim().length > 0 ? searchQuery.trim() : undefined,
        preference,
        tag,
        sortBy,
        sortDirection,
        limit: PAGE_LIMIT,
        cursor: state.nextCursor,
      })
      .then((page) => {
        if (queryVersionRef.current !== version) {
          return;
        }
        loadingMoreRef.current = false;
        dispatch({
          type: "loadMoreSuccess",
          items: page.items,
          totalCount: page.totalCount,
          nextCursor: page.nextCursor,
        });
      })
      .catch((err: unknown) => {
        if (queryVersionRef.current !== version) {
          return;
        }
        loadingMoreRef.current = false;
        dispatch({
          type: "loadMoreError",
          message: err instanceof Error ? err.message : "Failed to load more tracks",
        });
      });
  }, [
    apiClient,
    enabled,
    preference,
    searchQuery,
    sortBy,
    sortDirection,
    state.isInitialLoading,
    state.nextCursor,
    tag,
  ]);

  const refresh = useCallback((): void => {
    setRefreshNonce((prev) => prev + 1);
  }, []);

  const replaceTrack = useCallback(
    (updated: Track): void => {
      dispatch({ type: "replaceTrack", track: updated, preference, tag });
    },
    [preference, tag],
  );

  const prependTrack = useCallback(
    (created: Track): void => {
      dispatch({ type: "prependTrack", track: created, preference, tag, searchQuery });
    },
    [preference, searchQuery, tag],
  );

  return useMemo(
    () => ({
      tracks: state.tracks,
      totalCount: state.totalCount,
      hasMore: state.nextCursor !== null,
      isInitialLoading: state.isInitialLoading,
      isLoadingMore: state.isLoadingMore,
      errorMessage: state.errorMessage,
      loadMore,
      refresh,
      replaceTrack,
      prependTrack,
    }),
    [
      loadMore,
      prependTrack,
      refresh,
      replaceTrack,
      state.errorMessage,
      state.isInitialLoading,
      state.isLoadingMore,
      state.nextCursor,
      state.totalCount,
      state.tracks,
    ],
  );
}
