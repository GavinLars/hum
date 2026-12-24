import { ShieldAlert } from "lucide-react";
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
  } = shell;

  const { isAuthenticated, isAdmin, effectiveProfile, isImpersonating } = auth;

  const handleEditMetadata = (track: typeof editingTrack): void => {
    if (!isAdmin) {
      return;
    }
    setEditingTrack(track);
  };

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
        onDragEnter={isAdmin ? uploads.dragHandlers.onDragEnter : undefined}
        onDragOver={isAdmin ? uploads.dragHandlers.onDragOver : undefined}
        onDragLeave={isAdmin ? uploads.dragHandlers.onDragLeave : undefined}
        onDrop={isAdmin ? uploads.dragHandlers.onDrop : undefined}
      >
        <div className="ambient-backdrop" aria-hidden="true" />

        {isAdmin ? (
          <input
            ref={uploads.fileInputRef}
            type="file"
            multiple
            accept="audio/*,.mp3,.flac,.m4a,.aac,.ogg,.opus,.wav"
            className="sr-only"
            onChange={uploads.handleFileInputChange}
          />
        ) : null}

        <Sidebar
          activeSection={activeSection}
          selectedTag={selectedTag}
          selectedPlaylistId={manualPlaylists.selectedPlaylistId}
          selectedSmartPlaylistId={smartPlaylists.selectedPlaylistId}
          tags={tags}
          playlists={manualPlaylists.playlists}
          smartPlaylists={smartPlaylists.smartPlaylists}
          libraryRootCount={isAdmin ? libraryRoots.libraryRoots.length : 0}
          queueCount={player.queueMetrics.upNextCount}
          offlineBundleCount={offline.bundles.length}
          pendingPreferenceCount={offline.pendingPreferences.length}
          isOnline={offline.isOnline}
          isAdmin={isAdmin}
          isImpersonating={isImpersonating}
          effectiveProfile={effectiveProfile}
          onOpenAccountSettings={() => navigation.handleSelectSection("settings")}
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
          {isImpersonating && effectiveProfile ? (
            <output className="impersonation-banner">
              <div className="impersonation-banner-copy">
                <ShieldAlert size={15} />
                <span>
                  Viewing as <strong>{effectiveProfile.name}</strong>
                  {effectiveProfile.username ? ` (@${effectiveProfile.username})` : ""}
                </span>
              </div>
              <button
                type="button"
                className="btn-secondary btn-xs impersonation-banner-btn"
                disabled={auth.isSwitchingImpersonation || !offline.isOnline}
                onClick={() => void auth.stopImpersonation()}
              >
                {auth.isSwitchingImpersonation ? "Returning…" : "Return to Admin"}
              </button>
            </output>
          ) : null}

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
            isAdmin={isAdmin}
            pendingPreferenceCount={offline.pendingPreferences.length}
            isSyncingPreferences={offline.isSyncingPreferences}
            tags={tags}
            selectedTag={selectedTag}
            errorBannerMessage={derived.errorBannerMessage}
            effectiveProfile={effectiveProfile}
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
            onOpenFamilyModeDrawer={isAdmin ? familyMode.openDrawer : undefined}
            onDismissError={() => {
              setActionError(null);
              paginatedTracks.refresh();
              libraryBrowse.refresh();
            }}
          />

          <MainSectionView
            activeSection={activeSection}
            selectedEditorialCollectionId={selectedEditorialCollectionId}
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
            auth={auth}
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
            onToggleVibe={isAdmin ? trackMutations.handleToggleVibe : undefined}
            onSelectTagFromTrack={actionHandlers.handleSelectTagFromTrack}
            onEditMetadata={isAdmin ? handleEditMetadata : undefined}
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
            onOpenEditorialCollection={navigation.handleOpenEditorialCollection}
            onCloseEditorialCollection={navigation.handleCloseEditorialCollection}
            onOpenPlaylistById={navigation.handleSelectSidebarPlaylist}
            onSelectSection={navigation.handleSelectSection}
          />
        </main>

        <PlaybackChrome
          player={player}
          eq={eq}
          isOnline={offline.isOnline}
          isAuthenticated={isAuthenticated}
          isAdmin={isAdmin}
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
          onToggleVibe={isAdmin ? trackMutations.handleToggleVibe : undefined}
          onEditMetadata={isAdmin ? handleEditMetadata : undefined}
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
          editingTrack={isAdmin ? editingTrack : null}
          hiddenLiveDrawerOpen={hiddenLiveDrawerOpen}
          universalSearchOpen={universalSearchOpen}
          isAuthenticated={isAuthenticated}
          isAdmin={isAdmin}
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
