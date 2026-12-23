import {
  BUILT_IN_VIBES,
  type OfflineBundle,
  type Track,
  type Vibe,
  type VibeId,
  getBuiltInVibeById,
} from "@hum/domain";
import { useCallback, useEffect, useMemo, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";
import {
  EMPTY_SMART_PLAYLIST_TRACKS,
  type SmartPlaylistTracksViewState,
  syncTrackInPlaylistTracksState,
} from "./use-smart-playlists";

export interface UseVibesOptions {
  readonly apiClient?: HumApiClient | undefined;
  readonly isAuthenticated: boolean;
  readonly isOnline: boolean;
  readonly isActiveSection: boolean;
  readonly getBundleForVibe: (vibeId: VibeId) => OfflineBundle | null;
  readonly getBundleTracks: (bundleId: string) => Promise<readonly Track[]>;
}

export interface VibesController {
  readonly vibes: readonly Vibe[];
  readonly selectedVibeId: VibeId | null;
  readonly selectedVibe: Vibe | null;
  readonly tracksState: SmartPlaylistTracksViewState;
  selectVibe(vibeId: VibeId | null): void;
  triggerTracksRefresh(): void;
  syncTrack(updated: Track): void;
}

/**
 * Evaluates built-in Vibes through the existing SmartPlaylist preview endpoint
 * (zero duplicate backend engine) with automatic OfflineBundle fallback when offline.
 */
export function useVibes(options: UseVibesOptions): VibesController {
  const apiClient = options.apiClient ?? defaultApiClient;
  const { isAuthenticated, isOnline, isActiveSection, getBundleForVibe, getBundleTracks } = options;

  const [selectedVibeId, setSelectedVibeId] = useState<VibeId | null>(null);
  const [tracksState, setTracksState] = useState<SmartPlaylistTracksViewState>(
    EMPTY_SMART_PLAYLIST_TRACKS,
  );
  const [tracksRefreshNonce, setTracksRefreshNonce] = useState(0);

  const selectedVibe = useMemo(
    () => (selectedVibeId ? getBuiltInVibeById(selectedVibeId) : null),
    [selectedVibeId],
  );

  // Evaluate selected Vibe tracks using previewSmartPlaylist (with OfflineBundle fallback).
  // biome-ignore lint/correctness/useExhaustiveDependencies: tracksRefreshNonce intentionally retriggers evaluation.
  useEffect(() => {
    if (!isAuthenticated || !isActiveSection || !selectedVibe) {
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    const loadOfflineFallback = async (fallbackReason: string): Promise<void> => {
      const bundle = getBundleForVibe(selectedVibe.id);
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
        "Offline mode: this Vibe has not been downloaded as an Offline Bundle.",
      );
      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    void apiClient
      .previewSmartPlaylist(
        {
          ruleGroup: selectedVibe.ruleGroup,
          sortOrder: selectedVibe.sortOrder,
          limit: selectedVibe.limit,
          vibeId: selectedVibe.id,
        },
        controller.signal,
      )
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
        const message = err instanceof Error ? err.message : "Failed to evaluate Vibe tracks";
        void loadOfflineFallback(message);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    apiClient,
    getBundleForVibe,
    getBundleTracks,
    isActiveSection,
    isAuthenticated,
    isOnline,
    selectedVibe,
    tracksRefreshNonce,
  ]);

  const selectVibe = useCallback((vibeId: VibeId | null): void => {
    setSelectedVibeId(vibeId);
    if (vibeId === null) {
      setTracksState(EMPTY_SMART_PLAYLIST_TRACKS);
    }
  }, []);

  const triggerTracksRefresh = useCallback((): void => {
    setTracksRefreshNonce((prev) => prev + 1);
  }, []);

  const syncTrack = useCallback((updated: Track): void => {
    setTracksState((prev) => syncTrackInPlaylistTracksState(prev, updated));
  }, []);

  return useMemo(
    () => ({
      vibes: BUILT_IN_VIBES,
      selectedVibeId,
      selectedVibe,
      tracksState,
      selectVibe,
      triggerTracksRefresh,
      syncTrack,
    }),
    [selectedVibe, selectedVibeId, selectVibe, syncTrack, tracksState, triggerTracksRefresh],
  );
}
