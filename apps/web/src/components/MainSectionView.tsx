import type { Preference, SmartPlaylist, Tag, Track } from "@hum/domain";
import { lazy } from "react";
import type { CreateSmartPlaylistInput } from "../api/client";
import type { LibraryBrowseController } from "../hooks/use-library-browse";
import type { LibraryRootsController } from "../hooks/use-library-roots";
import type { PaginatedTracksState } from "../hooks/use-paginated-tracks";
import type { RecapController } from "../hooks/use-recap";
import type { SmartPlaylistsController } from "../hooks/use-smart-playlists";
import type { OfflineDownloadQuality } from "../offline/profile-selection";
import type { OfflineBundlesController } from "../offline/use-offline-bundles";
import type { AudioPlayerController } from "../player/use-audio-player";
import { LazyViewBoundary } from "./LazyViewBoundary";
import { OfflineBundlesView } from "./OfflineBundlesView";
import { QueuePanel } from "./QueuePanel";
import type { NavigationSection } from "./Sidebar";
import { TrackList } from "./TrackList";

const LazyLibraryBrowseView = lazy(() =>
  import("./LibraryBrowseView").then((m) => ({ default: m.LibraryBrowseView })),
);
const LazyLibraryFoldersView = lazy(() =>
  import("./LibraryFoldersView").then((m) => ({ default: m.LibraryFoldersView })),
);
const LazyRecapView = lazy(() => import("./RecapView").then((m) => ({ default: m.RecapView })));
const LazySmartPlaylistsView = lazy(() =>
  import("./SmartPlaylistsView").then((m) => ({ default: m.SmartPlaylistsView })),
);

export interface MainSectionViewProps {
  readonly activeSection: NavigationSection;
  readonly showBrowseView: boolean;
  readonly showLibraryTrackList: boolean;
  readonly tags: readonly Tag[];
  readonly paginatedTracks: PaginatedTracksState;
  readonly libraryBrowse: LibraryBrowseController;
  readonly smartPlaylists: SmartPlaylistsController;
  readonly recap: RecapController;
  readonly libraryRoots: LibraryRootsController;
  readonly offline: OfflineBundlesController;
  readonly player: AudioPlayerController;
  readonly onShuffleTracks: (tracks: readonly Track[]) => void;
  readonly onPreferenceChange: (track: Track, nextPreference: Preference) => void;
  readonly onSelectTagFromTrack: (tagName: string) => void;
  readonly onEditMetadata: (track: Track) => void;
  readonly onSaveSmartPlaylist: (
    input: CreateSmartPlaylistInput,
    existingId: string | null,
  ) => Promise<void>;
  readonly onDeleteSmartPlaylist: (playlist: SmartPlaylist) => Promise<void>;
  readonly onDownloadSmartPlaylistOffline: (
    playlist: SmartPlaylist,
    quality: OfflineDownloadQuality,
  ) => Promise<void>;
}

