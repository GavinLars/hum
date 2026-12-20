import type {
  PlaylistSummary,
  Preference,
  SmartPlaylist,
  SortDirection,
  Tag,
  Track,
  TrackListSortField,
} from "@hum/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type CreateSmartPlaylistInput, defaultApiClient } from "./api/client";
import {
  AppHeader,
  computeHeaderTrackCount,
  computeSectionHeading,
  isLibraryTrackSection,
} from "./components/AppHeader";
import { AppOverlays } from "./components/AppOverlays";
import { AuthGate } from "./components/AuthGate";
import { MainSectionView } from "./components/MainSectionView";
import { MobileTabBar } from "./components/MobileTabBar";
import { OfflineLocalShell } from "./components/OfflineLocalShell";
import { PlaybackChrome } from "./components/PlaybackChrome";
import { type NavigationSection, Sidebar } from "./components/Sidebar";
import { useAppNavigation } from "./hooks/use-app-navigation";
import { useAuthBootstrap } from "./hooks/use-auth-bootstrap";
import { useDebouncedValue } from "./hooks/use-debounced-value";
import { useEqualizer } from "./hooks/use-equalizer";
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
import { useVibes } from "./hooks/use-vibes";
import { useOfflineBundles } from "./offline/use-offline-bundles";
import { shuffleArray } from "./player/playback-queue";
import { useAudioPlayer } from "./player/use-audio-player";

