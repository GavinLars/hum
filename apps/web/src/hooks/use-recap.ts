import type {
  DeleteRecapHistoryInput,
  DeleteRecapHistoryResult,
  ListeningRecap,
  PlaybackContextSource,
  RecapHistoryDaySummary,
  RecapHistoryEvent,
  RecapRange,
  Track,
} from "@hum/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";

export interface RecapController {
  readonly profileId: string | undefined;
  readonly range: RecapRange;
  readonly recap: ListeningRecap | null;
  readonly isLoading: boolean;
  readonly isLaunchingPlayback: boolean;
  readonly errorMessage: string | null;
  setRange(nextRange: RecapRange): void;
  refresh(): void;
  syncTrack(updated: Track): void;
  playArtist(artist: string): Promise<void>;
  playAlbum(album: string): Promise<void>;
  listHistoryDays(limit?: number, signal?: AbortSignal): Promise<readonly RecapHistoryDaySummary[]>;
  listHistoryEvents(day: string, signal?: AbortSignal): Promise<readonly RecapHistoryEvent[]>;
  deleteHistory(input: DeleteRecapHistoryInput): Promise<DeleteRecapHistoryResult>;
}

export interface UseRecapOptions {
  readonly apiClient?: HumApiClient | undefined;
  readonly profileId?: string | undefined;
  readonly enabled: boolean;
  readonly onPlayTrack: (
    track: Track,
    contextTracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
}

export function useRecap(options: UseRecapOptions): RecapController {
  const apiClient = options.apiClient ?? defaultApiClient;
  const onPlayTrackRef = useRef(options.onPlayTrack);
  onPlayTrackRef.current = options.onPlayTrack;

  const [range, setRangeState] = useState<RecapRange>("30d");
  const [recap, setRecap] = useState<ListeningRecap | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isLaunchingPlayback, setIsLaunchingPlayback] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const activeFetchControllerRef = useRef<AbortController | null>(null);

  const fetchRecap = useCallback(
    (targetRange: RecapRange): void => {
      activeFetchControllerRef.current?.abort();
      const controller = new AbortController();
      activeFetchControllerRef.current = controller;
      setIsLoading(true);
      setErrorMessage(null);

      void apiClient
        .getListeningRecap({ range: targetRange, limit: 10 }, controller.signal)
        .then((data) => {
          if (!controller.signal.aborted) {
            setRecap(data);
            setIsLoading(false);
          }
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) {
            return;
          }
          setErrorMessage(err instanceof Error ? err.message : "Failed to load listening recap");
          setIsLoading(false);
        });
    },
    [apiClient],
  );

  const setRange = useCallback((nextRange: RecapRange): void => {
    setRangeState(nextRange);
  }, []);

  const refresh = useCallback((): void => {
    if (!options.enabled) {
      return;
    }
    fetchRecap(range);
  }, [fetchRecap, options.enabled, range]);

  // Clear cached Recap when active Profile changes.
  useEffect(() => {
    if (options.profileId !== undefined) {
      setRecap(null);
    }
  }, [options.profileId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: profileId intentionally refetches Recap for the new Profile.
  useEffect(() => {
    if (!options.enabled) {
      return;
    }
    fetchRecap(range);
    return () => {
      activeFetchControllerRef.current?.abort();
      activeFetchControllerRef.current = null;
    };
  }, [fetchRecap, options.enabled, options.profileId, range]);

  const syncTrack = useCallback((updated: Track): void => {
    setRecap((prev) => {
      if (!prev) {
        return prev;
      }
      let changed = false;
      const nextTopTracks = prev.topTracks.map((entry) => {
        if (entry.track.id === updated.id) {
          changed = true;
          return { ...entry, track: updated };
        }
        return entry;
      });
      return changed ? { ...prev, topTracks: nextTopTracks } : prev;
    });
  }, []);

  const playArtist = useCallback(
    async (artist: string): Promise<void> => {
      setIsLaunchingPlayback(true);
      setErrorMessage(null);
      try {
        const page = await apiClient.listTracks({
          artist,
          sortBy: "playCount",
          sortDirection: "desc",
          limit: 200,
        });
        const first = page.items[0];
        if (first) {
          onPlayTrackRef.current(first, page.items, { kind: "artist", label: artist });
        }
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : `Unable to play tracks by ${artist}`);
      } finally {
        setIsLaunchingPlayback(false);
      }
    },
    [apiClient],
  );

  const playAlbum = useCallback(
    async (album: string): Promise<void> => {
      setIsLaunchingPlayback(true);
      setErrorMessage(null);
      try {
        const page = await apiClient.listTracks({
          album,
          sortBy: "trackNumber",
          sortDirection: "asc",
          limit: 200,
        });
        const first = page.items[0];
        if (first) {
          onPlayTrackRef.current(first, page.items, { kind: "album", label: album });
        }
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : `Unable to play album "${album}"`);
      } finally {
        setIsLaunchingPlayback(false);
      }
    },
    [apiClient],
  );

  const listHistoryDays = useCallback(
    (limit?: number, signal?: AbortSignal): Promise<readonly RecapHistoryDaySummary[]> => {
      return apiClient.listRecapHistoryDays(limit, signal);
    },
    [apiClient],
  );

  const listHistoryEvents = useCallback(
    (day: string, signal?: AbortSignal): Promise<readonly RecapHistoryEvent[]> => {
      return apiClient.listRecapHistoryEvents(day, signal);
    },
    [apiClient],
  );

  const deleteHistory = useCallback(
    async (input: DeleteRecapHistoryInput): Promise<DeleteRecapHistoryResult> => {
      const result = await apiClient.deleteRecapHistory(input);
      if (result.deletedCount > 0 && options.enabled) {
        fetchRecap(range);
      }
      return result;
    },
    [apiClient, fetchRecap, options.enabled, range],
  );

  return useMemo(
    () => ({
      profileId: options.profileId,
      range,
      recap,
      isLoading,
      isLaunchingPlayback,
      errorMessage,
      setRange,
      refresh,
      syncTrack,
      playArtist,
      playAlbum,
      listHistoryDays,
      listHistoryEvents,
      deleteHistory,
    }),
    [
      deleteHistory,
      errorMessage,
      isLaunchingPlayback,
      isLoading,
      listHistoryDays,
      listHistoryEvents,
      options.profileId,
      playAlbum,
      playArtist,
      range,
      recap,
      refresh,
      setRange,
      syncTrack,
    ],
  );
}
