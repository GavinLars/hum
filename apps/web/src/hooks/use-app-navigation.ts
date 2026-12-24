import type {
  AlbumSummary,
  ArtistSummary,
  EditorialCollectionId,
  PlaylistSummary,
  SmartPlaylist,
  Vibe,
  VibeId,
} from "@hum/domain";
import { type RefObject, useCallback, useMemo, useState } from "react";
import type { QuickAccessTarget } from "../components/QuickAccessHub";
import type { NavigationSection } from "../components/Sidebar";

const SCROLLABLE_CONTENT_SELECTOR =
  ".browse-scroll, .panel-scroll, .track-list-scroll, .queue-list";

export function scrollMainContentToTop(mainElement: HTMLElement | null): void {
  const performScroll = (): void => {
    if (mainElement) {
      mainElement.scrollTop = 0;
      for (const child of mainElement.querySelectorAll<HTMLElement>(SCROLLABLE_CONTENT_SELECTOR)) {
        child.scrollTop = 0;
      }
    }
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0 });
    }
  };
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(performScroll);
  } else {
    performScroll();
  }
}

export interface UseAppNavigationOptions {
  readonly mainContentRef: RefObject<HTMLElement | null>;
  readonly setActiveSection: (section: NavigationSection) => void;
  readonly setSelectedTag: (tagName: string | null) => void;
  readonly closeSmartPlaylistBuilder: () => void;
  readonly resetLibraryBrowseToRoot: () => void;
  readonly openAlbumByKey: (albumName: string, artist?: string | null) => void;
  readonly openArtistByName: (artistName: string) => void;
  readonly selectManualPlaylist: (playlistId: string | null) => void;
  readonly selectSmartPlaylist: (playlistId: string | null) => void;
  readonly selectVibe: (vibeId: VibeId | null) => void;
  readonly selectEditorialCollection: (collectionId: EditorialCollectionId | null) => void;
  readonly onClearSearch?: (() => void) | undefined;
  readonly onDismissOverlays?: (() => void) | undefined;
}

export interface AppNavigationHandlers {
  readonly offlineResetNonce: number;
  readonly handleSelectSection: (section: NavigationSection) => void;
  readonly handleSelectSidebarPlaylist: (playlistId: string | null) => void;
  readonly handleSelectSidebarSmartPlaylist: (playlistId: string | null) => void;
  readonly handleQuickAccess: (target: QuickAccessTarget) => void;
  readonly handleNavigateToArtist: (artistName: string) => void;
  readonly handleNavigateToAlbum: (albumName: string, artist?: string | null) => void;
  readonly handleOpenAlbumFromSearch: (album: AlbumSummary) => void;
  readonly handleOpenArtistFromSearch: (artist: ArtistSummary) => void;
  readonly handleOpenPlaylistFromSearch: (playlist: PlaylistSummary) => void;
  readonly handleOpenSmartPlaylistFromSearch: (playlist: SmartPlaylist) => void;
  readonly handleOpenVibeFromSearch: (vibe: Vibe) => void;
  readonly handleOpenEditorialCollection: (collectionId: EditorialCollectionId) => void;
  readonly handleCloseEditorialCollection: () => void;
}

