import type { Preference, SortDirection, Track, TrackListSortField } from "@hum/domain";
import { useCallback, useMemo, useRef, useState } from "react";
import { defaultApiClient } from "./api/client";
import { AppHeader } from "./components/AppHeader";
import { AppOverlays } from "./components/AppOverlays";
import { renderAppStatusGate } from "./components/AppStatusGates";
import { MainSectionView } from "./components/MainSectionView";
import { MobileTabBar } from "./components/MobileTabBar";
import { PlaybackChrome } from "./components/PlaybackChrome";
import { type NavigationSection, Sidebar } from "./components/Sidebar";
import { getInitialSectionFromRoute } from "./hooks/app-routes";
import { useAppNavigation } from "./hooks/use-app-navigation";
import {
  computeAppViewDerivedState,
  useAppActionHandlers,
  useAppTrackSync,
  useLibraryTags,
} from "./hooks/use-app-view-helpers";
import { useAuthBootstrap } from "./hooks/use-auth-bootstrap";
import { useDebouncedValue } from "./hooks/use-debounced-value";
import { useEqualizer } from "./hooks/use-equalizer";
import { FamilyModeContext, useFamilyMode } from "./hooks/use-family-mode";
import { useFileUploads } from "./hooks/use-file-uploads";
import { useGlobalShortcuts } from "./hooks/use-global-shortcuts";
import { useLibraryBrowse } from "./hooks/use-library-browse";
import { useLibraryRoots } from "./hooks/use-library-roots";
import { useLibrarySettings } from "./hooks/use-library-settings";
import { usePaginatedTracks } from "./hooks/use-paginated-tracks";
import { usePlaylistModals } from "./hooks/use-playlist-modals";
import { usePlaylists } from "./hooks/use-playlists";
import { useRecap } from "./hooks/use-recap";
import { useSmartPlaylists } from "./hooks/use-smart-playlists";
import { useTrackMutations } from "./hooks/use-track-mutations";
import { readCurrentWindowRoute, useUrlRouting } from "./hooks/use-url-routing";
import { useVibes } from "./hooks/use-vibes";
import { useOfflineBundles } from "./offline/use-offline-bundles";
import { useAudioPlayer } from "./player/use-audio-player";

