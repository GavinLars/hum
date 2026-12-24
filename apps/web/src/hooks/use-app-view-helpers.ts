import type {
  EditorialCollectionId,
  PlaybackContextSource,
  PlaylistSummary,
  Preference,
  SmartPlaylist,
  Tag,
  Track,
} from "@hum/domain";
import { useCallback, useEffect, useState } from "react";
import { type CreateSmartPlaylistInput, defaultApiClient } from "../api/client";
import {
  computeHeaderTrackCount,
  computeSectionHeading,
  isLibraryTrackSection,
} from "../components/AppHeader";
import type { NavigationSection } from "../components/Sidebar";
import type { RouteStateSnapshot } from "./app-routes";
import type { LibraryBrowseController } from "./use-library-browse";
import type { PlaylistsController } from "./use-playlists";
import type { SmartPlaylistsController } from "./use-smart-playlists";
import type { VibesController } from "./use-vibes";

export function useLibraryTags(
  isAuthenticated: boolean,
  isOnline: boolean,
): { readonly tags: readonly Tag[]; readonly refreshTags: () => void } {
  const [tags, setTags] = useState<readonly Tag[]>([]);

  const refreshTags = useCallback((): void => {
    if (!isAuthenticated || !isOnline) {
      return;
    }
    void defaultApiClient
      .listTags()
      .then((items) => setTags(items))
      .catch(() => {
        // Non-fatal; tag list can reload on next mutation.
      });
  }, [isAuthenticated, isOnline]);

  useEffect(() => {
    refreshTags();
  }, [refreshTags]);

  return { tags, refreshTags };
}

export function useAppTrackSync(params: {
  readonly replacePaginatedTrack: (updated: Track) => void;
  readonly syncManualPlaylistTrack: (updated: Track) => void;
  readonly syncSmartPlaylistTrack: (updated: Track) => void;
  readonly syncVibeTrack: (updated: Track) => void;
  readonly syncBrowseTrack: (updated: Track) => void;
  readonly syncRecapTrackRef: React.MutableRefObject<(updated: Track) => void>;
  readonly syncHomeTrackRef: React.MutableRefObject<(updated: Track) => void>;
}): {
  readonly handleTrackPlayed: (updated: Track) => void;
  readonly createSyncTrackEverywhere: (deps: {
    readonly syncPlayerTrack: (updated: Track) => void;
    readonly syncOfflineCachedTrack: (updated: Track) => Promise<void>;
    readonly setEditingTrack: React.Dispatch<React.SetStateAction<Track | null>>;
  }) => (updated: Track) => void;
} {
  const {
    replacePaginatedTrack,
    syncManualPlaylistTrack,
    syncSmartPlaylistTrack,
    syncVibeTrack,
    syncBrowseTrack,
    syncRecapTrackRef,
    syncHomeTrackRef,
  } = params;

  const handleTrackPlayed = useCallback(
    (updated: Track): void => {
      replacePaginatedTrack(updated);
      syncManualPlaylistTrack(updated);
      syncSmartPlaylistTrack(updated);
      syncVibeTrack(updated);
      syncBrowseTrack(updated);
      syncRecapTrackRef.current(updated);
      syncHomeTrackRef.current(updated);
    },
    [
      replacePaginatedTrack,
      syncBrowseTrack,
      syncHomeTrackRef,
      syncManualPlaylistTrack,
      syncRecapTrackRef,
      syncSmartPlaylistTrack,
      syncVibeTrack,
    ],
  );

  const createSyncTrackEverywhere = useCallback(
    (deps: {
      readonly syncPlayerTrack: (updated: Track) => void;
      readonly syncOfflineCachedTrack: (updated: Track) => Promise<void>;
      readonly setEditingTrack: React.Dispatch<React.SetStateAction<Track | null>>;
    }) =>
      (updated: Track): void => {
        handleTrackPlayed(updated);
        deps.syncPlayerTrack(updated);
        deps.setEditingTrack((prev) => (prev?.id === updated.id ? updated : prev));
        void deps.syncOfflineCachedTrack(updated);
      },
    [handleTrackPlayed],
  );

  return { handleTrackPlayed, createSyncTrackEverywhere };
}

export interface AppViewDerivedState {
  readonly showLibraryTrackList: boolean;
  readonly showBrowseView: boolean;
  readonly isBrowseDetailOpen: boolean;
  readonly sectionHeading: string;
  readonly headerCountUnit: "track" | "album" | "artist";
  readonly headerTrackCount: number | null;
  readonly errorBannerMessage: string | null;
}

