import type { EditorialCollectionId, VibeId } from "@hum/domain";
import { type RefObject, useCallback, useEffect, useRef } from "react";
import type { NavigationSection } from "../components/Sidebar";
import {
  type AppRoute,
  type RouteStateSnapshot,
  deriveAppRouteFromState,
  formatAppRoute,
  parseAppRoute,
} from "./app-routes";
import type { LibraryBrowseMode } from "./library-browse-state";
import { scrollMainContentToTop } from "./use-app-navigation";

export interface UseUrlRoutingOptions {
  readonly enabled: boolean;
  readonly mainContentRef: RefObject<HTMLElement | null>;
  readonly routeState: RouteStateSnapshot;
  readonly setActiveSection: (section: NavigationSection) => void;
  readonly setSelectedTag: (tagName: string | null) => void;
  readonly setLibraryBrowseMode: (mode: LibraryBrowseMode) => void;
  readonly openAlbumByKey: (albumName: string, artist?: string | null) => void;
  readonly openArtistByName: (artistName: string) => void;
  readonly resetLibraryBrowseToRoot: () => void;
  readonly selectManualPlaylist: (playlistId: string | null) => void;
  readonly selectSmartPlaylist: (playlistId: string | null) => void;
  readonly selectVibe: (vibeId: VibeId | null) => void;
  readonly selectEditorialCollection: (collectionId: EditorialCollectionId | null) => void;
  readonly closeSmartPlaylistBuilder: () => void;
}

export function readCurrentWindowRoute(): AppRoute {
  if (typeof window === "undefined") {
    return { kind: "home" };
  }
  return parseAppRoute(window.location.pathname, window.location.search);
}

/**
 * Synchronizes React navigation/detail state with browser history (`pushState`/`popstate`)
 * so Back/Forward navigation, bookmarks, and full reloads restore the exact view.
 */