export function MainSectionView({
  activeSection,
  showBrowseView,
  showLibraryTrackList,
  tags,
  paginatedTracks,
  libraryBrowse,
  smartPlaylists,
  recap,
  libraryRoots,
  offline,
  player,
  onShuffleTracks,
  onPreferenceChange,
  onSelectTagFromTrack,
  onEditMetadata,
  onSaveSmartPlaylist,
  onDeleteSmartPlaylist,
  onDownloadSmartPlaylistOffline,
}: MainSectionViewProps): React.JSX.Element {
  const activeTrackId = player.currentTrack?.id ?? null;

  if (showBrowseView) {
    return (
      <LazyViewBoundary resetKey={`browse:${libraryBrowse.mode}`} label="Library Browser">
        <LazyLibraryBrowseView
          browse={libraryBrowse}
          activeTrackId={activeTrackId}
          isPlaying={player.isPlaying}
          isOnline={offline.isOnline}
          activeDownload={offline.activeDownload}
          getBundleForAlbum={offline.getBundleForAlbum}
          onDownloadAlbumOffline={offline.downloadAlbumBundle}
          onDeleteOfflineBundle={offline.deleteBundle}
          onPlayTrack={(track, contextTracks) => player.playTrackFromList(track, contextTracks)}
          onShuffleTracks={onShuffleTracks}
          onTogglePlayPause={player.togglePlayPause}
          onPreferenceChange={onPreferenceChange}
          onEditMetadata={onEditMetadata}
          onPlayTrackNext={player.playTrackNext}
          onEnqueueTrack={player.enqueueTrack}
        />
      </LazyViewBoundary>
    );
  }

  if (showLibraryTrackList) {
    return (
      <TrackList
        tracks={paginatedTracks.tracks}
        totalCount={paginatedTracks.totalCount}
        hasMore={paginatedTracks.hasMore}
        isInitialLoading={paginatedTracks.isInitialLoading}
        isLoadingMore={paginatedTracks.isLoadingMore}
        activeTrackId={activeTrackId}
        isPlaying={player.isPlaying}
        onPlayTrack={(track) => player.playTrackFromList(track, paginatedTracks.tracks)}
        onTogglePlayPause={player.togglePlayPause}
        onPreferenceChange={onPreferenceChange}
        onSelectTag={onSelectTagFromTrack}
        onEditMetadata={onEditMetadata}
        onPlayTrackNext={player.playTrackNext}
        onEnqueueTrack={player.enqueueTrack}
        onLoadMore={paginatedTracks.loadMore}
      />
    );
  }

  if (activeSection === "smart-playlists") {
    return (
      <LazyViewBoundary resetKey="smart-playlists" label="Smart Playlists">
        <LazySmartPlaylistsView
          smartPlaylists={smartPlaylists.smartPlaylists}
          selectedPlaylist={smartPlaylists.selectedPlaylist}
          tracks={smartPlaylists.tracksState.tracks}
          isLoadingTracks={smartPlaylists.tracksState.isLoading}
          isUsingOfflineCache={smartPlaylists.tracksState.isUsingOfflineCache}
          tracksError={smartPlaylists.tracksState.errorMessage}
          builderMode={smartPlaylists.builderMode}
          tags={tags}
          isOnline={offline.isOnline}
          activeTrackId={activeTrackId}
          isPlaying={player.isPlaying}
          activeDownload={offline.activeDownload}
          getBundleForSmartPlaylist={offline.getBundleForSmartPlaylist}
          onSelectPlaylist={smartPlaylists.selectPlaylist}
          onOpenCreate={smartPlaylists.openCreate}
          onOpenEdit={smartPlaylists.openEdit}
          onCloseBuilder={smartPlaylists.closeBuilder}
          onSavePlaylist={onSaveSmartPlaylist}
          onDeletePlaylist={onDeleteSmartPlaylist}
          onDownloadOffline={onDownloadSmartPlaylistOffline}
          onDeleteOfflineBundle={offline.deleteBundle}
          onPlayTrack={(track, contextTracks) => player.playTrackFromList(track, contextTracks)}
          onTogglePlayPause={player.togglePlayPause}
          onPreferenceChange={onPreferenceChange}
          onSelectTag={onSelectTagFromTrack}
          onEditMetadata={onEditMetadata}
          onPlayTrackNext={player.playTrackNext}
          onEnqueueTrack={player.enqueueTrack}
        />
      </LazyViewBoundary>
    );
  }

  if (activeSection === "recap") {
    return (
      <LazyViewBoundary resetKey="recap" label="Recap">
        <LazyRecapView
          controller={recap}
          isOnline={offline.isOnline}
          activeTrackId={activeTrackId}
          isPlaying={player.isPlaying}
          onPlayTrack={(track, contextTracks) => player.playTrackFromList(track, contextTracks)}
          onTogglePlayPause={player.togglePlayPause}
        />
      </LazyViewBoundary>
    );
  }

  if (activeSection === "library-roots") {
    return (
      <LazyViewBoundary resetKey="library-roots" label="Library Folders">
        <LazyLibraryFoldersView controller={libraryRoots} isOnline={offline.isOnline} />
      </LazyViewBoundary>
    );
  }

  if (activeSection === "offline") {
    return (
      <OfflineBundlesView
        offline={offline}
        smartPlaylists={smartPlaylists.smartPlaylists}
        activeTrackId={activeTrackId}
        isPlaying={player.isPlaying}
        onPlayTrack={(track, contextTracks) => player.playTrackFromList(track, contextTracks)}
        onTogglePlayPause={player.togglePlayPause}
        onPreferenceChange={onPreferenceChange}
        onSelectTag={onSelectTagFromTrack}
        onEditMetadata={onEditMetadata}
        onPlayTrackNext={player.playTrackNext}
        onEnqueueTrack={player.enqueueTrack}
      />
    );
  }

  return <QueuePanel player={player} />;
}