export function App(): React.JSX.Element {
  const [activeSection, setActiveSection] = useState<NavigationSection>("library");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [sortBy, setSortBy] = useState<TrackListSortField>("addedAt");
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");
  const [tags, setTags] = useState<readonly Tag[]>([]);
  const [editingTrack, setEditingTrack] = useState<Track | null>(null);
  const [mobileSheetExpanded, setMobileSheetExpanded] = useState(false);
  const [desktopLyricsOpen, setDesktopLyricsOpen] = useState(false);
  const [eqOpen, setEqOpen] = useState(false);
  const [hiddenLiveDrawerOpen, setHiddenLiveDrawerOpen] = useState(false);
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

  const offline = useOfflineBundles({
    apiClient: defaultApiClient,
    enabled: isAuthenticated,
    onPreferencesSynced: handlePreferencesSynced,
    onPlayEventsSynced: handlePlayEventsSynced,
  });

  const refreshTags = useCallback((): void => {
    if (!isAuthenticated || !offline.isOnline) {
      return;
    }
    void defaultApiClient
      .listTags()
      .then((items) => setTags(items))
      .catch(() => {
        // Non-fatal; tag list can reload on next mutation.
      });
  }, [isAuthenticated, offline.isOnline]);

  useEffect(() => {
    refreshTags();
  }, [refreshTags]);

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

  const libraryRoots = useLibraryRoots({
    isAuthenticated,
    isOnline: offline.isOnline,
    isActiveSection: activeSection === "library-roots",
    onLibraryChanged: handleLibraryChanged,
  });

  const handleTrackPlayed = useCallback(
    (updated: Track): void => {
      replacePaginatedTrack(updated);
      syncManualPlaylistTrack(updated);
      syncSmartPlaylistTrack(updated);
      syncVibeTrack(updated);
      syncBrowseTrack(updated);
      syncRecapTrackRef.current(updated);
    },
    [
      replacePaginatedTrack,
      syncBrowseTrack,
      syncManualPlaylistTrack,
      syncSmartPlaylistTrack,
      syncVibeTrack,
    ],
  );

  const player = useAudioPlayer(defaultApiClient, {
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

  const syncTrackEverywhere = useCallback(
    (updated: Track): void => {
      replacePaginatedTrack(updated);
      syncPlayerTrack(updated);
      syncManualPlaylistTrack(updated);
      syncSmartPlaylistTrack(updated);
      syncVibeTrack(updated);
      syncBrowseTrack(updated);
      syncRecapTrackRef.current(updated);
      setEditingTrack((prev) => (prev?.id === updated.id ? updated : prev));
      void syncOfflineCachedTrack(updated);
    },
    [
      replacePaginatedTrack,
      syncBrowseTrack,
      syncManualPlaylistTrack,
      syncOfflineCachedTrack,
      syncPlayerTrack,
      syncSmartPlaylistTrack,
      syncVibeTrack,
    ],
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

  const saveSmartPlaylist = smartPlaylists.savePlaylist;
  const deleteSmartPlaylist = smartPlaylists.deletePlaylist;

  const handleSaveSmartPlaylist = useCallback(
    async (input: CreateSmartPlaylistInput, existingId: string | null): Promise<void> => {
      await saveSmartPlaylist(input, existingId);
      setActiveSection("smart-playlists");
    },
    [saveSmartPlaylist],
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
    [deleteSmartPlaylist],
  );

  const deleteManualPlaylist = manualPlaylists.deletePlaylist;
  const selectManualPlaylist = manualPlaylists.selectPlaylist;
  const selectSmartPlaylist = smartPlaylists.selectPlaylist;
  const selectVibe = vibes.selectVibe;

  const {
    offlineResetNonce,
    handleSelectSection,
    handleSelectSidebarPlaylist,
    handleSelectSidebarSmartPlaylist,
    handleQuickAccess,
  } = useAppNavigation({
    mainContentRef,
    setActiveSection,
    setSelectedTag,
    closeSmartPlaylistBuilder: smartPlaylists.closeBuilder,
    resetLibraryBrowseToRoot: libraryBrowse.resetToRoot,
    selectManualPlaylist,
    selectSmartPlaylist,
    selectVibe,
  });

  const handlePlaylistCreated = useCallback(
    (created: PlaylistSummary): void => {
      selectSmartPlaylist(null);
      selectVibe(null);
      selectManualPlaylist(created.id);
      setActiveSection("smart-playlists");
    },
    [selectManualPlaylist, selectSmartPlaylist, selectVibe],
  );

  const playlistModals = usePlaylistModals({
    createPlaylist: manualPlaylists.createPlaylist,
    updatePlaylist: manualPlaylists.updatePlaylist,
    onPlaylistCreated: handlePlaylistCreated,
  });

  const handleDeleteManualPlaylist = useCallback(
    async (playlist: PlaylistSummary): Promise<void> => {
      setActionError(null);
      try {
        await deleteManualPlaylist(playlist);
      } catch (err: unknown) {
        setActionError(err instanceof Error ? err.message : "Failed to delete Playlist");
      }
    },
    [deleteManualPlaylist],
  );

  const handleLikeAndKeepLiveTrack = useCallback(
    (track: Track): void => {
      handlePreferenceChange(track, "liked");
    },
    [handlePreferenceChange],
  );

  const handleSelectTagFromTrack = useCallback((tagName: string): void => {
    setSelectedTag(tagName);
    setActiveSection("tags");
  }, []);

  const playTrackFromList = player.playTrackFromList;
  const handleShuffleTracks = useCallback(
    (tracks: readonly Track[]): void => {
      const shuffled = shuffleArray(tracks);
      const first = shuffled[0];
      if (first) {
        playTrackFromList(first, shuffled);
      }
    },
    [playTrackFromList],
  );

  useGlobalShortcuts({
    enabled: isAuthenticated || authState.status === "offline-local",
    isAuthenticated,
    hasCurrentTrack: player.currentTrack !== null,
    searchInputRef,
    onTogglePlayPause: player.togglePlayPause,
  });

  if (authState.status === "loading") {
    return (
      <div className="boot-screen">
        <div className="pulse-orb" />
      </div>
    );
  }

  if (authState.status === "error") {
    return (
      <div className="boot-screen" role="alert">
        <p className="empty-title">Unable to connect to hum</p>
        <p className="empty-subtitle">{authState.message}</p>
        <div className="sp-detail-actions">
          <button type="button" className="btn-primary" onClick={auth.retry}>
            Retry
          </button>
          {offline.bundles.length > 0 ? (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setActiveSection("offline");
                auth.enterOfflineLocalMode();
              }}
            >
              Open Offline Bundles ({offline.bundles.length})
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  if (authState.status === "offline-local") {
    return (
      <OfflineLocalShell
        activeSection={activeSection}
        offline={offline}
        player={player}
        eq={eq}
        mobileSheetExpanded={mobileSheetExpanded}
        desktopLyricsOpen={desktopLyricsOpen}
        eqOpen={eqOpen}
        onMobileSheetExpandedChange={setMobileSheetExpanded}
        onDesktopLyricsOpenChange={setDesktopLyricsOpen}
        onEqOpenChange={setEqOpen}
        onSelectSection={setActiveSection}
        onReconnect={auth.retry}
        onPreferenceChange={handlePreferenceChange}
      />
    );
  }

  if (!isAuthenticated) {
    return <AuthGate onLogin={auth.login} />;
  }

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
    showBrowseView && offline.isOnline
      ? libraryBrowse.mode === "albums"
        ? libraryBrowse.albumsError
        : libraryBrowse.artistsError
      : null;

  const errorBannerMessage =
    actionError ??
    browseError ??
    (showLibraryTrackList && !showBrowseView && paginatedTracks.errorMessage && offline.isOnline
      ? paginatedTracks.errorMessage
      : null);

  return (
    <div
      className={`app-shell ${player.isPlaying ? "app-shell--playing" : ""} ${player.currentTrack ? "app-shell--has-track" : ""}`}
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
        queueCount={player.queue.trackIds.length}
        offlineBundleCount={offline.bundles.length}
        pendingPreferenceCount={offline.pendingPreferences.length}
        isOnline={offline.isOnline}
        authEnabled={authState.authEnabled}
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
          onOpenOfflineBundles={() => setActiveSection("offline")}
          onSyncPendingPreferences={() => void offline.syncPendingPreferences()}
          onSelectTag={setSelectedTag}
          librarySettings={librarySettings}
          onOpenHiddenLiveDrawer={() => setHiddenLiveDrawerOpen(true)}
          onDismissError={() => {
            setActionError(null);
            paginatedTracks.refresh();
            libraryBrowse.refresh();
          }}
        />

        <MainSectionView
          activeSection={activeSection}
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
          onOpenHiddenLiveDrawer={() => setHiddenLiveDrawerOpen(true)}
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
        onOpenQueue={() => setActiveSection("queue")}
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
        isOnline={offline.isOnline}
        activeTrackId={player.currentTrack?.id ?? null}
        librarySettings={librarySettings}
        manualPlaylists={manualPlaylists}
        playlistModals={playlistModals}
        uploads={uploads}
        onCloseMetadataDrawer={() => setEditingTrack(null)}
        onCloseHiddenLiveDrawer={() => setHiddenLiveDrawerOpen(false)}
        onSaveMetadata={handleSaveMetadata}
        onAttachTag={handleAttachTag}
        onDetachTag={handleDetachTag}
        onToggleVibe={handleToggleVibe}
        onPreferenceChange={handlePreferenceChange}
        onLikeAndKeepLiveTrack={handleLikeAndKeepLiveTrack}
        onPlayTrack={(track, contextTracks) => player.playTrackFromList(track, contextTracks)}
      />
    </div>
  );
}