export function useUrlRouting({
  enabled,
  mainContentRef,
  routeState,
  setActiveSection,
  setSelectedTag,
  setLibraryBrowseMode,
  openAlbumByKey,
  openArtistByName,
  resetLibraryBrowseToRoot,
  selectManualPlaylist,
  selectSmartPlaylist,
  selectVibe,
  selectEditorialCollection,
  closeSmartPlaylistBuilder,
}: UseUrlRoutingOptions): void {
  const hasHydratedRef = useRef(false);
  const skipNextPushUrlRef = useRef<string | null>(null);
  const lastCommittedUrlRef = useRef<string | null>(null);

  const applyRouteToState = useCallback(
    (route: AppRoute): void => {
      closeSmartPlaylistBuilder();
      switch (route.kind) {
        case "home":
          setSelectedTag(null);
          selectEditorialCollection(null);
          selectManualPlaylist(null);
          selectSmartPlaylist(null);
          selectVibe(null);
          setActiveSection("home");
          break;
        case "collection":
          setSelectedTag(null);
          selectManualPlaylist(null);
          selectSmartPlaylist(null);
          selectVibe(null);
          selectEditorialCollection(route.id);
          setActiveSection("home");
          break;
        case "library":
          setSelectedTag(null);
          selectEditorialCollection(null);
          selectManualPlaylist(null);
          selectSmartPlaylist(null);
          selectVibe(null);
          resetLibraryBrowseToRoot();
          setLibraryBrowseMode(route.tab);
          setActiveSection("library");
          break;
        case "album":
          setSelectedTag(null);
          selectEditorialCollection(null);
          selectManualPlaylist(null);
          selectSmartPlaylist(null);
          selectVibe(null);
          openAlbumByKey(route.album, route.artist);
          setActiveSection("library");
          break;
        case "artist":
          setSelectedTag(null);
          selectEditorialCollection(null);
          selectManualPlaylist(null);
          selectSmartPlaylist(null);
          selectVibe(null);
          openArtistByName(route.name);
          setActiveSection("library");
          break;
        case "playlists":
          setSelectedTag(null);
          selectEditorialCollection(null);
          selectManualPlaylist(null);
          selectSmartPlaylist(null);
          selectVibe(null);
          setActiveSection("smart-playlists");
          break;
        case "playlist":
          setSelectedTag(null);
          selectEditorialCollection(null);
          selectSmartPlaylist(null);
          selectVibe(null);
          selectManualPlaylist(route.id);
          setActiveSection("smart-playlists");
          break;
        case "smart-playlist":
          setSelectedTag(null);
          selectEditorialCollection(null);
          selectManualPlaylist(null);
          selectVibe(null);
          selectSmartPlaylist(route.id);
          setActiveSection("smart-playlists");
          break;
        case "vibe":
          setSelectedTag(null);
          selectEditorialCollection(null);
          selectManualPlaylist(null);
          selectSmartPlaylist(null);
          selectVibe(route.id);
          setActiveSection("smart-playlists");
          break;
        case "recap":
          setSelectedTag(null);
          selectEditorialCollection(null);
          setActiveSection("recap");
          break;
        case "offline":
          setSelectedTag(null);
          selectEditorialCollection(null);
          setActiveSection("offline");
          break;
        case "settings":
          setSelectedTag(null);
          selectEditorialCollection(null);
          setActiveSection("settings");
          break;
        case "queue":
          setSelectedTag(null);
          selectEditorialCollection(null);
          setActiveSection("queue");
          break;
        case "liked":
          setSelectedTag(null);
          selectEditorialCollection(null);
          setActiveSection("liked");
          break;
        case "disliked":
          setSelectedTag(null);
          selectEditorialCollection(null);
          setActiveSection("disliked");
          break;
        case "tags":
          selectEditorialCollection(null);
          selectManualPlaylist(null);
          selectSmartPlaylist(null);
          selectVibe(null);
          setSelectedTag(route.tag);
          setActiveSection("tags");
          break;
      }
    },
    [
      closeSmartPlaylistBuilder,
      openAlbumByKey,
      openArtistByName,
      resetLibraryBrowseToRoot,
      selectEditorialCollection,
      selectManualPlaylist,
      selectSmartPlaylist,
      selectVibe,
      setActiveSection,
      setLibraryBrowseMode,
      setSelectedTag,
    ],
  );

  // Hydrate initial route from window.location once on mount.
  useEffect(() => {
    if (hasHydratedRef.current || typeof window === "undefined") {
      return;
    }
    hasHydratedRef.current = true;
    const initialRoute = readCurrentWindowRoute();
    const canonicalUrl = formatAppRoute(initialRoute);
    skipNextPushUrlRef.current = canonicalUrl;
    lastCommittedUrlRef.current = canonicalUrl;
    applyRouteToState(initialRoute);
  }, [applyRouteToState]);

  // Listen to browser Back/Forward navigation.
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const handlePopState = (): void => {
      const nextRoute = readCurrentWindowRoute();
      const nextUrl = formatAppRoute(nextRoute);
      skipNextPushUrlRef.current = nextUrl;
      lastCommittedUrlRef.current = nextUrl;
      applyRouteToState(nextRoute);
      scrollMainContentToTop(mainContentRef.current);
    };
    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, [applyRouteToState, mainContentRef]);

  // Push browser URL whenever app navigation state changes.
  const derivedRoute = deriveAppRouteFromState(routeState);
  const derivedUrl = formatAppRoute(derivedRoute);

  useEffect(() => {
    if (!enabled || !hasHydratedRef.current || typeof window === "undefined") {
      return;
    }
    if (skipNextPushUrlRef.current === derivedUrl) {
      skipNextPushUrlRef.current = null;
      return;
    }
    if (lastCommittedUrlRef.current === derivedUrl) {
      return;
    }
    const currentBrowserUrl = `${window.location.pathname}${window.location.search}`;
    if (currentBrowserUrl === derivedUrl) {
      lastCommittedUrlRef.current = derivedUrl;
      return;
    }
    lastCommittedUrlRef.current = derivedUrl;
    window.history.pushState(null, "", derivedUrl);
  }, [derivedUrl, enabled]);
}