export function computeAppViewDerivedState(params: {
  readonly activeSection: NavigationSection;
  readonly selectedTag: string | null;
  readonly showLibraryBrowseSwitcher: boolean;
  readonly isOnline: boolean;
  readonly actionError: string | null;
  readonly libraryBrowse: LibraryBrowseController;
  readonly paginatedTracks: {
    readonly totalCount: number;
    readonly errorMessage: string | null;
  };
  readonly manualPlaylists: PlaylistsController;
  readonly smartPlaylists: SmartPlaylistsController;
  readonly vibes: VibesController;
}): AppViewDerivedState {
  const {
    activeSection,
    selectedTag,
    showLibraryBrowseSwitcher,
    isOnline,
    actionError,
    libraryBrowse,
    paginatedTracks,
    manualPlaylists,
    smartPlaylists,
    vibes,
  } = params;

  const showLibraryTrackList = isLibraryTrackSection(activeSection);
  const showBrowseView = showLibraryBrowseSwitcher && libraryBrowse.mode !== "tracks";
  const isBrowseDetailOpen =
    showBrowseView &&
    (libraryBrowse.selectedAlbum !== null || libraryBrowse.selectedArtist !== null);
  const sectionHeading = computeSectionHeading({
    activeSection,
    selectedTag,
    selectedPlaylist: manualPlaylists.selectedPlaylist,
    selectedSmartPlaylist: smartPlaylists.selectedPlaylist,
    selectedVibe: vibes.selectedVibe,
    smartPlaylistBuilderMode: smartPlaylists.builderMode,
  });

  const headerCountUnit: "track" | "album" | "artist" =
    showBrowseView && !isBrowseDetailOpen
      ? libraryBrowse.mode === "albums"
        ? "album"
        : "artist"
      : "track";

  const headerTrackCount = computeHeaderTrackCount({
    activeSection,
    showBrowseView,
    isBrowseDetailOpen,
    showLibraryTrackList,
    libraryBrowseMode: libraryBrowse.mode,
    albumsTotalCount: libraryBrowse.albumsTotalCount,
    artistsTotalCount: libraryBrowse.artistsTotalCount,
    paginatedTotalCount: paginatedTracks.totalCount,
    smartPlaylistBuilderMode: smartPlaylists.builderMode,
    hasSelectedSmartPlaylist: smartPlaylists.selectedPlaylist !== null,
    smartPlaylistTracksCount: smartPlaylists.tracksState.tracks.length,
    hasSelectedVibe: vibes.selectedVibe !== null,
    vibeTracksCount: vibes.tracksState.tracks.length,
    hasSelectedManualPlaylist: manualPlaylists.selectedPlaylist !== null,
    manualPlaylistTracksCount: manualPlaylists.tracksState.tracks.length,
  });

  const browseError =
    showBrowseView && isOnline
      ? libraryBrowse.mode === "albums"
        ? libraryBrowse.albumsError
        : libraryBrowse.artistsError
      : null;

  const errorBannerMessage =
    actionError ??
    browseError ??
    (showLibraryTrackList && !showBrowseView && paginatedTracks.errorMessage && isOnline
      ? paginatedTracks.errorMessage
      : null);

  return {
    showLibraryTrackList,
    showBrowseView,
    isBrowseDetailOpen,
    sectionHeading,
    headerCountUnit,
    headerTrackCount,
    errorBannerMessage,
  };
}

