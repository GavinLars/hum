import type { Preference, SortDirection, Track } from "@hum/domain";
import { useCallback, useEffect, useRef, useState } from "react";
import { type HumApiClient, type TrackSortField, defaultApiClient } from "../api/client";

export interface TrackQueryFilter {
  readonly searchQuery: string;
  readonly preference?: Preference | undefined;
  readonly tag?: string | undefined;
  readonly sortBy: TrackSortField;
  readonly sortDirection: SortDirection;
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
  const [tracks, setTracks] = useState<readonly Track[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [isInitialLoading, setIsInitialLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const loadingMoreRef = useRef(false);
  const queryVersionRef = useRef(0);

  const { searchQuery, preference, tag, sortBy, sortDirection } = filter;

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshNonce intentionally triggers a reload.
  useEffect(() => {
    if (!enabled) {
      return;
    }

    const controller = new AbortController();
    const version = queryVersionRef.current + 1;
    queryVersionRef.current = version;
    loadingMoreRef.current = false;

    setIsInitialLoading(true);
    setErrorMessage(null);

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
        setTracks(page.items);
        setTotalCount(page.totalCount);
        setNextCursor(page.nextCursor);
        setIsInitialLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || queryVersionRef.current !== version) {
          return;
        }
        setErrorMessage(err instanceof Error ? err.message : "Failed to load tracks");
        setIsInitialLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [apiClient, enabled, preference, refreshNonce, searchQuery, sortBy, sortDirection, tag]);

  const loadMore = useCallback((): void => {
    if (!enabled || !nextCursor || loadingMoreRef.current || isInitialLoading) {
      return;
    }

    loadingMoreRef.current = true;
    const version = queryVersionRef.current;
    setIsLoadingMore(true);

    void apiClient
      .listTracks({
        q: searchQuery.trim().length > 0 ? searchQuery.trim() : undefined,
        preference,
        tag,
        sortBy,
        sortDirection,
        limit: PAGE_LIMIT,
        cursor: nextCursor,
      })
      .then((page) => {
        if (queryVersionRef.current !== version) {
          return;
        }
        setTracks((prev) => {
          const seen = new Set(prev.map((track) => track.id));
          const appended = page.items.filter((track) => !seen.has(track.id));
          return [...prev, ...appended];
        });
        setTotalCount(page.totalCount);
        setNextCursor(page.nextCursor);
        loadingMoreRef.current = false;
        setIsLoadingMore(false);
      })
      .catch((err: unknown) => {
        if (queryVersionRef.current !== version) {
          return;
        }
        setErrorMessage(err instanceof Error ? err.message : "Failed to load more tracks");
        loadingMoreRef.current = false;
        setIsLoadingMore(false);
      });
  }, [
    apiClient,
    enabled,
    isInitialLoading,
    nextCursor,
    preference,
    searchQuery,
    sortBy,
    sortDirection,
    tag,
  ]);

  const refresh = useCallback((): void => {
    setRefreshNonce((prev) => prev + 1);
  }, []);

  const replaceTrack = useCallback(
    (updated: Track): void => {
      let removedFromFilteredView = false;
      setTracks((prev) => {
        const matchesPreference = preference === undefined || updated.preference === preference;
        const matchesTag = tag === undefined || updated.tags.includes(tag);

        if (!matchesPreference || !matchesTag) {
          const existed = prev.some((track) => track.id === updated.id);
          if (existed) {
            removedFromFilteredView = true;
            return prev.filter((track) => track.id !== updated.id);
          }
          return prev;
        }

        return prev.map((track) => (track.id === updated.id ? updated : track));
      });
      if (removedFromFilteredView) {
        setTotalCount((count) => Math.max(0, count - 1));
      }
    },
    [preference, tag],
  );

  const prependTrack = useCallback(
    (created: Track): void => {
      const matchesPreference = preference === undefined || created.preference === preference;
      const matchesTag = tag === undefined || created.tags.includes(tag);
      if (!matchesPreference || !matchesTag || searchQuery.trim().length > 0) {
        return;
      }

      setTracks((prev) => {
        if (prev.some((track) => track.id === created.id)) {
          return prev.map((track) => (track.id === created.id ? created : track));
        }
        return [created, ...prev];
      });
      setTotalCount((count) => count + 1);
    },
    [preference, searchQuery, tag],
  );

  return {
    tracks,
    totalCount,
    hasMore: nextCursor !== null,
    isInitialLoading,
    isLoadingMore,
    errorMessage,
    loadMore,
    refresh,
    replaceTrack,
    prependTrack,
  };
}
