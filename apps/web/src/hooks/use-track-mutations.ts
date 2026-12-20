import type { Preference, Track, VibeId } from "@hum/domain";
import { useCallback, useMemo } from "react";
import {
  type HumApiClient,
  HumApiError,
  type TrackMetadataUpdate,
  defaultApiClient,
} from "../api/client";

export interface UseTrackMutationsOptions {
  readonly apiClient?: HumApiClient | undefined;
  readonly isAuthenticated: boolean;
  readonly isOnline: boolean;
  readonly syncTrackEverywhere: (updated: Track) => void;
  readonly queueOfflinePreference: (trackId: string, preference: Preference) => Promise<void>;
  readonly refreshTags: () => void;
  readonly triggerDynamicPlaylistsRefresh: () => void;
  readonly onActionError: (message: string | null) => void;
}

export interface TrackMutationsController {
  handlePreferenceChange(track: Track, nextPreference: Preference): void;
  handleSaveMetadata(trackId: string, patch: TrackMetadataUpdate): Promise<void>;
  handleAttachTag(trackId: string, tagName: string): Promise<void>;
  handleDetachTag(trackId: string, tagName: string): Promise<void>;
  handleToggleVibe(track: Track, vibeId: VibeId): Promise<void>;
}

/**
 * Encapsulates Track preference, metadata, Tag, and multi-Vibe mutations
 * with optimistic updates, offline queueing, and dynamic playlist refresh.
 */
export function useTrackMutations(options: UseTrackMutationsOptions): TrackMutationsController {
  const apiClient = options.apiClient ?? defaultApiClient;
  const {
    isAuthenticated,
    isOnline,
    syncTrackEverywhere,
    queueOfflinePreference,
    refreshTags,
    triggerDynamicPlaylistsRefresh,
    onActionError,
  } = options;

  const handlePreferenceChange = useCallback(
    (track: Track, nextPreference: Preference): void => {
      onActionError(null);
      const optimistic: Track = { ...track, preference: nextPreference };
      syncTrackEverywhere(optimistic);

      if (!isAuthenticated || !isOnline) {
        void queueOfflinePreference(track.id, nextPreference);
        return;
      }

      void apiClient
        .setTrackPreference(track.id, nextPreference)
        .then((saved) => {
          syncTrackEverywhere(saved);
          triggerDynamicPlaylistsRefresh();
        })
        .catch((err: unknown) => {
          if (!(err instanceof HumApiError)) {
            void queueOfflinePreference(track.id, nextPreference);
            return;
          }
          syncTrackEverywhere(track);
          onActionError(err.message);
        });
    },
    [
      apiClient,
      isAuthenticated,
      isOnline,
      onActionError,
      queueOfflinePreference,
      syncTrackEverywhere,
      triggerDynamicPlaylistsRefresh,
    ],
  );

  const handleSaveMetadata = useCallback(
    async (trackId: string, patch: TrackMetadataUpdate): Promise<void> => {
      const updated = await apiClient.updateTrackMetadata(trackId, patch);
      syncTrackEverywhere(updated);
      triggerDynamicPlaylistsRefresh();
    },
    [apiClient, syncTrackEverywhere, triggerDynamicPlaylistsRefresh],
  );

  const handleAttachTag = useCallback(
    async (trackId: string, tagName: string): Promise<void> => {
      const updated = await apiClient.attachTrackTag(trackId, tagName);
      syncTrackEverywhere(updated);
      refreshTags();
      triggerDynamicPlaylistsRefresh();
    },
    [apiClient, refreshTags, syncTrackEverywhere, triggerDynamicPlaylistsRefresh],
  );

  const handleDetachTag = useCallback(
    async (trackId: string, tagName: string): Promise<void> => {
      const updated = await apiClient.detachTrackTag(trackId, tagName);
      syncTrackEverywhere(updated);
      refreshTags();
      triggerDynamicPlaylistsRefresh();
    },
    [apiClient, refreshTags, syncTrackEverywhere, triggerDynamicPlaylistsRefresh],
  );

  const handleToggleVibe = useCallback(
    async (track: Track, vibeId: VibeId): Promise<void> => {
      onActionError(null);
      try {
        if (track.tags.includes(vibeId)) {
          await handleDetachTag(track.id, vibeId);
        } else {
          await handleAttachTag(track.id, vibeId);
        }
      } catch (err: unknown) {
        onActionError(err instanceof Error ? err.message : "Failed to update Vibe");
      }
    },
    [handleAttachTag, handleDetachTag, onActionError],
  );

  return useMemo(
    () => ({
      handlePreferenceChange,
      handleSaveMetadata,
      handleAttachTag,
      handleDetachTag,
      handleToggleVibe,
    }),
    [
      handleAttachTag,
      handleDetachTag,
      handlePreferenceChange,
      handleSaveMetadata,
      handleToggleVibe,
    ],
  );
}
