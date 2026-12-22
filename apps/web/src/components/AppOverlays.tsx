import type {
  AlbumSummary,
  ArtistSummary,
  ContentRating,
  PlaybackContextSource,
  PlaylistSummary,
  Preference,
  SmartPlaylist,
  Track,
  Vibe,
  VibeId,
} from "@hum/domain";
import { lazy } from "react";
import type { TrackMetadataUpdate } from "../api/client";
import type { FamilyModeController } from "../hooks/use-family-mode";
import type { FileUploadsController } from "../hooks/use-file-uploads";
import type { LibrarySettingsController } from "../hooks/use-library-settings";
import type { PlaylistModalsController } from "../hooks/use-playlist-modals";
import type { PlaylistsController } from "../hooks/use-playlists";
import type { ProfilesController } from "../hooks/use-profiles";
import { AddToPlaylistModal } from "./AddToPlaylistModal";
import { HiddenLiveTracksDrawer } from "./HiddenLiveTracksDrawer";
import { LazyViewBoundary } from "./LazyViewBoundary";
import { PlaylistEditorModal } from "./PlaylistEditorModal";
import { ProfilePickerModal } from "./ProfilePickerModal";
import { TrackMetadataDrawer } from "./TrackMetadataDrawer";
import { UniversalSearchModal } from "./UniversalSearchModal";
import { UploadDropzone } from "./UploadDropzone";

const LazyFamilyModeReviewDrawer = lazy(() =>
  import("./FamilyModeReviewDrawer").then((m) => ({ default: m.FamilyModeReviewDrawer })),
);