export function useAppNavigation({
  mainContentRef,
  setActiveSection,
  setSelectedTag,
  closeSmartPlaylistBuilder,
  resetLibraryBrowseToRoot,
  openAlbumByKey,
  openArtistByName,
  selectManualPlaylist,
  selectSmartPlaylist,
  selectVibe,
  selectEditorialCollection,
  onClearSearch,
  onDismissOverlays,
}: UseAppNavigationOptions): AppNavigationHandlers {
  const [offlineResetNonce, setOfflineResetNonce] = useState(0);

  const handleSelectSection = useCallback(
    (section: NavigationSection): void => {
      onClearSearch?.();
      if (section !== "tags") {
        setSelectedTag(null);
      }
      selectEditorialCollection(null);
      closeSmartPlaylistBuilder();
      selectManualPlaylist(null);
      selectSmartPlaylist(null);
      selectVibe(null);
      if (section === "library") {
        resetLibraryBrowseToRoot();
      } else if (section === "offline") {
        setOfflineResetNonce((prev) => prev + 1);
      }
      setActiveSection(section);
      scrollMainContentToTop(mainContentRef.current);
    },
    [
      closeSmartPlaylistBuilder,
      mainContentRef,
      onClearSearch,
      resetLibraryBrowseToRoot,
      selectEditorialCollection,
      selectManualPlaylist,
      selectSmartPlaylist,
      selectVibe,
      setActiveSection,
      setSelectedTag,
    ],
  );

  const handleSelectSidebarPlaylist = useCallback(
    (playlistId: string | null): void => {
      onClearSearch?.();
      selectEditorialCollection(null);
      closeSmartPlaylistBuilder();
      selectSmartPlaylist(null);
      selectVibe(null);
      selectManualPlaylist(playlistId);
      if (playlistId !== null) {
        setActiveSection("smart-playlists");
        scrollMainContentToTop(mainContentRef.current);
      }
    },
    [
      closeSmartPlaylistBuilder,
      mainContentRef,
      onClearSearch,
      selectEditorialCollection,
      selectManualPlaylist,
      selectSmartPlaylist,
      selectVibe,
      setActiveSection,
    ],
  );

  const handleSelectSidebarSmartPlaylist = useCallback(
    (playlistId: string | null): void => {
      onClearSearch?.();
      selectEditorialCollection(null);
      closeSmartPlaylistBuilder();
      selectManualPlaylist(null);
      selectVibe(null);
      selectSmartPlaylist(playlistId);
      if (playlistId !== null) {
        setActiveSection("smart-playlists");
        scrollMainContentToTop(mainContentRef.current);
      }
    },
    [
      closeSmartPlaylistBuilder,
      mainContentRef,
      onClearSearch,
      selectEditorialCollection,
      selectManualPlaylist,
      selectSmartPlaylist,
      selectVibe,
      setActiveSection,
    ],
  );

  const handleQuickAccess = useCallback(
    (target: QuickAccessTarget): void => {
      onClearSearch?.();
      setSelectedTag(null);
      selectEditorialCollection(null);
      closeSmartPlaylistBuilder();
      selectSmartPlaylist(null);
      if (target.kind === "liked") {
        setActiveSection("liked");
      } else if (target.kind === "vibe") {
        selectManualPlaylist(null);
        selectVibe(target.vibeId);
        setActiveSection("smart-playlists");
      } else {
        selectVibe(null);
        selectManualPlaylist(target.playlistId);
        setActiveSection("smart-playlists");
      }
      scrollMainContentToTop(mainContentRef.current);
    },
    [
      closeSmartPlaylistBuilder,
      mainContentRef,
      onClearSearch,
      selectEditorialCollection,
      selectManualPlaylist,
      selectSmartPlaylist,
      selectVibe,
      setActiveSection,
      setSelectedTag,
    ],
  );

  const handleNavigateToAlbum = useCallback(
    (albumName: string, artist: string | null = null): void => {
      const trimmed = albumName.trim();
      if (trimmed.length === 0) {
        return;
      }
      onDismissOverlays?.();
      onClearSearch?.();
      setSelectedTag(null);
      selectEditorialCollection(null);
      closeSmartPlaylistBuilder();
      selectManualPlaylist(null);
      selectSmartPlaylist(null);
      selectVibe(null);
      openAlbumByKey(trimmed, artist);
      setActiveSection("library");
      scrollMainContentToTop(mainContentRef.current);
    },
    [
      closeSmartPlaylistBuilder,
      mainContentRef,
      onClearSearch,
      onDismissOverlays,
      openAlbumByKey,
      selectEditorialCollection,
      selectManualPlaylist,
      selectSmartPlaylist,
      selectVibe,
      setActiveSection,
      setSelectedTag,
    ],
  );

  const handleNavigateToArtist = useCallback(
    (artistName: string): void => {
      const trimmed = artistName.trim();
      if (trimmed.length === 0) {
        return;
      }
      onDismissOverlays?.();
      onClearSearch?.();
      setSelectedTag(null);
      selectEditorialCollection(null);
      closeSmartPlaylistBuilder();
      selectManualPlaylist(null);
      selectSmartPlaylist(null);
      selectVibe(null);
      openArtistByName(trimmed);
      setActiveSection("library");
      scrollMainContentToTop(mainContentRef.current);
    },
    [
      closeSmartPlaylistBuilder,
      mainContentRef,
      onClearSearch,
      onDismissOverlays,
      openArtistByName,
      selectEditorialCollection,
      selectManualPlaylist,
      selectSmartPlaylist,
      selectVibe,
      setActiveSection,
      setSelectedTag,
    ],
  );

  const handleOpenAlbumFromSearch = useCallback(
    (album: AlbumSummary): void => {
      handleNavigateToAlbum(album.album, album.artist);
    },
    [handleNavigateToAlbum],
  );

  const handleOpenArtistFromSearch = useCallback(
    (artist: ArtistSummary): void => {
      handleNavigateToArtist(artist.artist);
    },
    [handleNavigateToArtist],
  );

  const handleOpenPlaylistFromSearch = useCallback(
    (playlist: PlaylistSummary): void => {
      onClearSearch?.();
      setSelectedTag(null);
      selectEditorialCollection(null);
      closeSmartPlaylistBuilder();
      selectSmartPlaylist(null);
      selectVibe(null);
      selectManualPlaylist(playlist.id);
      setActiveSection("smart-playlists");
      scrollMainContentToTop(mainContentRef.current);
    },
    [
      closeSmartPlaylistBuilder,
      mainContentRef,
      onClearSearch,
      selectEditorialCollection,
      selectManualPlaylist,
      selectSmartPlaylist,
      selectVibe,
      setActiveSection,
      setSelectedTag,
    ],
  );

  const handleOpenSmartPlaylistFromSearch = useCallback(
    (playlist: SmartPlaylist): void => {
      onClearSearch?.();
      setSelectedTag(null);
      selectEditorialCollection(null);
      closeSmartPlaylistBuilder();
      selectManualPlaylist(null);
      selectVibe(null);
      selectSmartPlaylist(playlist.id);
      setActiveSection("smart-playlists");
      scrollMainContentToTop(mainContentRef.current);
    },
    [
      closeSmartPlaylistBuilder,
      mainContentRef,
      onClearSearch,
      selectEditorialCollection,
      selectManualPlaylist,
      selectSmartPlaylist,
      selectVibe,
      setActiveSection,
      setSelectedTag,
    ],
  );

  const handleOpenVibeFromSearch = useCallback(
    (vibe: Vibe): void => {
      onClearSearch?.();
      setSelectedTag(null);
      selectEditorialCollection(null);
      closeSmartPlaylistBuilder();
      selectManualPlaylist(null);
      selectSmartPlaylist(null);
      selectVibe(vibe.id);
      setActiveSection("smart-playlists");
      scrollMainContentToTop(mainContentRef.current);
    },
    [
      closeSmartPlaylistBuilder,
      mainContentRef,
      onClearSearch,
      selectEditorialCollection,
      selectManualPlaylist,
      selectSmartPlaylist,
      selectVibe,
      setActiveSection,
      setSelectedTag,
    ],
  );

  const handleOpenEditorialCollection = useCallback(
    (collectionId: EditorialCollectionId): void => {
      onDismissOverlays?.();
      onClearSearch?.();
      setSelectedTag(null);
      closeSmartPlaylistBuilder();
      selectManualPlaylist(null);
      selectSmartPlaylist(null);
      selectVibe(null);
      selectEditorialCollection(collectionId);
      setActiveSection("home");
      scrollMainContentToTop(mainContentRef.current);
    },
    [
      closeSmartPlaylistBuilder,
      mainContentRef,
      onClearSearch,
      onDismissOverlays,
      selectEditorialCollection,
      selectManualPlaylist,
      selectSmartPlaylist,
      selectVibe,
      setActiveSection,
      setSelectedTag,
    ],
  );

  const handleCloseEditorialCollection = useCallback((): void => {
    selectEditorialCollection(null);
    setActiveSection("home");
    scrollMainContentToTop(mainContentRef.current);
  }, [mainContentRef, selectEditorialCollection, setActiveSection]);

  return useMemo(
    (): AppNavigationHandlers => ({
      offlineResetNonce,
      handleSelectSection,
      handleSelectSidebarPlaylist,
      handleSelectSidebarSmartPlaylist,
      handleQuickAccess,
      handleNavigateToArtist,
      handleNavigateToAlbum,
      handleOpenAlbumFromSearch,
      handleOpenArtistFromSearch,
      handleOpenPlaylistFromSearch,
      handleOpenSmartPlaylistFromSearch,
      handleOpenVibeFromSearch,
      handleOpenEditorialCollection,
      handleCloseEditorialCollection,
    }),
    [
      handleCloseEditorialCollection,
      handleNavigateToAlbum,
      handleNavigateToArtist,
      handleOpenAlbumFromSearch,
      handleOpenArtistFromSearch,
      handleOpenEditorialCollection,
      handleOpenPlaylistFromSearch,
      handleOpenSmartPlaylistFromSearch,
      handleOpenVibeFromSearch,
      handleQuickAccess,
      handleSelectSection,
      handleSelectSidebarPlaylist,
      handleSelectSidebarSmartPlaylist,
      offlineResetNonce,
    ],
  );
}
