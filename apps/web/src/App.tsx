import { AppHeader } from "./components/AppHeader";
import { AppOverlays } from "./components/AppOverlays";
import { renderAppStatusGate } from "./components/AppStatusGates";
import { MainSectionView } from "./components/MainSectionView";
import { MobileTabBar } from "./components/MobileTabBar";
import { PlaybackChrome } from "./components/PlaybackChrome";
import { Sidebar } from "./components/Sidebar";
import { useAppShellController } from "./hooks/use-app-shell-controller";
import { FamilyModeContext } from "./hooks/use-family-mode";

export function App(): React.JSX.Element {
  const shell = useAppShellController();
  const {
    activeSection,
    setActiveSection,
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
    profiles,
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
  } = shell;

  const { authState, isAuthenticated } = auth;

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
    onPreferenceChange: trackMutations.handlePreferenceChange,
  });
  if (statusGate !== null) {
    return statusGate;
  }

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
          activeProfile={profiles.activeProfile}
          onOpenProfilePicker={profiles.openPicker}
          onSelectSection={navigation.handleSelectSection}
          onSelectTag={setSelectedTag}
          onSelectPlaylist={navigation.handleSelectSidebarPlaylist}
          onSelectSmartPlaylist={navigation.handleSelectSidebarSmartPlaylist}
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
            sectionHeading={derived.sectionHeading}
            headerTrackCount={derived.headerTrackCount}
            headerCountUnit={derived.headerCountUnit}
            showLibraryTrackList={derived.showLibraryTrackList}
            showLibraryBrowseSwitcher={showLibraryBrowseSwitcher}
            libraryBrowseMode={libraryBrowse.mode}
            isBrowseDetailOpen={derived.isBrowseDetailOpen}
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
            errorBannerMessage={derived.errorBannerMessage}
            activeProfile={profiles.activeProfile}
            onOpenProfilePicker={profiles.openPicker}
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
            onOpenOfflineBundles={() => navigation.handleSelectSection("offline")}
            onOpenUniversalSearch={() => setUniversalSearchOpen(true)}
            onOpenRecap={() => navigation.handleSelectSection("recap")}
            onOpenSettings={() => navigation.handleSelectSection("settings")}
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
            showBrowseView={derived.showBrowseView}
            showLibraryTrackList={derived.showLibraryTrackList}
            tags={tags}
            paginatedTracks={paginatedTracks}
            home={home}
            libraryBrowse={libraryBrowse}
            manualPlaylists={manualPlaylists}
            smartPlaylists={smartPlaylists}
            vibes={vibes}
            recap={recap}
            libraryRoots={libraryRoots}
            librarySettings={librarySettings}
            familyMode={familyMode}
            profiles={profiles}
            eq={eq}
            onOpenEq={() => setEqOpen(true)}
            onOpenHiddenLiveDrawer={() => setHiddenLiveDrawerOpen(true)}
            onOpenDisliked={() => navigation.handleSelectSection("disliked")}
            onSelectTagFromSettings={(tagName) => {
              setSelectedTag(tagName);
              setActiveSection("tags");
            }}
            onOpenOfflineBundles={() => navigation.handleSelectSection("offline")}
            onLibraryChanged={handleLibraryChanged}
            offline={offline}
            player={player}
            onShuffleTracks={actionHandlers.handleShuffleTracks}
            onPreferenceChange={trackMutations.handlePreferenceChange}
            onToggleVibe={trackMutations.handleToggleVibe}
            onSelectTagFromTrack={actionHandlers.handleSelectTagFromTrack}
            onEditMetadata={setEditingTrack}
            onAddToPlaylist={playlistModals.openAddToPlaylist}
            onOpenCreateManualPlaylist={playlistModals.openCreate}
            onOpenEditManualPlaylist={playlistModals.openEdit}
            onDeleteManualPlaylist={actionHandlers.handleDeleteManualPlaylist}
            onSaveSmartPlaylist={actionHandlers.handleSaveSmartPlaylist}
            onDeleteSmartPlaylist={actionHandlers.handleDeleteSmartPlaylist}
            onSaveSmartPlaylistAsManual={playlistModals.openSaveSmartPlaylist}
            onSaveVibeAsManual={playlistModals.openSaveVibe}
            onSaveQueueAsManual={playlistModals.openSaveQueue}
            offlineResetNonce={navigation.offlineResetNonce}
            onNavigateToArtist={navigation.handleNavigateToArtist}
            onNavigateToAlbum={navigation.handleNavigateToAlbum}
            onOpenVibe={navigation.handleOpenVibeFromSearch}
            onOpenPlaylistById={navigation.handleSelectSidebarPlaylist}
            onSelectSection={navigation.handleSelectSection}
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
          onPreferenceChange={trackMutations.handlePreferenceChange}
          onToggleVibe={trackMutations.handleToggleVibe}
          onEditMetadata={setEditingTrack}
          onAddToPlaylist={playlistModals.openAddToPlaylist}
          onSaveQueueAsPlaylist={playlistModals.openSaveQueue}
          onOpenQueue={() => navigation.handleSelectSection("queue")}
          onPlayWhenEmpty={handlePlayWhenEmpty}
          onNavigateToArtist={navigation.handleNavigateToArtist}
          onNavigateToAlbum={navigation.handleNavigateToAlbum}
        />

        <MobileTabBar
          activeSection={activeSection}
          offlineBundleCount={offline.bundles.length}
          isOnline={offline.isOnline}
          onSelectSection={navigation.handleSelectSection}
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
          profiles={profiles}
          manualPlaylists={manualPlaylists}
          playlistModals={playlistModals}
          uploads={uploads}
          onManageProfiles={() => navigation.handleSelectSection("settings")}
          onCloseMetadataDrawer={() => setEditingTrack(null)}
          onCloseHiddenLiveDrawer={() => setHiddenLiveDrawerOpen(false)}
          onCloseUniversalSearch={() => setUniversalSearchOpen(false)}
          onSaveMetadata={trackMutations.handleSaveMetadata}
          onAttachTag={trackMutations.handleAttachTag}
          onDetachTag={trackMutations.handleDetachTag}
          onToggleVibe={trackMutations.handleToggleVibe}
          onPreferenceChange={trackMutations.handlePreferenceChange}
          onSetContentRating={async (trackId, rating) => {
            await familyMode.setTrackContentRating(trackId, rating);
          }}
          onLikeAndKeepLiveTrack={actionHandlers.handleLikeAndKeepLiveTrack}
          onPlayTrack={(track, contextTracks, contextSource) =>
            player.playTrackFromList(track, contextTracks, contextSource)
          }
          onPlayTrackNext={player.playTrackNext}
          onEnqueueTrack={player.enqueueTrack}
          onOpenAlbumFromSearch={navigation.handleOpenAlbumFromSearch}
          onOpenArtistFromSearch={navigation.handleOpenArtistFromSearch}
          onOpenPlaylistFromSearch={navigation.handleOpenPlaylistFromSearch}
          onOpenSmartPlaylistFromSearch={navigation.handleOpenSmartPlaylistFromSearch}
          onOpenVibeFromSearch={navigation.handleOpenVibeFromSearch}
        />
      </div>
    </FamilyModeContext.Provider>
  );
}
