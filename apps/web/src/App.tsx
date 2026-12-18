import type {
  Preference,
  SmartPlaylist,
  SortDirection,
  Tag,
  Track,
  TrackListSortField,
} from "@hum/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type CreateSmartPlaylistInput,
  HumApiError,
  type TrackMetadataUpdate,
  defaultApiClient,
} from "./api/client";
import { AppHeader, computeSectionHeading, isLibraryTrackSection } from "./components/AppHeader";
import { AuthGate } from "./components/AuthGate";
import { DesktopLyricsPanel } from "./components/DesktopLyricsPanel";
import { EqualizerDrawer } from "./components/EqualizerDrawer";
import { LibraryBrowseView } from "./components/LibraryBrowseView";
import { LibraryFoldersView } from "./components/LibraryFoldersView";
import { MobileNowPlaying } from "./components/MobileNowPlaying";
import { MobileTabBar } from "./components/MobileTabBar";
import { OfflineBundlesView } from "./components/OfflineBundlesView";
import { OfflineLocalShell } from "./components/OfflineLocalShell";
import { PlayerBar } from "./components/PlayerBar";
import { QueuePanel } from "./components/QueuePanel";
import { RecapView } from "./components/RecapView";
import { type NavigationSection, Sidebar } from "./components/Sidebar";
import { SmartPlaylistsView } from "./components/SmartPlaylistsView";
import { TrackList } from "./components/TrackList";
import { TrackMetadataDrawer } from "./components/TrackMetadataDrawer";
import { UploadDropzone } from "./components/UploadDropzone";
import { useAuthBootstrap } from "./hooks/use-auth-bootstrap";
import { useDebouncedValue } from "./hooks/use-debounced-value";
import { useEqualizer } from "./hooks/use-equalizer";
import { useFileUploads } from "./hooks/use-file-uploads";
import { useGlobalShortcuts } from "./hooks/use-global-shortcuts";
import { useLibraryBrowse } from "./hooks/use-library-browse";
import { useLibraryRoots } from "./hooks/use-library-roots";
import { usePaginatedTracks } from "./hooks/use-paginated-tracks";
import { useRecap } from "./hooks/use-recap";
import { useSmartPlaylists } from "./hooks/use-smart-playlists";
import type { OfflineDownloadQuality } from "./offline/profile-selection";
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
  const [actionError, setActionError] = useState<string | null>(null);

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

  const smartPlaylists = useSmartPlaylists({
    isAuthenticated,
    isOnline: offline.isOnline,
    isActiveSection: activeSection === "smart-playlists",
    getBundleForSmartPlaylist: offline.getBundleForSmartPlaylist,
    getBundleTracks: offline.getBundleTracks,
  });

  triggerSmartPlaylistRefreshRef.current = smartPlaylists.triggerTracksRefresh;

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
  const syncSmartPlaylistTrack = smartPlaylists.syncTrack;

  const showLibraryBrowseSwitcher = activeSection === "library" && selectedTag === null;
  const libraryBrowse = useLibraryBrowse({
    searchQuery: debouncedSearch,
    enabled: isAuthenticated && offline.isOnline && showLibraryBrowseSwitcher,
  });
  const syncBrowseTrack = libraryBrowse.syncTrack;
  const refreshBrowse = libraryBrowse.refresh;

  const handleLibraryChanged = useCallback((): void => {
    refreshPaginatedTracks();
    refreshTags();
    refreshBrowse();
    triggerSmartPlaylistRefreshRef.current();
  }, [refreshBrowse, refreshPaginatedTracks, refreshTags]);

  const libraryRoots = useLibraryRoots({
    isAuthenticated,
    isOnline: offline.isOnline,
    isActiveSection: activeSection === "library-roots",
    onLibraryChanged: handleLibraryChanged,
  });

  const handleTrackPlayed = useCallback(
    (updated: Track): void => {
      replacePaginatedTrack(updated);
      syncSmartPlaylistTrack(updated);
      syncBrowseTrack(updated);
      syncRecapTrackRef.current(updated);
    },
    [replacePaginatedTrack, syncBrowseTrack, syncSmartPlaylistTrack],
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

  clearPlayerQueueRef.current = player.clearQueue;

  const syncPlayerTrack = player.syncTrack;
  const syncOfflineCachedTrack = offline.syncCachedTrack;
  const queueOfflinePreference = offline.queuePreference;
  const downloadOfflineSmartPlaylist = offline.downloadSmartPlaylist;
  const isOnline = offline.isOnline;

  const syncTrackEverywhere = useCallback(
    (updated: Track): void => {
      replacePaginatedTrack(updated);
      syncPlayerTrack(updated);
      syncSmartPlaylistTrack(updated);
      syncBrowseTrack(updated);
      syncRecapTrackRef.current(updated);
      setEditingTrack((prev) => (prev?.id === updated.id ? updated : prev));
      void syncOfflineCachedTrack(updated);
    },
    [
      replacePaginatedTrack,
      syncBrowseTrack,
      syncOfflineCachedTrack,
      syncPlayerTrack,
      syncSmartPlaylistTrack,
    ],
  );

  syncTrackRef.current = syncTrackEverywhere;

  const uploads = useFileUploads({
    onTrackUploaded: prependPaginatedTrack,
  });

  const handlePreferenceChange = useCallback(
    (track: Track, nextPreference: Preference): void => {
      setActionError(null);
      const optimistic: Track = { ...track, preference: nextPreference };
      syncTrackEverywhere(optimistic);

      if (!isAuthenticated || !isOnline) {
        void queueOfflinePreference(track.id, nextPreference);
        return;
      }

      void defaultApiClient
        .setTrackPreference(track.id, nextPreference)
        .then((saved) => {
          syncTrackEverywhere(saved);
        })
        .catch((err: unknown) => {
          if (!(err instanceof HumApiError)) {
            void queueOfflinePreference(track.id, nextPreference);
            return;
          }
          syncTrackEverywhere(track);
          setActionError(err.message);
        });
    },
    [isAuthenticated, isOnline, queueOfflinePreference, syncTrackEverywhere],
  );

  const handleSaveMetadata = useCallback(
    async (trackId: string, patch: TrackMetadataUpdate): Promise<void> => {
      const updated = await defaultApiClient.updateTrackMetadata(trackId, patch);
      syncTrackEverywhere(updated);
    },
    [syncTrackEverywhere],
  );

  const handleAttachTag = useCallback(
    async (trackId: string, tagName: string): Promise<void> => {
      const updated = await defaultApiClient.attachTrackTag(trackId, tagName);
      syncTrackEverywhere(updated);
      refreshTags();
    },
    [refreshTags, syncTrackEverywhere],
  );

  const handleDetachTag = useCallback(
    async (trackId: string, tagName: string): Promise<void> => {
      const updated = await defaultApiClient.detachTrackTag(trackId, tagName);
      syncTrackEverywhere(updated);
      refreshTags();
    },
    [refreshTags, syncTrackEverywhere],
  );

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

  const handleDownloadSmartPlaylistOffline = useCallback(
    async (playlist: SmartPlaylist, quality: OfflineDownloadQuality): Promise<void> => {
      await downloadOfflineSmartPlaylist(playlist, quality);
    },
    [downloadOfflineSmartPlaylist],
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
  const showBrowseView = showLibraryBrowseSwitcher && libraryBrowse.mode !== "songs";
  const isBrowseDetailOpen =
    showBrowseView &&
    (libraryBrowse.selectedAlbum !== null || libraryBrowse.selectedArtist !== null);
  const sectionHeading = computeSectionHeading({
    activeSection,
    selectedTag,
    selectedSmartPlaylist: smartPlaylists.selectedPlaylist,
    smartPlaylistBuilderMode: smartPlaylists.builderMode,
  });

  const headerCountUnit: "track" | "album" | "artist" =
    showBrowseView && !isBrowseDetailOpen
      ? libraryBrowse.mode === "albums"
        ? "album"
        : "artist"
      : "track";

  const headerTrackCount = isBrowseDetailOpen
    ? null
    : showBrowseView
      ? libraryBrowse.mode === "albums"
        ? libraryBrowse.albumsTotalCount
        : libraryBrowse.artistsTotalCount
      : showLibraryTrackList
        ? paginatedTracks.totalCount
        : activeSection === "smart-playlists" &&
            smartPlaylists.selectedPlaylist &&
            smartPlaylists.builderMode === "closed"
          ? smartPlaylists.tracksState.tracks.length
          : null;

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
        selectedSmartPlaylistId={smartPlaylists.selectedPlaylistId}
        tags={tags}
        smartPlaylists={smartPlaylists.smartPlaylists}
        libraryRootCount={libraryRoots.libraryRoots.length}
        queueCount={player.queue.trackIds.length}
        offlineBundleCount={offline.bundles.length}
        pendingPreferenceCount={offline.pendingPreferences.length}
        isOnline={offline.isOnline}
        authEnabled={authState.authEnabled}
        onSelectSection={(section) => {
          smartPlaylists.closeBuilder();
          setActiveSection(section);
        }}
        onSelectTag={setSelectedTag}
        onSelectSmartPlaylist={smartPlaylists.selectPlaylist}
        onCreateSmartPlaylist={() => {
          setSelectedTag(null);
          smartPlaylists.openCreate();
          setActiveSection("smart-playlists");
        }}
        onTriggerUpload={uploads.triggerFilePicker}
        onLogout={auth.logout}
      />

      <main className="main-content">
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
          onDismissError={() => {
            setActionError(null);
            paginatedTracks.refresh();
            libraryBrowse.refresh();
          }}
        />

        {showBrowseView ? (
          <LibraryBrowseView
            browse={libraryBrowse}
            activeTrackId={player.currentTrack?.id ?? null}
            isPlaying={player.isPlaying}
            onPlayTrack={(track, contextTracks) => player.playTrackFromList(track, contextTracks)}
            onShuffleTracks={handleShuffleTracks}
            onTogglePlayPause={player.togglePlayPause}
            onPreferenceChange={handlePreferenceChange}
            onEditMetadata={setEditingTrack}
            onEnqueueTrack={player.enqueueTrack}
          />
        ) : showLibraryTrackList ? (
          <TrackList
            tracks={paginatedTracks.tracks}
            totalCount={paginatedTracks.totalCount}
            hasMore={paginatedTracks.hasMore}
            isInitialLoading={paginatedTracks.isInitialLoading}
            isLoadingMore={paginatedTracks.isLoadingMore}
            activeTrackId={player.currentTrack?.id ?? null}
            isPlaying={player.isPlaying}
            onPlayTrack={(track) => player.playTrackFromList(track, paginatedTracks.tracks)}
            onTogglePlayPause={player.togglePlayPause}
            onPreferenceChange={handlePreferenceChange}
            onSelectTag={handleSelectTagFromTrack}
            onEditMetadata={setEditingTrack}
            onEnqueueTrack={player.enqueueTrack}
            onLoadMore={paginatedTracks.loadMore}
          />
        ) : activeSection === "smart-playlists" ? (
          <SmartPlaylistsView
            smartPlaylists={smartPlaylists.smartPlaylists}
            selectedPlaylist={smartPlaylists.selectedPlaylist}
            tracks={smartPlaylists.tracksState.tracks}
            isLoadingTracks={smartPlaylists.tracksState.isLoading}
            isUsingOfflineCache={smartPlaylists.tracksState.isUsingOfflineCache}
            tracksError={smartPlaylists.tracksState.errorMessage}
            builderMode={smartPlaylists.builderMode}
            tags={tags}
            isOnline={offline.isOnline}
            activeTrackId={player.currentTrack?.id ?? null}
            isPlaying={player.isPlaying}
            activeDownload={offline.activeDownload}
            getBundleForSmartPlaylist={offline.getBundleForSmartPlaylist}
            onSelectPlaylist={smartPlaylists.selectPlaylist}
            onOpenCreate={smartPlaylists.openCreate}
            onOpenEdit={smartPlaylists.openEdit}
            onCloseBuilder={smartPlaylists.closeBuilder}
            onSavePlaylist={handleSaveSmartPlaylist}
            onDeletePlaylist={handleDeleteSmartPlaylist}
            onDownloadOffline={handleDownloadSmartPlaylistOffline}
            onDeleteOfflineBundle={offline.deleteBundle}
            onPlayTrack={(track, contextTracks) => player.playTrackFromList(track, contextTracks)}
            onTogglePlayPause={player.togglePlayPause}
            onPreferenceChange={handlePreferenceChange}
            onSelectTag={handleSelectTagFromTrack}
            onEditMetadata={setEditingTrack}
            onEnqueueTrack={player.enqueueTrack}
          />
        ) : activeSection === "recap" ? (
          <RecapView
            controller={recap}
            isOnline={offline.isOnline}
            activeTrackId={player.currentTrack?.id ?? null}
            isPlaying={player.isPlaying}
            onPlayTrack={(track, contextTracks) => player.playTrackFromList(track, contextTracks)}
            onTogglePlayPause={player.togglePlayPause}
          />
        ) : activeSection === "library-roots" ? (
          <LibraryFoldersView controller={libraryRoots} isOnline={offline.isOnline} />
        ) : activeSection === "offline" ? (
          <OfflineBundlesView
            offline={offline}
            smartPlaylists={smartPlaylists.smartPlaylists}
            activeTrackId={player.currentTrack?.id ?? null}
            isPlaying={player.isPlaying}
            onPlayTrack={(track, contextTracks) => player.playTrackFromList(track, contextTracks)}
            onTogglePlayPause={player.togglePlayPause}
            onPreferenceChange={handlePreferenceChange}
            onSelectTag={handleSelectTagFromTrack}
            onEditMetadata={setEditingTrack}
            onEnqueueTrack={player.enqueueTrack}
          />
        ) : (
          <QueuePanel player={player} />
        )}
      </main>

      <PlayerBar
        player={player}
        lyricsOpen={desktopLyricsOpen}
        onToggleLyrics={() => setDesktopLyricsOpen((prev) => !prev)}
        eqOpen={eqOpen}
        eqEnabled={eq.enabled}
        eqProfileName={eq.activeProfile.name}
        onToggleEq={() => setEqOpen((prev) => !prev)}
        onPreferenceChange={handlePreferenceChange}
        onEditMetadata={setEditingTrack}
        onOpenQueue={() => setActiveSection("queue")}
      />

      <DesktopLyricsPanel
        open={desktopLyricsOpen}
        player={player}
        isOnline={offline.isOnline}
        isAuthenticated={isAuthenticated}
        getCachedLyrics={offline.getCachedLyrics}
        onClose={() => setDesktopLyricsOpen(false)}
      />

      <MobileNowPlaying
        player={player}
        expanded={mobileSheetExpanded}
        onExpandedChange={setMobileSheetExpanded}
        onPreferenceChange={handlePreferenceChange}
        onEditMetadata={setEditingTrack}
        onOpenQueue={() => setActiveSection("queue")}
        eqEnabled={eq.enabled}
        eqProfileName={eq.activeProfile.name}
        onOpenEq={() => setEqOpen(true)}
        isOnline={offline.isOnline}
        isAuthenticated={isAuthenticated}
        getCachedLyrics={offline.getCachedLyrics}
      />

      <EqualizerDrawer
        open={eqOpen}
        eq={eq}
        currentTrack={player.currentTrack}
        isAuthenticated={isAuthenticated}
        isOnline={offline.isOnline}
        onClose={() => setEqOpen(false)}
      />

      <MobileTabBar
        activeSection={activeSection}
        queueCount={player.queue.trackIds.length}
        offlineBundleCount={offline.bundles.length}
        isOnline={offline.isOnline}
        onSelectSection={(section) => {
          smartPlaylists.closeBuilder();
          setActiveSection(section);
        }}
        onClearTag={() => setSelectedTag(null)}
      />

      <TrackMetadataDrawer
        track={editingTrack}
        onClose={() => setEditingTrack(null)}
        onSaveMetadata={handleSaveMetadata}
        onAttachTag={handleAttachTag}
        onDetachTag={handleDetachTag}
        onPreferenceChange={handlePreferenceChange}
      />

      <UploadDropzone
        isDragging={uploads.isDraggingFiles}
        uploads={uploads.uploads}
        onDismissUploads={uploads.dismissUploads}
      />
    </div>
  );
}