export function App(): React.JSX.Element {
  const initialRoute = useMemo(() => readCurrentWindowRoute(), []);
  const [activeSection, setActiveSection] = useState<NavigationSection>(() =>
    getInitialSectionFromRoute(initialRoute),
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
  const triggerSmartPlaylistRefreshRef = useRef<() => void>(() => undefined);
  const refreshRecapRef = useRef<() => void>(() => undefined);
  const syncRecapTrackRef = useRef<(updated: Track) => void>(() => undefined);

  const debouncedSearch = useDebouncedValue(searchInput, 220);

  const auth = useAuthBootstrap({
    onLoggedOut: () => clearPlayerQueueRef.current(),
  });
  const { authState, isAuthenticated } = auth;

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
  }, []);

  const familyModeEnabledRef = useRef(false);
  const offline = useOfflineBundles({
    apiClient: defaultApiClient,
    enabled: isAuthenticated,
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
  }, [refreshBrowse, refreshPaginatedTracks, refreshTags]);

  const librarySettings = useLibrarySettings({
    isAuthenticated,
    isOnline: offline.isOnline,
    onSettingsChanged: () => {
      refreshPaginatedTracks();
      refreshBrowse();
      triggerSmartPlaylistRefreshRef.current();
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
    isAuthenticated,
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
  });

  const player = useAudioPlayer(defaultApiClient, {
    isOnline: offline.isOnline,
    isAuthenticated,
    familyMode: familyMode.enabled,
    onTrackPlayed: handleTrackPlayed,
    resolveOfflineAudioUrl: offline.resolveOfflineAudioBlobUrl,
    onQueueOfflinePlayEvent: offline.queuePlayEvent,
  });

  const recap = useRecap({
    enabled: isAuthenticated && offline.isOnline && activeSection === "recap",
    onPlayTrack: player.playTrackFromList,
  });
  refreshRecapRef.current = recap.refresh;
  syncRecapTrackRef.current = recap.syncTrack;

  const eq = useEqualizer({
    isAuthenticated,
    isOnline: offline.isOnline,
    currentTrackId: player.currentTrack?.id ?? null,
    getAudioElement: player.getAudioElement,
  });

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

  const {
    handlePreferenceChange,
    handleSaveMetadata,
    handleAttachTag,
    handleDetachTag,
    handleToggleVibe,
  } = useTrackMutations({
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

  const {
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
  } = useAppNavigation({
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
    onClearSearch: clearInlineSearch,
    onDismissOverlays: dismissAppOverlays,
  });

  const {
    handleSaveSmartPlaylist,
    handleDeleteSmartPlaylist,
    handlePlaylistCreated,
    handleDeleteManualPlaylist,
    handleLikeAndKeepLiveTrack,
    handleSelectTagFromTrack,
    handleShuffleTracks,
  } = useAppActionHandlers({
    saveSmartPlaylist: smartPlaylists.savePlaylist,
    deleteSmartPlaylist: smartPlaylists.deletePlaylist,
    deleteManualPlaylist: manualPlaylists.deletePlaylist,
    selectManualPlaylist: manualPlaylists.selectPlaylist,
    selectSmartPlaylist: smartPlaylists.selectPlaylist,
    selectVibe: vibes.selectVibe,
    setActiveSection,
    setSelectedTag,
    setActionError,
    handlePreferenceChange,
    shuffleTracksFromList: player.shuffleTracksFromList,
  });

  const playlistModals = usePlaylistModals({
    createPlaylist: manualPlaylists.createPlaylist,
    updatePlaylist: manualPlaylists.updatePlaylist,
    onPlaylistCreated: handlePlaylistCreated,
  });

  const routeState = useMemo(
    () => ({
      activeSection,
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
    }),
    [
      activeSection,
      libraryBrowse.mode,
      libraryBrowse.selectedAlbum,
      libraryBrowse.selectedArtist?.artist,
      manualPlaylists.selectedPlaylistId,
      selectedTag,
      smartPlaylists.selectedPlaylistId,
      vibes.selectedVibeId,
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

  const handlePlayWhenEmpty = useCallback((): void => {
    const libraryContext = { kind: "library", label: "Library" } as const;
    if (paginatedTracks.tracks.length > 0) {
      handleShuffleTracks(paginatedTracks.tracks, libraryContext);
      return;
    }
    if (!isAuthenticated || !offline.isOnline) {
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
  }, [handleShuffleTracks, isAuthenticated, offline.isOnline, paginatedTracks.tracks]);

  const statusGate = renderAppStatusGate({
    auth,
    activeSection,
    offline,
    player,
    eq,
    mobileSheetExpanded,
    desktopLyricsOpen,
    eqOpen,
    onMobileSheetExpandedChange: setMobileSheetExpanded,
    onDesktopLyricsOpenChange: setDesktopLyricsOpen,
    onEqOpenChange: setEqOpen,
    onSelectSection: setActiveSection,
    onPreferenceChange: handlePreferenceChange,
  });
  if (statusGate !== null) {
    return statusGate;
  }

  const {
    showLibraryTrackList,
    showBrowseView,
    isBrowseDetailOpen,
    sectionHeading,
    headerCountUnit,
    headerTrackCount,
    errorBannerMessage,
  } = computeAppViewDerivedState({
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

  return (
    <FamilyModeContext.Provider value={familyMode.enabled}>
      <div
        className={`app-shell ${player.isPlaying ? "app-shell--playing" : ""} ${player.currentTrack ? "app-shell--has-track" : ""} ${desktopLyricsOpen && player.currentTrack ? "app-shell--lyrics-open" : ""}`}
        onDragEnter={uploads.dragHandlers.onDragEnter}
        onDragOver={uploads.dragHandlers.onDragOver}
        onDragLeave={uploads.dragHandlers.onDragLeave}
        onDrop={uploads.dragHandlers.onDrop}
      >
        <div className="ambient-backdrop" aria-hidden="true" />

        <input
          ref={uploads.fileInputRef}
          type="file"
          multiple
          accept="audio/*,.mp3,.flac,.m4a,.aac,.ogg,.opus,.wav"
          className="sr-only"
          onChange={uploads.handleFileInputChange}
        />

        <Sidebar
          activeSection={activeSection}
          selectedTag={selectedTag}
          selectedPlaylistId={manualPlaylists.selectedPlaylistId}
          selectedSmartPlaylistId={smartPlaylists.selectedPlaylistId}
          tags={tags}
          playlists={manualPlaylists.playlists}
          smartPlaylists={smartPlaylists.smartPlaylists}
          libraryRootCount={libraryRoots.libraryRoots.length}
          queueCount={player.queueMetrics.upNextCount}
          offlineBundleCount={offline.bundles.length}
          pendingPreferenceCount={offline.pendingPreferences.length}
          isOnline={offline.isOnline}
          authEnabled={authState.status === "ready" ? authState.authEnabled : false}
          onSelectSection={handleSelectSection}
          onSelectTag={setSelectedTag}
          onSelectPlaylist={handleSelectSidebarPlaylist}
          onSelectSmartPlaylist={handleSelectSidebarSmartPlaylist}
          onCreatePlaylist={playlistModals.openCreate}
          onCreateSmartPlaylist={() => {
            setSelectedTag(null);
            vibes.selectVibe(null);
            manualPlaylists.selectPlaylist(null);
            smartPlaylists.openCreate();
            setActiveSection("smart-playlists");
          }}
          onOpenUniversalSearch={() => setUniversalSearchOpen(true)}
          onTriggerUpload={uploads.triggerFilePicker}
          onLogout={auth.logout}
        />

        <main ref={mainContentRef} className="main-content">
          <AppHeader
            activeSection={activeSection}
            sectionHeading={sectionHeading}
            headerTrackCount={headerTrackCount}
            headerCountUnit={headerCountUnit}
            showLibraryTrackList={showLibraryTrackList}
            showLibraryBrowseSwitcher={showLibraryBrowseSwitcher}
            libraryBrowseMode={libraryBrowse.mode}
            isBrowseDetailOpen={isBrowseDetailOpen}
            albumSortBy={libraryBrowse.albumSortBy}
            albumSortDirection={libraryBrowse.albumSortDirection}
            artistSortBy={libraryBrowse.artistSortBy}
            artistSortDirection={libraryBrowse.artistSortDirection}
            searchInputRef={searchInputRef}
            searchInput={searchInput}
            debouncedSearch={debouncedSearch}
            sortBy={sortBy}
            sortDirection={sortDirection}
            isOnline={offline.isOnline}
            pendingPreferenceCount={offline.pendingPreferences.length}
            isSyncingPreferences={offline.isSyncingPreferences}
            tags={tags}
            selectedTag={selectedTag}
            errorBannerMessage={errorBannerMessage}
            onLibraryBrowseModeChange={libraryBrowse.setMode}
            onAlbumSortByChange={libraryBrowse.setAlbumSortBy}
            onToggleAlbumSortDirection={libraryBrowse.toggleAlbumSortDirection}
            onArtistSortByChange={libraryBrowse.setArtistSortBy}
            onToggleArtistSortDirection={libraryBrowse.toggleArtistSortDirection}
            onSearchInputChange={setSearchInput}
            onSortByChange={setSortBy}
            onToggleSortDirection={() =>
              setSortDirection((prev) => (prev === "asc" ? "desc" : "asc"))
            }
            onTriggerUpload={uploads.triggerFilePicker}
            onOpenOfflineBundles={() => handleSelectSection("offline")}
            onOpenUniversalSearch={() => setUniversalSearchOpen(true)}
            onOpenSettings={() => handleSelectSection("settings")}
            onSyncPendingPreferences={() => void offline.syncPendingPreferences()}
            onSelectTag={setSelectedTag}
            librarySettings={librarySettings}
            onOpenHiddenLiveDrawer={() => setHiddenLiveDrawerOpen(true)}
            onOpenFamilyModeDrawer={familyMode.openDrawer}
            onDismissError={() => {
              setActionError(null);
              paginatedTracks.refresh();
              libraryBrowse.refresh();
            }}
          />

          <MainSectionView
            activeSection={activeSection}
            selectedTag={selectedTag}
            searchQuery={debouncedSearch}
            showBrowseView={showBrowseView}
            showLibraryTrackList={showLibraryTrackList}
            tags={tags}
            paginatedTracks={paginatedTracks}
            libraryBrowse={libraryBrowse}
            manualPlaylists={manualPlaylists}
            smartPlaylists={smartPlaylists}
            vibes={vibes}
            recap={recap}
            libraryRoots={libraryRoots}
            librarySettings={librarySettings}
            familyMode={familyMode}
            eq={eq}
            onOpenEq={() => setEqOpen(true)}
            onOpenHiddenLiveDrawer={() => setHiddenLiveDrawerOpen(true)}
            onOpenDisliked={() => handleSelectSection("disliked")}
            onSelectTagFromSettings={(tagName) => {
              setSelectedTag(tagName);
              setActiveSection("tags");
            }}
            onOpenOfflineBundles={() => handleSelectSection("offline")}
            offline={offline}
            player={player}
            onShuffleTracks={handleShuffleTracks}
            onPreferenceChange={handlePreferenceChange}
            onToggleVibe={handleToggleVibe}
            onSelectTagFromTrack={handleSelectTagFromTrack}
            onEditMetadata={setEditingTrack}
            onAddToPlaylist={playlistModals.openAddToPlaylist}
            onOpenCreateManualPlaylist={playlistModals.openCreate}
            onOpenEditManualPlaylist={playlistModals.openEdit}
            onDeleteManualPlaylist={handleDeleteManualPlaylist}
            onSaveSmartPlaylist={handleSaveSmartPlaylist}
            onDeleteSmartPlaylist={handleDeleteSmartPlaylist}
            onSaveSmartPlaylistAsManual={playlistModals.openSaveSmartPlaylist}
            onSaveVibeAsManual={playlistModals.openSaveVibe}
            onSaveQueueAsManual={playlistModals.openSaveQueue}
            showQuickAccess={debouncedSearch.trim().length === 0}
            offlineResetNonce={offlineResetNonce}
            onQuickAccess={handleQuickAccess}
            onNavigateToArtist={handleNavigateToArtist}
            onNavigateToAlbum={handleNavigateToAlbum}
          />
        </main>

        <PlaybackChrome
          player={player}
          eq={eq}
          isOnline={offline.isOnline}
          isAuthenticated={isAuthenticated}
          mobileSheetExpanded={mobileSheetExpanded}
          desktopLyricsOpen={desktopLyricsOpen}
          eqOpen={eqOpen}
          getCachedLyrics={offline.getCachedLyrics}
          onMobileSheetExpandedChange={setMobileSheetExpanded}
          onToggleDesktopLyrics={() => setDesktopLyricsOpen((prev) => !prev)}
          onCloseDesktopLyrics={() => setDesktopLyricsOpen(false)}
          onToggleEq={() => setEqOpen((prev) => !prev)}
          onOpenEq={() => setEqOpen(true)}
          onCloseEq={() => setEqOpen(false)}
          onPreferenceChange={handlePreferenceChange}
          onToggleVibe={handleToggleVibe}
          onEditMetadata={setEditingTrack}
          onAddToPlaylist={playlistModals.openAddToPlaylist}
          onSaveQueueAsPlaylist={playlistModals.openSaveQueue}
          onOpenQueue={() => handleSelectSection("queue")}
          onPlayWhenEmpty={handlePlayWhenEmpty}
          onNavigateToArtist={handleNavigateToArtist}
          onNavigateToAlbum={handleNavigateToAlbum}
        />

        <MobileTabBar
          activeSection={activeSection}
          offlineBundleCount={offline.bundles.length}
          isOnline={offline.isOnline}
          onSelectSection={handleSelectSection}
          onClearTag={() => setSelectedTag(null)}
        />

        <AppOverlays
          editingTrack={editingTrack}
          hiddenLiveDrawerOpen={hiddenLiveDrawerOpen}
          universalSearchOpen={universalSearchOpen}
          isAuthenticated={isAuthenticated}
          isOnline={offline.isOnline}
          activeTrackId={player.currentTrack?.id ?? null}
          librarySettings={librarySettings}
          familyMode={familyMode}
          manualPlaylists={manualPlaylists}
          playlistModals={playlistModals}
          uploads={uploads}
          onCloseMetadataDrawer={() => setEditingTrack(null)}
          onCloseHiddenLiveDrawer={() => setHiddenLiveDrawerOpen(false)}
          onCloseUniversalSearch={() => setUniversalSearchOpen(false)}
          onSaveMetadata={handleSaveMetadata}
          onAttachTag={handleAttachTag}
          onDetachTag={handleDetachTag}
          onToggleVibe={handleToggleVibe}
          onPreferenceChange={handlePreferenceChange}
          onSetContentRating={async (trackId, rating) => {
            await familyMode.setTrackContentRating(trackId, rating);
          }}
          onLikeAndKeepLiveTrack={handleLikeAndKeepLiveTrack}
          onPlayTrack={(track, contextTracks, contextSource) =>
            player.playTrackFromList(track, contextTracks, contextSource)
          }
          onPlayTrackNext={player.playTrackNext}
          onEnqueueTrack={player.enqueueTrack}
          onOpenAlbumFromSearch={handleOpenAlbumFromSearch}
          onOpenArtistFromSearch={handleOpenArtistFromSearch}
          onOpenPlaylistFromSearch={handleOpenPlaylistFromSearch}
          onOpenSmartPlaylistFromSearch={handleOpenSmartPlaylistFromSearch}
          onOpenVibeFromSearch={handleOpenVibeFromSearch}
        />
      </div>
    </FamilyModeContext.Provider>
  );
}