export interface UseAppActionHandlersParams {
  readonly saveSmartPlaylist: (
    input: CreateSmartPlaylistInput,
    existingId: string | null,
  ) => Promise<unknown>;
  readonly deleteSmartPlaylist: (playlist: SmartPlaylist) => Promise<void>;
  readonly deleteManualPlaylist: (playlist: PlaylistSummary) => Promise<void>;
  readonly selectManualPlaylist: (playlistId: string | null) => void;
  readonly selectSmartPlaylist: (playlistId: string | null) => void;
  readonly selectVibe: (vibeId: null) => void;
  readonly setActiveSection: (section: NavigationSection) => void;
  readonly setSelectedTag: (tag: string | null) => void;
  readonly setActionError: (error: string | null) => void;
  readonly handlePreferenceChange: (track: Track, preference: Preference) => void;
  readonly shuffleTracksFromList: (
    tracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
}

export interface AppActionHandlers {
  readonly handleSaveSmartPlaylist: (
    input: CreateSmartPlaylistInput,
    existingId: string | null,
  ) => Promise<void>;
  readonly handleDeleteSmartPlaylist: (playlist: SmartPlaylist) => Promise<void>;
  readonly handlePlaylistCreated: (created: PlaylistSummary) => void;
  readonly handleDeleteManualPlaylist: (playlist: PlaylistSummary) => Promise<void>;
  readonly handleLikeAndKeepLiveTrack: (track: Track) => void;
  readonly handleSelectTagFromTrack: (tagName: string) => void;
  readonly handleShuffleTracks: (
    tracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
}

export function useAppActionHandlers(params: UseAppActionHandlersParams): AppActionHandlers {
  const {
    saveSmartPlaylist,
    deleteSmartPlaylist,
    deleteManualPlaylist,
    selectManualPlaylist,
    selectSmartPlaylist,
    selectVibe,
    setActiveSection,
    setSelectedTag,
    setActionError,
    handlePreferenceChange,
    shuffleTracksFromList,
  } = params;

  const handleSaveSmartPlaylist = useCallback(
    async (input: CreateSmartPlaylistInput, existingId: string | null): Promise<void> => {
      await saveSmartPlaylist(input, existingId);
      setActiveSection("smart-playlists");
    },
    [saveSmartPlaylist, setActiveSection],
  );

  const handleDeleteSmartPlaylist = useCallback(
    async (playlist: SmartPlaylist): Promise<void> => {
      setActionError(null);
      try {
        await deleteSmartPlaylist(playlist);
      } catch (err: unknown) {
        setActionError(err instanceof Error ? err.message : "Failed to delete Smart Playlist");
      }
    },
    [deleteSmartPlaylist, setActionError],
  );

  const handlePlaylistCreated = useCallback(
    (created: PlaylistSummary): void => {
      selectSmartPlaylist(null);
      selectVibe(null);
      selectManualPlaylist(created.id);
      setActiveSection("smart-playlists");
    },
    [selectManualPlaylist, selectSmartPlaylist, selectVibe, setActiveSection],
  );

  const handleDeleteManualPlaylist = useCallback(
    async (playlist: PlaylistSummary): Promise<void> => {
      setActionError(null);
      try {
        await deleteManualPlaylist(playlist);
      } catch (err: unknown) {
        setActionError(err instanceof Error ? err.message : "Failed to delete Playlist");
      }
    },
    [deleteManualPlaylist, setActionError],
  );

  const handleLikeAndKeepLiveTrack = useCallback(
    (track: Track): void => {
      handlePreferenceChange(track, "liked");
    },
    [handlePreferenceChange],
  );

  const handleSelectTagFromTrack = useCallback(
    (tagName: string): void => {
      setSelectedTag(tagName);
      setActiveSection("tags");
    },
    [setActiveSection, setSelectedTag],
  );

  const handleShuffleTracks = useCallback(
    (tracks: readonly Track[], contextSource?: PlaybackContextSource | null): void => {
      shuffleTracksFromList(tracks, contextSource ?? null);
    },
    [shuffleTracksFromList],
  );

  return {
    handleSaveSmartPlaylist,
    handleDeleteSmartPlaylist,
    handlePlaylistCreated,
    handleDeleteManualPlaylist,
    handleLikeAndKeepLiveTrack,
    handleSelectTagFromTrack,
    handleShuffleTracks,
  };
}

export function buildRouteStateSnapshot(params: {
  readonly activeSection: NavigationSection;
  readonly selectedEditorialCollectionId: EditorialCollectionId | null;
  readonly selectedTag: string | null;
  readonly libraryBrowse: LibraryBrowseController;
  readonly manualPlaylists: PlaylistsController;
  readonly smartPlaylists: SmartPlaylistsController;
  readonly vibes: VibesController;
}): RouteStateSnapshot {
  const {
    activeSection,
    selectedEditorialCollectionId,
    selectedTag,
    libraryBrowse,
    manualPlaylists,
    smartPlaylists,
    vibes,
  } = params;
  return {
    activeSection,
    selectedEditorialCollectionId,
    selectedTag,
    libraryBrowseMode: libraryBrowse.mode,
    selectedAlbum: libraryBrowse.selectedAlbum
      ? {
          album: libraryBrowse.selectedAlbum.album,
          artist: libraryBrowse.selectedAlbum.artist,
        }
      : null,
    selectedArtistName: libraryBrowse.selectedArtist?.artist ?? null,
    selectedPlaylistId: manualPlaylists.selectedPlaylistId,
    selectedSmartPlaylistId: smartPlaylists.selectedPlaylistId,
    selectedVibeId: vibes.selectedVibeId,
  };
}

export function usePlayWhenEmpty(params: {
  readonly isAuthenticated: boolean;
  readonly isOnline: boolean;
  readonly tracks: readonly Track[];
  readonly handleShuffleTracks: (
    tracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
}): () => void {
  const { isAuthenticated, isOnline, tracks, handleShuffleTracks } = params;
  return useCallback((): void => {
    const libraryContext = { kind: "library", label: "Library" } as const;
    if (tracks.length > 0) {
      handleShuffleTracks(tracks, libraryContext);
      return;
    }
    if (!isAuthenticated || !isOnline) {
      return;
    }
    void defaultApiClient
      .listTracks({ limit: 50, sortBy: "addedAt", sortDirection: "desc" })
      .then((page) => {
        if (page.items.length > 0) {
          handleShuffleTracks(page.items, libraryContext);
        }
      })
      .catch(() => {
        // Non-fatal; user can still pick a track manually.
      });
  }, [handleShuffleTracks, isAuthenticated, isOnline, tracks]);
}
