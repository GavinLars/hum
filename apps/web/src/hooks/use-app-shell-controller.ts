import {
  DEFAULT_PROFILE_ID,
  type EditorialCollectionId,
  type Preference,
  type SortDirection,
  type Track,
  type TrackListSortField,
} from "@hum/domain";
import { useCallback, useMemo, useRef, useState } from "react";
import { defaultApiClient } from "../api/client";
import type { NavigationSection } from "../components/Sidebar";
import { useOfflineBundles } from "../offline/use-offline-bundles";
import { useAudioPlayer } from "../player/use-audio-player";
import { getInitialSectionFromRoute } from "./app-routes";
import { useAppNavigation } from "./use-app-navigation";
import {
  buildRouteStateSnapshot,
  computeAppViewDerivedState,
  useAppActionHandlers,
  useAppTrackSync,
  useLibraryTags,
  usePlayWhenEmpty,
} from "./use-app-view-helpers";
import { useAuthBootstrap } from "./use-auth-bootstrap";
import { useDebouncedValue } from "./use-debounced-value";
import { useEqualizer } from "./use-equalizer";
import { useFamilyMode } from "./use-family-mode";
import { useFileUploads } from "./use-file-uploads";
import { useGlobalShortcuts } from "./use-global-shortcuts";
import { useHomeFeed } from "./use-home-feed";
import { useLibraryBrowse } from "./use-library-browse";
import { useLibraryRoots } from "./use-library-roots";
import { useLibrarySettings } from "./use-library-settings";
import { usePaginatedTracks } from "./use-paginated-tracks";
import { usePlaylistModals } from "./use-playlist-modals";
import { usePlaylists } from "./use-playlists";
import { useRecap } from "./use-recap";
import { useSmartPlaylists } from "./use-smart-playlists";
import { useTrackMutations } from "./use-track-mutations";
import { readCurrentWindowRoute, useUrlRouting } from "./use-url-routing";
import { useVibes } from "./use-vibes";

/**
 * Coordinates top-level application state, domain hooks, URL routing, and multi-user Profile
 * switching so `App.tsx` stays focused on shell layout composition.
 */
