import type { VibeId } from "@hum/domain";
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
  readonly selectManualPlaylist: (playlistId: string | null) => void;
  readonly selectSmartPlaylist: (playlistId: string | null) => void;
  readonly selectVibe: (vibeId: VibeId | null) => void;
}

export interface AppNavigationHandlers {
  readonly offlineResetNonce: number;
  readonly handleSelectSection: (section: NavigationSection) => void;
  readonly handleSelectSidebarPlaylist: (playlistId: string | null) => void;
  readonly handleSelectSidebarSmartPlaylist: (playlistId: string | null) => void;
  readonly handleQuickAccess: (target: QuickAccessTarget) => void;
}

export function useAppNavigation({
  mainContentRef,
  setActiveSection,
  setSelectedTag,
  closeSmartPlaylistBuilder,
  resetLibraryBrowseToRoot,
  selectManualPlaylist,
  selectSmartPlaylist,
  selectVibe,
}: UseAppNavigationOptions): AppNavigationHandlers {
  const [offlineResetNonce, setOfflineResetNonce] = useState(0);

  const handleSelectSection = useCallback(
    (section: NavigationSection): void => {
      if (section !== "tags") {
        setSelectedTag(null);
      }
      closeSmartPlaylistBuilder();
      if (section === "library") {
        resetLibraryBrowseToRoot();
      } else if (section === "smart-playlists") {
        selectManualPlaylist(null);
        selectSmartPlaylist(null);
        selectVibe(null);
      } else if (section === "offline") {
        setOfflineResetNonce((prev) => prev + 1);
      }
      setActiveSection(section);
      scrollMainContentToTop(mainContentRef.current);
    },
    [
      closeSmartPlaylistBuilder,
      mainContentRef,
      resetLibraryBrowseToRoot,
      selectManualPlaylist,
      selectSmartPlaylist,
      selectVibe,
      setActiveSection,
      setSelectedTag,
    ],
  );

  const handleSelectSidebarPlaylist = useCallback(
    (playlistId: string | null): void => {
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
      selectManualPlaylist,
      selectSmartPlaylist,
      selectVibe,
      setActiveSection,
    ],
  );

  const handleSelectSidebarSmartPlaylist = useCallback(
    (playlistId: string | null): void => {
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
      selectManualPlaylist,
      selectSmartPlaylist,
      selectVibe,
      setActiveSection,
    ],
  );

  const handleQuickAccess = useCallback(
    (target: QuickAccessTarget): void => {
      setSelectedTag(null);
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
      selectManualPlaylist,
      selectSmartPlaylist,
      selectVibe,
      setActiveSection,
      setSelectedTag,
    ],
  );

  return useMemo(
    (): AppNavigationHandlers => ({
      offlineResetNonce,
      handleSelectSection,
      handleSelectSidebarPlaylist,
      handleSelectSidebarSmartPlaylist,
      handleQuickAccess,
    }),
    [
      handleQuickAccess,
      handleSelectSection,
      handleSelectSidebarPlaylist,
      handleSelectSidebarSmartPlaylist,
      offlineResetNonce,
    ],
  );
}
