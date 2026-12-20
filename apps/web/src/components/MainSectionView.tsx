import type {
  PlaylistSummary,
  Preference,
  SmartPlaylist,
  Tag,
  Track,
  Vibe,
  VibeId,
} from "@hum/domain";
import { lazy } from "react";
import type { CreateSmartPlaylistInput } from "../api/client";
import type { LibraryBrowseController } from "../hooks/use-library-browse";
import type { LibraryRootsController } from "../hooks/use-library-roots";
import type { LibrarySettingsController } from "../hooks/use-library-settings";
import type { PaginatedTracksState } from "../hooks/use-paginated-tracks";
import type { PlaylistsController } from "../hooks/use-playlists";
import type { RecapController } from "../hooks/use-recap";
import type { SmartPlaylistsController } from "../hooks/use-smart-playlists";
import type { VibesController } from "../hooks/use-vibes";
import type { OfflineBundlesController } from "../offline/use-offline-bundles";
import type { AudioPlayerController } from "../player/use-audio-player";
import { LazyViewBoundary } from "./LazyViewBoundary";
import { OfflineBundlesView } from "./OfflineBundlesView";
import { QueuePanel } from "./QueuePanel";
import type { QuickAccessTarget } from "./QuickAccessHub";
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
  readonly vibes: VibesController;
  readonly recap: RecapController;
  readonly libraryRoots: LibraryRootsController;
  readonly librarySettings?: LibrarySettingsController | undefined;
  readonly onOpenHiddenLiveDrawer?: (() => void) | undefined;
  readonly offline: OfflineBundlesController;
  readonly player: AudioPlayerController;
  readonly onShuffleTracks: (tracks: readonly Track[]) => void;
  readonly onPreferenceChange: (track: Track, nextPreference: Preference) => void;
  readonly onToggleVibe?: ((track: Track, vibeId: VibeId) => Promise<void>) | undefined;
  readonly onSelectTagFromTrack: (tagName: string) => void;
  readonly onEditMetadata: (track: Track) => void;
  readonly onAddToPlaylist: (track: Track) => void;
  readonly onOpenCreateManualPlaylist: () => void;
  readonly onOpenEditManualPlaylist: (playlist: PlaylistSummary) => void;
  readonly onDeleteManualPlaylist: (playlist: PlaylistSummary) => Promise<void>;
  readonly onSaveSmartPlaylist: (
    input: CreateSmartPlaylistInput,
    existingId: string | null,
  ) => Promise<void>;
  readonly onDeleteSmartPlaylist: (playlist: SmartPlaylist) => Promise<void>;
  readonly onSaveSmartPlaylistAsManual: (playlist: SmartPlaylist, tracks: readonly Track[]) => void;
  readonly onSaveVibeAsManual: (vibe: Vibe, tracks: readonly Track[]) => void;
  readonly onSaveQueueAsManual: (tracks: readonly Track[]) => void;
  readonly showQuickAccess?: boolean | undefined;
  readonly onQuickAccess?: ((target: QuickAccessTarget) => void) | undefined;
  readonly offlineResetNonce?: number | undefined;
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
  vibes,
  recap,
  libraryRoots,
  librarySettings,
  onOpenHiddenLiveDrawer,
  offline,
  player,
  onShuffleTracks,
  onPreferenceChange,
  onToggleVibe,
  onSelectTagFromTrack,
  onEditMetadata,
  onAddToPlaylist,
  onOpenCreateManualPlaylist,
  onOpenEditManualPlaylist,
  onDeleteManualPlaylist,
  onSaveSmartPlaylist,
  onDeleteSmartPlaylist,
  onSaveSmartPlaylistAsManual,
  onSaveVibeAsManual,
  onSaveQueueAsManual,
  showQuickAccess,
  onQuickAccess,
  offlineResetNonce,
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
          onToggleVibe={onToggleVibe}
          onEditMetadata={onEditMetadata}
          onPlayTrackNext={player.playTrackNext}
          onEnqueueTrack={player.enqueueTrack}
          onAddToPlaylist={onAddToPlaylist}
          quickAccessPlaylists={manualPlaylists.playlists}
          getBundleForVibe={offline.getBundleForVibe}
          onQuickAccess={onQuickAccess}
          showQuickAccess={showQuickAccess}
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
        isOnline={offline.isOnline}
        onPlayTrack={(track) => player.playTrackFromList(track, paginatedTracks.tracks)}
        onTogglePlayPause={player.togglePlayPause}
        onPreferenceChange={onPreferenceChange}
        onToggleVibe={onToggleVibe}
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
          vibes={vibes}
          tags={tags}
          isOnline={offline.isOnline}
          activeTrackId={activeTrackId}
          isPlaying={player.isPlaying}
          activeDownload={offline.activeDownload}
          getBundleForPlaylist={offline.getBundleForPlaylist}
          getBundleForSmartPlaylist={offline.getBundleForSmartPlaylist}
          getBundleForVibe={offline.getBundleForVibe}
          onOpenCreateManual={onOpenCreateManualPlaylist}
          onOpenEditManual={onOpenEditManualPlaylist}
          onDeleteManualPlaylist={onDeleteManualPlaylist}
          onDownloadManualPlaylistOffline={async (playlist, quality) => {
            await offline.downloadPlaylist(playlist, quality);
          }}
          onSaveSmartPlaylist={onSaveSmartPlaylist}
          onDeleteSmartPlaylist={onDeleteSmartPlaylist}
          onDownloadSmartPlaylistOffline={async (playlist, quality) => {
            await offline.downloadSmartPlaylist(playlist, quality);
          }}
          onDownloadVibeOffline={async (vibe, tracks, quality) => {
            await offline.downloadVibeBundle(vibe, tracks, quality);
          }}
          onSaveSmartPlaylistAsManual={onSaveSmartPlaylistAsManual}
          onSaveVibeAsManual={onSaveVibeAsManual}
          onDeleteOfflineBundle={offline.deleteBundle}
          onPlayTrack={(track, contextTracks) => player.playTrackFromList(track, contextTracks)}
          onShuffleTracks={onShuffleTracks}
          onTogglePlayPause={player.togglePlayPause}
          onPreferenceChange={onPreferenceChange}
          onToggleVibe={onToggleVibe}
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
        <LazyLibraryFoldersView
          controller={libraryRoots}
          isOnline={offline.isOnline}
          librarySettings={librarySettings}
          onOpenHiddenLiveDrawer={onOpenHiddenLiveDrawer}
        />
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
        onToggleVibe={onToggleVibe}
        onSelectTag={onSelectTagFromTrack}
        onEditMetadata={onEditMetadata}
        onPlayTrackNext={player.playTrackNext}
        onEnqueueTrack={player.enqueueTrack}
        onAddToPlaylist={onAddToPlaylist}
        resetNonce={offlineResetNonce}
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
