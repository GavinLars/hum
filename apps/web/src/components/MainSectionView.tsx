import type {
  EditorialCollectionId,
  PlaybackContextSource,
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
import type { AuthBootstrapController } from "../hooks/use-auth-bootstrap";
import type { EqualizerController } from "../hooks/use-equalizer";
import type { FamilyModeController } from "../hooks/use-family-mode";
import type { HomeFeedController } from "../hooks/use-home-feed";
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
import type { NavigationSection } from "./Sidebar";
import { TrackList } from "./TrackList";

const LazyHomeView = lazy(() => import("./HomeView").then((m) => ({ default: m.HomeView })));
const LazyEditorialCollectionView = lazy(() =>
  import("./EditorialCollectionView").then((m) => ({ default: m.EditorialCollectionView })),
);
const LazyLibraryBrowseView = lazy(() =>
  import("./LibraryBrowseView").then((m) => ({ default: m.LibraryBrowseView })),
);
const LazySettingsView = lazy(() =>
  import("./SettingsView").then((m) => ({ default: m.SettingsView })),
);
const LazyRecapView = lazy(() => import("./RecapView").then((m) => ({ default: m.RecapView })));
const LazyPlaylistsView = lazy(() =>
  import("./PlaylistsView").then((m) => ({ default: m.PlaylistsView })),
);

export interface MainSectionViewProps {
  readonly activeSection: NavigationSection;
  readonly selectedEditorialCollectionId?: EditorialCollectionId | null | undefined;
  readonly selectedTag?: string | null | undefined;
  readonly searchQuery?: string | undefined;
  readonly showBrowseView: boolean;
  readonly showLibraryTrackList: boolean;
  readonly tags: readonly Tag[];
  readonly paginatedTracks: PaginatedTracksState;
  readonly home: HomeFeedController;
  readonly libraryBrowse: LibraryBrowseController;
  readonly manualPlaylists: PlaylistsController;
  readonly smartPlaylists: SmartPlaylistsController;
  readonly vibes: VibesController;
  readonly recap: RecapController;
  readonly libraryRoots: LibraryRootsController;
  readonly librarySettings: LibrarySettingsController;
  readonly familyMode: FamilyModeController;
  readonly auth: AuthBootstrapController;
  readonly eq: EqualizerController;
  readonly onOpenEq: () => void;
  readonly onOpenHiddenLiveDrawer: () => void;
  readonly onOpenDisliked: () => void;
  readonly onSelectTagFromSettings: (tagName: string | null) => void;
  readonly onOpenOfflineBundles: () => void;
  readonly onLibraryChanged: () => void;
  readonly offline: OfflineBundlesController;
  readonly player: AudioPlayerController;
  readonly onShuffleTracks: (
    tracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
  readonly onPreferenceChange: (track: Track, nextPreference: Preference) => void;
  readonly onToggleVibe?: ((track: Track, vibeId: VibeId) => Promise<void>) | undefined;
  readonly onSelectTagFromTrack: (tagName: string) => void;
  readonly onEditMetadata?: ((track: Track) => void) | undefined;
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
  readonly onNavigateToArtist?: ((artistName: string) => void) | undefined;
  readonly onNavigateToAlbum?: ((albumName: string, artist?: string | null) => void) | undefined;
  readonly onOpenVibe?: ((vibe: Vibe) => void) | undefined;
  readonly onOpenEditorialCollection?: ((collectionId: EditorialCollectionId) => void) | undefined;
  readonly onCloseEditorialCollection?: (() => void) | undefined;
  readonly onOpenPlaylistById?: ((playlistId: string) => void) | undefined;
  readonly onSelectSection?: ((section: NavigationSection) => void) | undefined;
  readonly offlineResetNonce?: number | undefined;
}

export function MainSectionView({
  activeSection,
  selectedEditorialCollectionId = null,
  selectedTag = null,
  searchQuery = "",
  showBrowseView,
  showLibraryTrackList,
  tags,
  paginatedTracks,
  home,
  libraryBrowse,
  manualPlaylists,
  smartPlaylists,
  vibes,
  recap,
  libraryRoots,
  librarySettings,
  familyMode,
  auth,
  eq,
  onOpenEq,
  onOpenHiddenLiveDrawer,
  onOpenDisliked,
  onSelectTagFromSettings,
  onOpenOfflineBundles,
  onLibraryChanged,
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
  onNavigateToArtist,
  onNavigateToAlbum,
  onOpenVibe,
  onOpenEditorialCollection,
  onCloseEditorialCollection,
  onOpenPlaylistById,
  onSelectSection,
  offlineResetNonce,
}: MainSectionViewProps): React.JSX.Element {
  const activeTrackId = player.currentTrack?.id ?? null;
  const trimmedSearch = searchQuery.trim();
  const libraryContextSource: PlaybackContextSource =
    activeSection === "liked"
      ? { kind: "library", label: "Liked Tracks" }
      : activeSection === "disliked"
        ? { kind: "library", label: "Disliked Tracks" }
        : activeSection === "tags" && selectedTag
          ? { kind: "library", label: `#${selectedTag}` }
          : trimmedSearch.length > 0
            ? { kind: "search", label: `Search: “${trimmedSearch}”` }
            : { kind: "library", label: "Library" };

  if (activeSection === "home") {
    if (selectedEditorialCollectionId !== null) {
      const initialCollection =
        home.feed?.editorialCollections.find(
          (entry) => entry.id === selectedEditorialCollectionId,
        ) ?? null;
      return (
        <LazyViewBoundary
          resetKey={`collection:${auth.activeProfileId}:${selectedEditorialCollectionId}`}
          label="Collection"
        >
          <LazyEditorialCollectionView
            key={`${auth.activeProfileId}:${selectedEditorialCollectionId}`}
            collectionId={selectedEditorialCollectionId}
            initialCollection={initialCollection}
            profileId={auth.activeProfileId}
            hideLiveRecordings={librarySettings.hideLiveRecordings}
            isOnline={offline.isOnline}
            activeTrackId={activeTrackId}
            isPlaying={player.isPlaying}
            isFlowOrdering={player.isFlowOrdering}
            onBack={() => onCloseEditorialCollection?.()}
            onPlayTrack={(track, contextTracks, contextSource) =>
              player.playTrackFromList(track, contextTracks, contextSource)
            }
            onShuffleTracks={onShuffleTracks}
            onPlayFlowOrder={(tracks, contextSource) =>
              void player.playTracksInFlowOrder(tracks, contextSource)
            }
            onTogglePlayPause={player.togglePlayPause}
            onPreferenceChange={onPreferenceChange}
            onToggleVibe={onToggleVibe}
            onEditMetadata={onEditMetadata}
            onPlayTrackNext={player.playTrackNext}
            onEnqueueTrack={player.enqueueTrack}
            onStartRadio={(track) =>
              void player.startRadio(
                { kind: "track", trackId: track.id },
                { seedTrack: track, label: `${track.metadata.title} Radio` },
              )
            }
            onAddToPlaylist={onAddToPlaylist}
            onNavigateToArtist={onNavigateToArtist}
            onNavigateToAlbum={onNavigateToAlbum}
          />
        </LazyViewBoundary>
      );
    }

    return (
      <LazyViewBoundary resetKey="home" label="Home">
        <LazyHomeView
          home={home}
          player={player}
          isOnline={offline.isOnline}
          getBundleForVibe={offline.getBundleForVibe}
          onOpenEditorialCollection={(collectionId) => onOpenEditorialCollection?.(collectionId)}
          onOpenAlbum={(albumName, artist) => onNavigateToAlbum?.(albumName, artist)}
          onOpenArtist={(artistName) => onNavigateToArtist?.(artistName)}
          onOpenVibe={(vibe) => onOpenVibe?.(vibe)}
          onOpenPlaylist={(playlistId) => onOpenPlaylistById?.(playlistId)}
          onOpenLibrary={() => onSelectSection?.("library")}
          onOpenLiked={() => onSelectSection?.("liked")}
          onOpenRecap={() => onSelectSection?.("recap")}
          onOpenPlaylists={() => onSelectSection?.("smart-playlists")}
        />
      </LazyViewBoundary>
    );
  }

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
          onPlayTrack={(track, contextTracks, contextSource) =>
            player.playTrackFromList(track, contextTracks, contextSource)
          }
          onShuffleTracks={onShuffleTracks}
          onTogglePlayPause={player.togglePlayPause}
          onPreferenceChange={onPreferenceChange}
          onToggleVibe={onToggleVibe}
          onEditMetadata={onEditMetadata}
          onPlayTrackNext={player.playTrackNext}
          onEnqueueTrack={player.enqueueTrack}
          onStartRadio={(seed, options) => void player.startRadio(seed, options)}
          onAddToPlaylist={onAddToPlaylist}
          onNavigateToArtist={onNavigateToArtist}
          onNavigateToAlbum={onNavigateToAlbum}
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
        onPlayTrack={(track) =>
          player.playTrackFromList(track, paginatedTracks.tracks, libraryContextSource)
        }
        onTogglePlayPause={player.togglePlayPause}
        onPreferenceChange={onPreferenceChange}
        onToggleVibe={onToggleVibe}
        onSelectTag={onSelectTagFromTrack}
        onEditMetadata={onEditMetadata}
        onPlayTrackNext={player.playTrackNext}
        onEnqueueTrack={player.enqueueTrack}
        onStartRadio={(track) =>
          void player.startRadio(
            { kind: "track", trackId: track.id },
            { seedTrack: track, label: `${track.metadata.title} Radio` },
          )
        }
        onAddToPlaylist={onAddToPlaylist}
        onNavigateToArtist={onNavigateToArtist}
        onNavigateToAlbum={onNavigateToAlbum}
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
          onPlayTrack={(track, contextTracks, contextSource) =>
            player.playTrackFromList(track, contextTracks, contextSource)
          }
          onShuffleTracks={onShuffleTracks}
          onPlayFlowOrder={(tracks, contextSource) =>
            void player.playTracksInFlowOrder(tracks, contextSource)
          }
          isFlowOrdering={player.isFlowOrdering}
          onTogglePlayPause={player.togglePlayPause}
          onPreferenceChange={onPreferenceChange}
          onToggleVibe={onToggleVibe}
          onSelectTag={onSelectTagFromTrack}
          onEditMetadata={onEditMetadata}
          onPlayTrackNext={player.playTrackNext}
          onEnqueueTrack={player.enqueueTrack}
          onAddToPlaylist={onAddToPlaylist}
          onNavigateToArtist={onNavigateToArtist}
          onNavigateToAlbum={onNavigateToAlbum}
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
          onPlayTrack={(track, contextTracks, contextSource) =>
            player.playTrackFromList(track, contextTracks, contextSource)
          }
          onTogglePlayPause={player.togglePlayPause}
          onNavigateToArtist={onNavigateToArtist}
          onNavigateToAlbum={onNavigateToAlbum}
        />
      </LazyViewBoundary>
    );
  }

  if (activeSection === "settings") {
    return (
      <LazyViewBoundary resetKey="settings" label="Settings">
        <LazySettingsView
          auth={auth}
          eq={eq}
          libraryRoots={libraryRoots}
          librarySettings={librarySettings}
          familyMode={familyMode}
          offline={offline}
          tags={tags}
          isOnline={offline.isOnline}
          onOpenEq={onOpenEq}
          onOpenHiddenLiveDrawer={onOpenHiddenLiveDrawer}
          onOpenDisliked={onOpenDisliked}
          onSelectTag={onSelectTagFromSettings}
          onOpenOfflineBundles={onOpenOfflineBundles}
          onLibraryChanged={onLibraryChanged}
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
      onNavigateToArtist={onNavigateToArtist}
      onNavigateToAlbum={onNavigateToAlbum}
    />
  );
}
