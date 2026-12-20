import type { PlaylistSummary, Preference, SmartPlaylist, Tag, Track } from "@hum/domain";
import { lazy } from "react";
import type { CreateSmartPlaylistInput } from "../api/client";
import type { LibraryBrowseController } from "../hooks/use-library-browse";
import type { LibraryRootsController } from "../hooks/use-library-roots";
import type { PaginatedTracksState } from "../hooks/use-paginated-tracks";
import type { PlaylistsController } from "../hooks/use-playlists";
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
const LazyPlaylistsView = lazy(() =>
  import("./PlaylistsView").then((m) => ({ default: m.PlaylistsView })),
);

export interface MainSectionViewProps {
  readonly activeSection: NavigationSection;
  readonly showBrowseView: boolean;
  readonly showLibraryTrackList: boolean;
  readonly tags: readonly Tag[];
  readonly paginatedTracks: PaginatedTracksState;
  readonly libraryBrowse: LibraryBrowseController;
  readonly manualPlaylists: PlaylistsController;
  readonly smartPlaylists: SmartPlaylistsController;
  readonly recap: RecapController;
  readonly libraryRoots: LibraryRootsController;
  readonly offline: OfflineBundlesController;
  readonly player: AudioPlayerController;
  readonly onShuffleTracks: (tracks: readonly Track[]) => void;
  readonly onPreferenceChange: (track: Track, nextPreference: Preference) => void;
  readonly onSelectTagFromTrack: (tagName: string) => void;
  readonly onEditMetadata: (track: Track) => void;
  readonly onAddToPlaylist: (track: Track) => void;
  readonly onOpenCreateManualPlaylist: () => void;
  readonly onOpenEditManualPlaylist: (playlist: PlaylistSummary) => void;
  readonly onDeleteManualPlaylist: (playlist: PlaylistSummary) => Promise<void>;
  readonly onDownloadManualPlaylistOffline: (
    playlist: PlaylistSummary,
    quality: OfflineDownloadQuality,
  ) => Promise<void>;
  readonly onSaveSmartPlaylist: (
    input: CreateSmartPlaylistInput,
    existingId: string | null,
  ) => Promise<void>;
  readonly onDeleteSmartPlaylist: (playlist: SmartPlaylist) => Promise<void>;
  readonly onDownloadSmartPlaylistOffline: (
    playlist: SmartPlaylist,
    quality: OfflineDownloadQuality,
  ) => Promise<void>;
  readonly onSaveSmartPlaylistAsManual: (playlist: SmartPlaylist, tracks: readonly Track[]) => void;
  readonly onSaveQueueAsManual: (tracks: readonly Track[]) => void;
}

export function MainSectionView({
  activeSection,
  showBrowseView,
  showLibraryTrackList,
  tags,
  paginatedTracks,
  libraryBrowse,
  manualPlaylists,
  smartPlaylists,
  recap,
  libraryRoots,
  offline,
  player,
  onShuffleTracks,
  onPreferenceChange,
  onSelectTagFromTrack,
  onEditMetadata,
  onAddToPlaylist,
  onOpenCreateManualPlaylist,
  onOpenEditManualPlaylist,
  onDeleteManualPlaylist,
  onDownloadManualPlaylistOffline,
  onSaveSmartPlaylist,
  onDeleteSmartPlaylist,
  onDownloadSmartPlaylistOffline,
  onSaveSmartPlaylistAsManual,
  onSaveQueueAsManual,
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
          onAddToPlaylist={onAddToPlaylist}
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
        onAddToPlaylist={onAddToPlaylist}
        onLoadMore={paginatedTracks.loadMore}
      />
    );
  }

  if (activeSection === "smart-playlists") {
    return (
      <LazyViewBoundary resetKey="playlists" label="Playlists">
        <LazyPlaylistsView
          manualPlaylists={manualPlaylists}
          smartPlaylists={smartPlaylists}
          tags={tags}
          isOnline={offline.isOnline}
          activeTrackId={activeTrackId}
          isPlaying={player.isPlaying}
          activeDownload={offline.activeDownload}
          getBundleForPlaylist={offline.getBundleForPlaylist}
          getBundleForSmartPlaylist={offline.getBundleForSmartPlaylist}
          onOpenCreateManual={onOpenCreateManualPlaylist}
          onOpenEditManual={onOpenEditManualPlaylist}
          onDeleteManualPlaylist={onDeleteManualPlaylist}
          onDownloadManualPlaylistOffline={onDownloadManualPlaylistOffline}
          onSaveSmartPlaylist={onSaveSmartPlaylist}
          onDeleteSmartPlaylist={onDeleteSmartPlaylist}
          onDownloadSmartPlaylistOffline={onDownloadSmartPlaylistOffline}
          onSaveSmartPlaylistAsManual={onSaveSmartPlaylistAsManual}
          onDeleteOfflineBundle={offline.deleteBundle}
          onPlayTrack={(track, contextTracks) => player.playTrackFromList(track, contextTracks)}
          onShuffleTracks={onShuffleTracks}
          onTogglePlayPause={player.togglePlayPause}
          onPreferenceChange={onPreferenceChange}
          onSelectTag={onSelectTagFromTrack}
          onEditMetadata={onEditMetadata}
          onPlayTrackNext={player.playTrackNext}
          onEnqueueTrack={player.enqueueTrack}
          onAddToPlaylist={onAddToPlaylist}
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
        playlists={manualPlaylists.playlists}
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
        onAddToPlaylist={onAddToPlaylist}
      />
    );
  }

  return (
    <QueuePanel
      player={player}
      isOnline={offline.isOnline}
      onSaveAsPlaylist={onSaveQueueAsManual}
    />
  );
}
