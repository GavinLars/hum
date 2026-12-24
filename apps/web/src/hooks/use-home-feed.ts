import {
  type AlbumSummary,
  DEFAULT_PROFILE_ID,
  type EditorialCollection,
  type HomeFeedResponse,
  type PlaybackContextSource,
  type Track,
  type Vibe,
} from "@hum/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { defaultApiClient } from "../api/client";
import {
  type PersistedPlaybackSession,
  readPlaybackSession,
} from "../player/playback-session-storage";

export interface UseHomeFeedOptions {
  readonly profileId?: string | undefined;
  readonly isAuthenticated: boolean;
  readonly isOnline: boolean;
  readonly isActiveSection: boolean;
  readonly onPlayTrack: (
    track: Track,
    contextTracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
  readonly onActionError?: ((message: string) => void) | undefined;
}

export interface HomeFeedController {
  readonly feed: HomeFeedResponse | null;
  readonly isLoading: boolean;
  readonly errorMessage: string | null;
  readonly busyKey: string | null;
  readonly persistedSession: PersistedPlaybackSession | null;
  readonly refresh: () => void;
  readonly syncTrack: (updated: Track) => void;
  readonly playAlbum: (album: AlbumSummary) => Promise<void>;
  readonly playVibe: (vibe: Vibe) => Promise<void>;
  readonly playEditorialCollection: (collection: EditorialCollection) => Promise<void>;
  readonly playPlaylist: (playlistId: string, playlistName: string) => Promise<void>;
}

function replaceTrackInList(tracks: readonly Track[], updated: Track): readonly Track[] {
  let changed = false;
  const next = tracks.map((item) => {
    if (item.id === updated.id) {
      changed = true;
      return updated;
    }
    return item;
  });
  return changed ? next : tracks;
}

export function useHomeFeed({
  profileId = DEFAULT_PROFILE_ID,
  isAuthenticated,
  isOnline,
  isActiveSection,
  onPlayTrack,
  onActionError,
}: UseHomeFeedOptions): HomeFeedController {
  const [feed, setFeed] = useState<HomeFeedResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [persistedSession, setPersistedSession] = useState<PersistedPlaybackSession | null>(() =>
    readPlaybackSession(undefined, profileId),
  );
  const hasLoadedRef = useRef(false);
  const loadedProfileIdRef = useRef(profileId);

  const refresh = useCallback((): void => {
    setRefreshNonce((prev) => prev + 1);
  }, []);

  // Re-hydrate persisted session whenever user returns to Home or switches Profile.
  useEffect(() => {
    if (isActiveSection || loadedProfileIdRef.current !== profileId) {
      setPersistedSession(readPlaybackSession(undefined, profileId));
    }
    if (loadedProfileIdRef.current !== profileId) {
      loadedProfileIdRef.current = profileId;
      hasLoadedRef.current = false;
      setFeed(null);
    }
  }, [isActiveSection, profileId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: profileId intentionally refetches Home shelves for the new Profile.
  useEffect(() => {
    if (!isAuthenticated || !isOnline) {
      return;
    }
    if (!isActiveSection && !hasLoadedRef.current) {
      return;
    }
    if (!isActiveSection && refreshNonce === 0) {
      return;
    }

    const controller = new AbortController();
    setIsLoading((prev) => prev || !hasLoadedRef.current);
    setErrorMessage(null);

    void defaultApiClient
      .getHomeFeed({ limit: 12 }, controller.signal)
      .then((response) => {
        if (controller.signal.aborted) {
          return;
        }
        hasLoadedRef.current = true;
        setFeed(response);
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setIsLoading(false);
        setErrorMessage(err instanceof Error ? err.message : "Failed to load Home feed");
      });

    return () => {
      controller.abort();
    };
  }, [isActiveSection, isAuthenticated, isOnline, profileId, refreshNonce]);

  const syncTrack = useCallback((updated: Track): void => {
    setFeed((prev) => {
      if (!prev) {
        return prev;
      }
      const nextRediscover = replaceTrackInList(prev.rediscover, updated);
      const nextUnheard = replaceTrackInList(prev.unheardGems, updated);
      let collectionsChanged = false;
      const nextCollections = prev.editorialCollections.map((collection) => {
        const nextPreview = replaceTrackInList(collection.previewTracks, updated);
        if (nextPreview !== collection.previewTracks) {
          collectionsChanged = true;
          return { ...collection, previewTracks: nextPreview };
        }
        return collection;
      });
      let recentChanged = false;
      const nextRecentlyPlayed = prev.recentlyPlayed.map((item) => {
        if (item.kind === "track" && item.track.id === updated.id) {
          recentChanged = true;
          return { ...item, track: updated };
        }
        return item;
      });
      if (
        !recentChanged &&
        !collectionsChanged &&
        nextRediscover === prev.rediscover &&
        nextUnheard === prev.unheardGems
      ) {
        return prev;
      }
      return {
        ...prev,
        recentlyPlayed: recentChanged ? nextRecentlyPlayed : prev.recentlyPlayed,
        rediscover: nextRediscover,
        unheardGems: nextUnheard,
        editorialCollections: collectionsChanged ? nextCollections : prev.editorialCollections,
      };
    });
  }, []);

  const playAlbum = useCallback(
    async (album: AlbumSummary): Promise<void> => {
      if (!isOnline) {
        return;
      }
      const key = `album:${album.album}`;
      setBusyKey(key);
      try {
        const page = await defaultApiClient.listTracks({
          album: album.album,
          sortBy: "trackNumber",
          sortDirection: "asc",
          limit: 200,
        });
        const first = page.items[0];
        if (first) {
          onPlayTrack(first, page.items, { kind: "album", label: album.album });
        }
      } catch (err: unknown) {
        onActionError?.(err instanceof Error ? err.message : "Failed to play album");
      } finally {
        setBusyKey((prev) => (prev === key ? null : prev));
      }
    },
    [isOnline, onActionError, onPlayTrack],
  );

  const playVibe = useCallback(
    async (vibe: Vibe): Promise<void> => {
      if (!isOnline) {
        return;
      }
      const key = `vibe:${vibe.id}`;
      setBusyKey(key);
      try {
        const result = await defaultApiClient.previewSmartPlaylist({
          ruleGroup: vibe.ruleGroup,
          sortOrder: vibe.sortOrder,
          limit: vibe.limit,
          vibeId: vibe.id,
        });
        const first = result.items[0];
        if (first) {
          onPlayTrack(first, result.items, { kind: "vibe", label: `${vibe.label} Vibe` });
        }
      } catch (err: unknown) {
        onActionError?.(err instanceof Error ? err.message : `Failed to play ${vibe.label} Vibe`);
      } finally {
        setBusyKey((prev) => (prev === key ? null : prev));
      }
    },
    [isOnline, onActionError, onPlayTrack],
  );

  const playEditorialCollection = useCallback(
    async (collection: EditorialCollection): Promise<void> => {
      if (!isOnline) {
        return;
      }
      const key = `collection:${collection.id}`;
      setBusyKey(key);
      try {
        const detail = await defaultApiClient.getEditorialCollection(collection.id);
        const tracks = detail.tracks.length > 0 ? detail.tracks : collection.previewTracks;
        const first = tracks[0];
        if (first) {
          onPlayTrack(first, tracks, { kind: "library", label: collection.title });
        }
      } catch (err: unknown) {
        const firstPreview = collection.previewTracks[0];
        if (firstPreview) {
          onPlayTrack(firstPreview, collection.previewTracks, {
            kind: "library",
            label: collection.title,
          });
          return;
        }
        onActionError?.(err instanceof Error ? err.message : `Failed to play ${collection.title}`);
      } finally {
        setBusyKey((prev) => (prev === key ? null : prev));
      }
    },
    [isOnline, onActionError, onPlayTrack],
  );

  const playPlaylist = useCallback(
    async (playlistId: string, playlistName: string): Promise<void> => {
      if (!isOnline) {
        return;
      }
      const key = `playlist:${playlistId}`;
      setBusyKey(key);
      try {
        const detail = await defaultApiClient.getPlaylist(playlistId);
        const first = detail.items[0];
        if (first) {
          onPlayTrack(first, detail.items, { kind: "playlist", label: playlistName });
        }
      } catch (err: unknown) {
        onActionError?.(err instanceof Error ? err.message : "Failed to play playlist");
      } finally {
        setBusyKey((prev) => (prev === key ? null : prev));
      }
    },
    [isOnline, onActionError, onPlayTrack],
  );

  return useMemo(
    (): HomeFeedController => ({
      feed,
      isLoading,
      errorMessage,
      busyKey,
      persistedSession,
      refresh,
      syncTrack,
      playAlbum,
      playVibe,
      playEditorialCollection,
      playPlaylist,
    }),
    [
      busyKey,
      errorMessage,
      feed,
      isLoading,
      persistedSession,
      playAlbum,
      playEditorialCollection,
      playPlaylist,
      playVibe,
      refresh,
      syncTrack,
    ],
  );
}