export function useAppShellController() {
  const initialRoute = useMemo(() => readCurrentWindowRoute(), []);
  const [activeSection, setActiveSection] = useState<NavigationSection>(() =>
    getInitialSectionFromRoute(initialRoute),
  );
  const [selectedEditorialCollectionId, setSelectedEditorialCollectionId] =
    useState<EditorialCollectionId | null>(() =>
      initialRoute.kind === "collection" ? initialRoute.id : null,
    );
  const [selectedTag, setSelectedTag] = useState<string | null>(() =>
    initialRoute.kind === "tags" ? initialRoute.tag : null,
  );
  const [searchInput, setSearchInput] = useState("");
  const [sortBy, setSortBy] = useState<TrackListSortField>("addedAt");
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");
  const [editingTrack, setEditingTrack] = useState<Track | null>(null);
  const [mobileSheetExpanded, setMobileSheetExpanded] = useState(false);
  const [desktopLyricsOpen, setDesktopLyricsOpen] = useState(false);
  const [eqOpen, setEqOpen] = useState(false);
  const [hiddenLiveDrawerOpen, setHiddenLiveDrawerOpen] = useState(false);
  const [universalSearchOpen, setUniversalSearchOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const mainContentRef = useRef<HTMLElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const syncTrackRef = useRef<(updated: Track) => void>(() => undefined);
  const clearPlayerQueueRef = useRef<() => void>(() => undefined);
  const prepareProfileSwitchRef = useRef<() => void>(() => undefined);
  const handleProfileSwitchedRef = useRef<() => void>(() => undefined);
  const triggerSmartPlaylistRefreshRef = useRef<() => void>(() => undefined);
  const refreshRecapRef = useRef<() => void>(() => undefined);
  const syncRecapTrackRef = useRef<(updated: Track) => void>(() => undefined);
  const refreshHomeRef = useRef<() => void>(() => undefined);
  const syncHomeTrackRef = useRef<(updated: Track) => void>(() => undefined);

  const debouncedSearch = useDebouncedValue(searchInput, 220);

  const activeProfileIdRef = useRef<string>(DEFAULT_PROFILE_ID);
  const isImpersonatingRef = useRef<boolean>(false);
  const resetAccountViewsRef = useRef<() => void>(() => undefined);

  const auth = useAuthBootstrap({
    onLoggedOut: () => {
      clearPlayerQueueRef.current();
      resetAccountViewsRef.current();
    },
    onBeforeProfileSwitch: () => prepareProfileSwitchRef.current(),
    onEffectiveProfileChanged: (nextProfileId) => {
      activeProfileIdRef.current = nextProfileId;
      handleProfileSwitchedRef.current();
    },
  });
  const { authState, isAuthenticated, isAdmin, activeProfileId } = auth;
  activeProfileIdRef.current = activeProfileId;
  isImpersonatingRef.current = auth.isImpersonating;

  const handlePreferencesSynced = useCallback((syncedTracks: readonly Track[]): void => {
    for (const track of syncedTracks) {
      syncTrackRef.current(track);
    }
    triggerSmartPlaylistRefreshRef.current();
  }, []);

  const handlePlayEventsSynced = useCallback((syncedTracks: readonly Track[]): void => {
    for (const track of syncedTracks) {
      syncTrackRef.current(track);
    }
    refreshRecapRef.current();
    refreshHomeRef.current();
  }, []);

  const familyModeEnabledRef = useRef(false);
  const offline = useOfflineBundles({
    apiClient: defaultApiClient,
    enabled: isAuthenticated && !auth.isImpersonating,
    activeProfileId,
    getActiveProfileId: () => activeProfileIdRef.current,
    getFamilyMode: () => familyModeEnabledRef.current,
    onPreferencesSynced: handlePreferencesSynced,
    onPlayEventsSynced: handlePlayEventsSynced,
  });

  const { tags, refreshTags } = useLibraryTags(isAuthenticated, offline.isOnline);

  const manualPlaylists = usePlaylists({
    isAuthenticated,
    isOnline: offline.isOnline,
    isActiveSection: activeSection === "smart-playlists",
    getBundleForPlaylist: offline.getBundleForPlaylist,
    getBundleTracks: offline.getBundleTracks,
  });

  const smartPlaylists = useSmartPlaylists({
    isAuthenticated,
    isOnline: offline.isOnline,
    isActiveSection: activeSection === "smart-playlists",
    getBundleForSmartPlaylist: offline.getBundleForSmartPlaylist,
    getBundleTracks: offline.getBundleTracks,
  });

  const vibes = useVibes({
    isAuthenticated,
    isOnline: offline.isOnline,
    isActiveSection: activeSection === "smart-playlists",
    getBundleForVibe: offline.getBundleForVibe,
    getBundleTracks: offline.getBundleTracks,
  });

  triggerSmartPlaylistRefreshRef.current = () => {
    smartPlaylists.triggerTracksRefresh();
    vibes.triggerTracksRefresh();
  };

  const activePreferenceFilter: Preference | undefined =
    activeSection === "liked" ? "liked" : activeSection === "disliked" ? "disliked" : undefined;

  const trackQueryFilter = useMemo(
    () => ({
      searchQuery: debouncedSearch,
      preference: activePreferenceFilter,
      tag: selectedTag ?? undefined,
      sortBy,
      sortDirection,
    }),
    [activePreferenceFilter, debouncedSearch, selectedTag, sortBy, sortDirection],
  );

  const paginatedTracks = usePaginatedTracks(trackQueryFilter, isAuthenticated && offline.isOnline);
  const replacePaginatedTrack = paginatedTracks.replaceTrack;
  const prependPaginatedTrack = paginatedTracks.prependTrack;
  const refreshPaginatedTracks = paginatedTracks.refresh;
  const syncManualPlaylistTrack = manualPlaylists.syncTrack;
  const syncSmartPlaylistTrack = smartPlaylists.syncTrack;
  const syncVibeTrack = vibes.syncTrack;

  const showLibraryBrowseSwitcher = activeSection === "library" && selectedTag === null;
  const libraryBrowse = useLibraryBrowse({
    searchQuery: debouncedSearch,
    enabled: isAuthenticated && offline.isOnline && showLibraryBrowseSwitcher,
  });
  const syncBrowseTrack = libraryBrowse.syncTrack;
  const refreshBrowse = libraryBrowse.refresh;

  const refreshLibrarySettingsRef = useRef<() => void>(() => undefined);
  const hideLiveRecordingsRef = useRef(false);

  const handleLibraryChanged = useCallback((): void => {
    refreshPaginatedTracks();
    refreshTags();
    refreshBrowse();
    triggerSmartPlaylistRefreshRef.current();
    refreshLibrarySettingsRef.current();
    refreshHomeRef.current();
  }, [refreshBrowse, refreshPaginatedTracks, refreshTags]);

  const librarySettings = useLibrarySettings({
    isAuthenticated,
    isOnline: offline.isOnline,
    onSettingsChanged: () => {
      refreshPaginatedTracks();
      refreshBrowse();
      triggerSmartPlaylistRefreshRef.current();
      refreshHomeRef.current();
    },
  });
  refreshLibrarySettingsRef.current = librarySettings.refresh;
  hideLiveRecordingsRef.current = librarySettings.hideLiveRecordings;
  familyModeEnabledRef.current = librarySettings.familyMode;

  const familyMode = useFamilyMode({
    isAuthenticated,
    isOnline: offline.isOnline,
    librarySettings,
    onTrackUpdated: (updated) => syncTrackRef.current(updated),
    onLibraryChanged: handleLibraryChanged,
  });

  const libraryRoots = useLibraryRoots({
    isAuthenticated: isAuthenticated && isAdmin,
    isOnline: offline.isOnline,
    isActiveSection: activeSection === "settings",
    onLibraryChanged: handleLibraryChanged,
  });

  const { handleTrackPlayed, createSyncTrackEverywhere } = useAppTrackSync({
    replacePaginatedTrack,
    syncManualPlaylistTrack,
    syncSmartPlaylistTrack,
    syncVibeTrack,
    syncBrowseTrack,
    syncRecapTrackRef,
    syncHomeTrackRef,
  });

  const eqLoudnessStateRef = useRef({
    eqEnabled: false,
    loudnessNormalizationEnabled: false,
  });

  const player = useAudioPlayer(defaultApiClient, {
    profileId: activeProfileId,
    isOnline: offline.isOnline,
    isAuthenticated,
    familyMode: familyMode.enabled,
    crossfadeSeconds: librarySettings.crossfadeSeconds,
    smartCrossfade: librarySettings.smartCrossfade,
    getEqLoudnessState: () => eqLoudnessStateRef.current,
    onTrackPlayed: handleTrackPlayed,
    resolveOfflineAudioUrl: offline.resolveOfflineAudioBlobUrl,
    onQueueOfflinePlayEvent: offline.queuePlayEvent,
  });

  const home = useHomeFeed({
    profileId: activeProfileId,
    isAuthenticated,
    isOnline: offline.isOnline,
    isActiveSection: activeSection === "home",
    onPlayTrack: player.playTrackFromList,
    onActionError: setActionError,
  });
  refreshHomeRef.current = home.refresh;
  syncHomeTrackRef.current = home.syncTrack;

  const recap = useRecap({
    profileId: activeProfileId,
    enabled: isAuthenticated && offline.isOnline && activeSection === "recap",
    onPlayTrack: player.playTrackFromList,
  });
  refreshRecapRef.current = recap.refresh;
  syncRecapTrackRef.current = recap.syncTrack;

  const eq = useEqualizer({
    profileId: activeProfileId,
    isAuthenticated,
    isAdmin,
    isOnline: offline.isOnline,
    currentTrackId: player.currentTrack?.id ?? null,
    getAudioElement: player.getAudioElement,
    webAudioEngine: player.webAudioEngine,
  });
  eqLoudnessStateRef.current = {
    eqEnabled: eq.enabled,
    loudnessNormalizationEnabled: eq.loudnessNormalizationEnabled,
  };

  clearPlayerQueueRef.current = player.stopAndClearQueue;

  const syncPlayerTrack = player.syncTrack;
  const syncOfflineCachedTrack = offline.syncCachedTrack;
  const queueOfflinePreference = offline.queuePreference;
  const isOnline = offline.isOnline;

  const syncTrackEverywhere = useMemo(
    () =>
      createSyncTrackEverywhere({
        syncPlayerTrack,
        syncOfflineCachedTrack,
        setEditingTrack,
      }),
    [createSyncTrackEverywhere, syncOfflineCachedTrack, syncPlayerTrack],
  );

  syncTrackRef.current = syncTrackEverywhere;

  const uploads = useFileUploads({
    onTrackUploaded: prependPaginatedTrack,
  });

  const triggerDynamicPlaylistsRefresh = useCallback((): void => {
    triggerSmartPlaylistRefreshRef.current();
    refreshLibrarySettingsRef.current();
    if (hideLiveRecordingsRef.current) {
      refreshPaginatedTracks();
      refreshBrowse();
    }
  }, [refreshBrowse, refreshPaginatedTracks]);

  const trackMutations = useTrackMutations({
    isAuthenticated,
    isOnline,
    syncTrackEverywhere,
    queueOfflinePreference,
    refreshTags,
    triggerDynamicPlaylistsRefresh,
    onActionError: setActionError,
  });

  const clearInlineSearch = useCallback((): void => {
    setSearchInput("");
  }, []);

  const dismissAppOverlays = useCallback((): void => {
    setMobileSheetExpanded(false);
    setDesktopLyricsOpen(false);
    setEqOpen(false);
    setHiddenLiveDrawerOpen(false);
    setUniversalSearchOpen(false);
    familyMode.closeDrawer();
  }, [familyMode.closeDrawer]);

  prepareProfileSwitchRef.current = () => {
    eq.flushPendingSaves();
    player.prepareForProfileSwitch();
  };

  resetAccountViewsRef.current = () => {
    setActionError(null);
    setEditingTrack(null);
    dismissAppOverlays();
    setSelectedTag(null);
    setSelectedEditorialCollectionId(null);
    setSearchInput("");
    manualPlaylists.selectPlaylist(null);
    smartPlaylists.selectPlaylist(null);
    smartPlaylists.closeBuilder();
    vibes.selectVibe(null);
    libraryBrowse.resetToRoot();
  };

  handleProfileSwitchedRef.current = () => {
    resetAccountViewsRef.current();
    manualPlaylists.refreshList();
    smartPlaylists.refreshList();
    vibes.triggerTracksRefresh();
    librarySettings.refresh();
    refreshPaginatedTracks();
    refreshBrowse();
    home.refresh();
    recap.refresh();
    if (offline.isOnline && isAuthenticated && !isImpersonatingRef.current) {
      void offline.syncPendingPreferences();
      void offline.syncPendingPlayEvents();
    }
  };

  const navigation = useAppNavigation({
    mainContentRef,
    setActiveSection,
    setSelectedTag,
    closeSmartPlaylistBuilder: smartPlaylists.closeBuilder,
    resetLibraryBrowseToRoot: libraryBrowse.resetToRoot,
    openAlbumByKey: libraryBrowse.openAlbumByKey,
    openArtistByName: libraryBrowse.openArtistByName,
    selectManualPlaylist: manualPlaylists.selectPlaylist,
    selectSmartPlaylist: smartPlaylists.selectPlaylist,
    selectVibe: vibes.selectVibe,
    selectEditorialCollection: setSelectedEditorialCollectionId,
    onClearSearch: clearInlineSearch,
    onDismissOverlays: dismissAppOverlays,
  });

  const actionHandlers = useAppActionHandlers({
    saveSmartPlaylist: smartPlaylists.savePlaylist,
    deleteSmartPlaylist: smartPlaylists.deletePlaylist,
    deleteManualPlaylist: manualPlaylists.deletePlaylist,
    selectManualPlaylist: manualPlaylists.selectPlaylist,
    selectSmartPlaylist: smartPlaylists.selectPlaylist,
    selectVibe: vibes.selectVibe,
    setActiveSection,
    setSelectedTag,
    setActionError,
    handlePreferenceChange: trackMutations.handlePreferenceChange,
    shuffleTracksFromList: player.shuffleTracksFromList,
  });

  const playlistModals = usePlaylistModals({
    createPlaylist: manualPlaylists.createPlaylist,
    updatePlaylist: manualPlaylists.updatePlaylist,
    onPlaylistCreated: actionHandlers.handlePlaylistCreated,
  });

  const routeState = useMemo(
    () =>
      buildRouteStateSnapshot({
        activeSection,
        selectedEditorialCollectionId,
        selectedTag,
        libraryBrowse,
        manualPlaylists,
        smartPlaylists,
        vibes,
      }),
    [
      activeSection,
      libraryBrowse,
      manualPlaylists,
      selectedEditorialCollectionId,
      selectedTag,
      smartPlaylists,
      vibes,
    ],
  );

  useUrlRouting({
    enabled: isAuthenticated,
    mainContentRef,
    routeState,
    setActiveSection,
    setSelectedTag,
    setLibraryBrowseMode: libraryBrowse.setMode,
    openAlbumByKey: libraryBrowse.openAlbumByKey,
    openArtistByName: libraryBrowse.openArtistByName,
    resetLibraryBrowseToRoot: libraryBrowse.resetToRoot,
    selectManualPlaylist: manualPlaylists.selectPlaylist,
    selectSmartPlaylist: smartPlaylists.selectPlaylist,
    selectVibe: vibes.selectVibe,
    selectEditorialCollection: setSelectedEditorialCollectionId,
    closeSmartPlaylistBuilder: smartPlaylists.closeBuilder,
  });

  const handleToggleUniversalSearch = useCallback((): void => {
    setUniversalSearchOpen((prev) => !prev);
  }, []);

  useGlobalShortcuts({
    enabled: isAuthenticated || authState.status === "offline-local",
    isAuthenticated,
    hasCurrentTrack: player.currentTrack !== null,
    onTogglePlayPause: player.togglePlayPause,
    onToggleUniversalSearch: handleToggleUniversalSearch,
  });

  const handlePlayWhenEmpty = usePlayWhenEmpty({
    isAuthenticated,
    isOnline: offline.isOnline,
    tracks: paginatedTracks.tracks,
    handleShuffleTracks: actionHandlers.handleShuffleTracks,
  });

  const derived = computeAppViewDerivedState({
    activeSection,
    selectedTag,
    showLibraryBrowseSwitcher,
    isOnline: offline.isOnline,
    actionError,
    libraryBrowse,
    paginatedTracks,
    manualPlaylists,
    smartPlaylists,
    vibes,
  });

  return {
    activeSection,
    setActiveSection,
    selectedEditorialCollectionId,
    selectedTag,
    setSelectedTag,
    searchInput,
    setSearchInput,
    debouncedSearch,
    sortBy,
    setSortBy,
    sortDirection,
    setSortDirection,
    editingTrack,
    setEditingTrack,
    mobileSheetExpanded,
    setMobileSheetExpanded,
    desktopLyricsOpen,
    setDesktopLyricsOpen,
    eqOpen,
    setEqOpen,
    hiddenLiveDrawerOpen,
    setHiddenLiveDrawerOpen,
    universalSearchOpen,
    setUniversalSearchOpen,
    setActionError,
    mainContentRef,
    searchInputRef,
    auth,
    offline,
    tags,
    manualPlaylists,
    smartPlaylists,
    vibes,
    paginatedTracks,
    showLibraryBrowseSwitcher,
    libraryBrowse,
    librarySettings,
    familyMode,
    libraryRoots,
    player,
    home,
    recap,
    eq,
    uploads,
    trackMutations,
    navigation,
    actionHandlers,
    playlistModals,
    handleLibraryChanged,
    handlePlayWhenEmpty,
    derived,
  };
}
