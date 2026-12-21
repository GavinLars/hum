import type { AlbumSummary, ArtistTopTrackItem, ArtistTopTracksOrigin, Track } from "@hum/domain";
import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";

export interface UseArtistTopTracksOptions {
  readonly artistName: string | null;
  readonly enabled: boolean;
  readonly limit?: number | undefined;
  readonly apiClient?: HumApiClient | undefined;
}

export interface ArtistTopTracksController {
  readonly artist: string | null;
  readonly origin: ArtistTopTracksOrigin | null;
  readonly cached: boolean;
  readonly fetchedAt: string | null;
  readonly items: readonly ArtistTopTrackItem[];
  readonly totalMatched: number;
  readonly appearsOn: readonly AlbumSummary[];
  readonly isLoading: boolean;
  readonly isRefreshing: boolean;
  readonly errorMessage: string | null;
  refresh(): void;
  syncTrack(updated: Track): void;
}

interface TopTracksState {
  readonly artist: string | null;
  readonly origin: ArtistTopTracksOrigin | null;
  readonly cached: boolean;
  readonly fetchedAt: string | null;
  readonly items: readonly ArtistTopTrackItem[];
  readonly totalMatched: number;
  readonly appearsOn: readonly AlbumSummary[];
  readonly isLoading: boolean;
  readonly isRefreshing: boolean;
  readonly errorMessage: string | null;
}

const INITIAL_STATE: TopTracksState = {
  artist: null,
  origin: null,
  cached: false,
  fetchedAt: null,
  items: [],
  totalMatched: 0,
  appearsOn: [],
  isLoading: false,
  isRefreshing: false,
  errorMessage: null,
};

type TopTracksAction =
  | { readonly type: "reset" }
  | { readonly type: "loadStart"; readonly artist: string; readonly refreshing: boolean }
  | {
      readonly type: "loadSuccess";
      readonly artist: string;
      readonly origin: ArtistTopTracksOrigin;
      readonly cached: boolean;
      readonly fetchedAt: string | null;
      readonly items: readonly ArtistTopTrackItem[];
      readonly totalMatched: number;
      readonly appearsOn: readonly AlbumSummary[];
    }
  | { readonly type: "loadError"; readonly message: string }
  | { readonly type: "syncTrack"; readonly track: Track };

function topTracksReducer(state: TopTracksState, action: TopTracksAction): TopTracksState {
  switch (action.type) {
    case "reset":
      return INITIAL_STATE;
    case "loadStart":
      return {
        ...state,
        artist: action.artist,
        items: action.refreshing && state.artist === action.artist ? state.items : [],
        appearsOn: action.refreshing && state.artist === action.artist ? state.appearsOn : [],
        isLoading: !action.refreshing,
        isRefreshing: action.refreshing,
        errorMessage: null,
      };
    case "loadSuccess":
      return {
        artist: action.artist,
        origin: action.origin,
        cached: action.cached,
        fetchedAt: action.fetchedAt,
        items: action.items,
        totalMatched: action.totalMatched,
        appearsOn: action.appearsOn,
        isLoading: false,
        isRefreshing: false,
        errorMessage: null,
      };
    case "loadError":
      return {
        ...state,
        isLoading: false,
        isRefreshing: false,
        errorMessage: action.message,
      };
    case "syncTrack":
      return {
        ...state,
        items: state.items.map((item) =>
          item.track.id === action.track.id ? { ...item, track: action.track } : item,
        ),
      };
  }
}

export function useArtistTopTracks({
  artistName,
  enabled,
  limit = 20,
  apiClient = defaultApiClient,
}: UseArtistTopTracksOptions): ArtistTopTracksController {
  const [state, dispatch] = useReducer(topTracksReducer, INITIAL_STATE);
  const refreshCountRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);

  const runFetch = useCallback(
    (targetArtist: string, forceRefresh: boolean): AbortController => {
      activeAbortRef.current?.abort();
      const controller = new AbortController();
      activeAbortRef.current = controller;

      dispatch({ type: "loadStart", artist: targetArtist, refreshing: forceRefresh });

      void apiClient
        .getArtistTopTracks(
          {
            artist: targetArtist,
            limit,
            refresh: forceRefresh ? true : undefined,
          },
          controller.signal,
        )
        .then((res) => {
          if (controller.signal.aborted) {
            return;
          }
          dispatch({
            type: "loadSuccess",
            artist: res.artist,
            origin: res.origin,
            cached: res.cached,
            fetchedAt: res.fetchedAt,
            items: res.items,
            totalMatched: res.totalMatched,
            appearsOn: res.appearsOn,
          });
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) {
            return;
          }
          dispatch({
            type: "loadError",
            message: err instanceof Error ? err.message : "Failed to load top tracks",
          });
        });

      return controller;
    },
    [apiClient, limit],
  );

  useEffect(() => {
    const trimmed = artistName?.trim() ?? "";
    if (!enabled || trimmed.length === 0) {
      activeAbortRef.current?.abort();
      activeAbortRef.current = null;
      dispatch({ type: "reset" });
      return;
    }

    const controller = runFetch(trimmed, false);
    return () => {
      controller.abort();
    };
  }, [artistName, enabled, runFetch]);

  const refresh = useCallback((): void => {
    const trimmed = artistName?.trim() ?? "";
    if (!enabled || trimmed.length === 0) {
      return;
    }
    refreshCountRef.current += 1;
    runFetch(trimmed, true);
  }, [artistName, enabled, runFetch]);

  const syncTrack = useCallback((updated: Track): void => {
    dispatch({ type: "syncTrack", track: updated });
  }, []);

  return useMemo(
    (): ArtistTopTracksController => ({
      artist: state.artist,
      origin: state.origin,
      cached: state.cached,
      fetchedAt: state.fetchedAt,
      items: state.items,
      totalMatched: state.totalMatched,
      appearsOn: state.appearsOn,
      isLoading: state.isLoading,
      isRefreshing: state.isRefreshing,
      errorMessage: state.errorMessage,
      refresh,
      syncTrack,
    }),
    [
      refresh,
      state.appearsOn,
      state.artist,
      state.cached,
      state.errorMessage,
      state.fetchedAt,
      state.isLoading,
      state.isRefreshing,
      state.items,
      state.origin,
      state.totalMatched,
      syncTrack,
    ],
  );
}