export interface AppOverlaysProps {
  readonly editingTrack: Track | null;
  readonly hiddenLiveDrawerOpen: boolean;
  readonly universalSearchOpen: boolean;
  readonly isAuthenticated: boolean;
  readonly isOnline: boolean;
  readonly activeTrackId: string | null;
  readonly librarySettings: LibrarySettingsController;
  readonly familyMode: FamilyModeController;
  readonly profiles: ProfilesController;
  readonly manualPlaylists: PlaylistsController;
  readonly playlistModals: PlaylistModalsController;
  readonly uploads: FileUploadsController;
  readonly onManageProfiles: () => void;
  readonly onCloseMetadataDrawer: () => void;
  readonly onCloseHiddenLiveDrawer: () => void;
  readonly onCloseUniversalSearch: () => void;
  readonly onSaveMetadata: (trackId: string, patch: TrackMetadataUpdate) => Promise<void>;
  readonly onAttachTag: (trackId: string, tagName: string) => Promise<void>;
  readonly onDetachTag: (trackId: string, tagName: string) => Promise<void>;
  readonly onToggleVibe: (track: Track, vibeId: VibeId) => Promise<void>;
  readonly onPreferenceChange: (track: Track, next: Preference) => void;
  readonly onSetContentRating?: (trackId: string, rating: ContentRating) => Promise<void>;
  readonly onLikeAndKeepLiveTrack: (track: Track) => void;
  readonly onPlayTrack: (
    track: Track,
    contextTracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
  readonly onPlayTrackNext: (track: Track) => void;
  readonly onEnqueueTrack: (track: Track) => void;
  readonly onOpenAlbumFromSearch: (album: AlbumSummary) => void;
  readonly onOpenArtistFromSearch: (artist: ArtistSummary) => void;
  readonly onOpenPlaylistFromSearch: (playlist: PlaylistSummary) => void;
  readonly onOpenSmartPlaylistFromSearch: (playlist: SmartPlaylist) => void;
  readonly onOpenVibeFromSearch: (vibe: Vibe) => void;
}

export function AppOverlays({
  editingTrack,
  hiddenLiveDrawerOpen,
  universalSearchOpen,
  isAuthenticated,
  isOnline,
  activeTrackId,
  librarySettings,
  familyMode,
  profiles,
  manualPlaylists,
  playlistModals,
  uploads,
  onManageProfiles,
  onCloseMetadataDrawer,
  onCloseHiddenLiveDrawer,
  onCloseUniversalSearch,
  onSaveMetadata,
  onAttachTag,
  onDetachTag,
  onToggleVibe,
  onPreferenceChange,
  onSetContentRating,
  onLikeAndKeepLiveTrack,
  onPlayTrack,
  onPlayTrackNext,
  onEnqueueTrack,
  onOpenAlbumFromSearch,
  onOpenArtistFromSearch,
  onOpenPlaylistFromSearch,
  onOpenSmartPlaylistFromSearch,
  onOpenVibeFromSearch,
}: AppOverlaysProps): React.JSX.Element {
  return (
    <>
      <UniversalSearchModal
        open={universalSearchOpen}
        isAuthenticated={isAuthenticated}
        isOnline={isOnline}
        onClose={onCloseUniversalSearch}
        onPlayTrack={onPlayTrack}
        onPlayTrackNext={onPlayTrackNext}
        onEnqueueTrack={onEnqueueTrack}
        onOpenAlbum={onOpenAlbumFromSearch}
        onOpenArtist={onOpenArtistFromSearch}
        onOpenPlaylist={onOpenPlaylistFromSearch}
        onOpenSmartPlaylist={onOpenSmartPlaylistFromSearch}
        onOpenVibe={onOpenVibeFromSearch}
      />

      <TrackMetadataDrawer
        track={editingTrack}
        onClose={onCloseMetadataDrawer}
        onSaveMetadata={onSaveMetadata}
        onAttachTag={onAttachTag}
        onDetachTag={onDetachTag}
        onToggleVibe={onToggleVibe}
        onPreferenceChange={onPreferenceChange}
        onSetContentRating={onSetContentRating}
      />

      {familyMode.drawerOpen ? (
        <LazyViewBoundary resetKey="family-mode-drawer" label="Family Mode Review">
          <LazyFamilyModeReviewDrawer
            open={familyMode.drawerOpen}
            isOnline={isOnline}
            familyMode={familyMode}
            activeTrackId={activeTrackId}
            onClose={familyMode.closeDrawer}
            onPlayTrack={(track, contextTracks) =>
              onPlayTrack(track, contextTracks, {
                kind: "library",
                label: "Explicit Tracks Review",
              })
            }
          />
        </LazyViewBoundary>
      ) : null}

      <HiddenLiveTracksDrawer
        open={hiddenLiveDrawerOpen}
        isOnline={isOnline}
        hideLiveRecordings={librarySettings.hideLiveRecordings}
        likedLiveTrackCount={librarySettings.likedLiveTrackCount}
        activeTrackId={activeTrackId}
        onClose={onCloseHiddenLiveDrawer}
        onLikeAndKeep={onLikeAndKeepLiveTrack}
        onPlayTrack={(track, contextTracks) =>
          onPlayTrack(track, contextTracks, {
            kind: "library",
            label: "Hidden Live Recordings",
          })
        }
      />

      <AddToPlaylistModal
        track={playlistModals.addingTrack}
        playlists={manualPlaylists.playlists}
        isOnline={isOnline}
        onClose={playlistModals.closeAddToPlaylist}
        onAddTrack={manualPlaylists.addTracksToPlaylist}
        onCreatePlaylist={(input) => manualPlaylists.createPlaylist(input)}
      />

      <PlaylistEditorModal
        open={playlistModals.editorOpen}
        editingPlaylist={playlistModals.editingPlaylist}
        snapshotSeed={playlistModals.snapshotSeed}
        isOnline={isOnline}
        onClose={playlistModals.closeEditor}
        onCreate={playlistModals.handleCreate}
        onUpdate={playlistModals.handleUpdate}
      />

      <UploadDropzone
        isDragging={uploads.isDraggingFiles}
        uploads={uploads.uploads}
        onDismissUploads={uploads.dismissUploads}
      />

      <ProfilePickerModal
        profilesController={profiles}
        isOnline={isOnline}
        onManageProfiles={onManageProfiles}
      />
    </>
  );
}
