import type { Preference, Track, VibeId } from "@hum/domain";
import type { TrackMetadataUpdate } from "../api/client";
import type { FileUploadsController } from "../hooks/use-file-uploads";
import type { LibrarySettingsController } from "../hooks/use-library-settings";
import type { PlaylistModalsController } from "../hooks/use-playlist-modals";
import type { PlaylistsController } from "../hooks/use-playlists";
import { AddToPlaylistModal } from "./AddToPlaylistModal";
import { HiddenLiveTracksDrawer } from "./HiddenLiveTracksDrawer";
import { PlaylistEditorModal } from "./PlaylistEditorModal";
import { TrackMetadataDrawer } from "./TrackMetadataDrawer";
import { UploadDropzone } from "./UploadDropzone";

export interface AppOverlaysProps {
  readonly editingTrack: Track | null;
  readonly hiddenLiveDrawerOpen: boolean;
  readonly isOnline: boolean;
  readonly activeTrackId: string | null;
  readonly librarySettings: LibrarySettingsController;
  readonly manualPlaylists: PlaylistsController;
  readonly playlistModals: PlaylistModalsController;
  readonly uploads: FileUploadsController;
  readonly onCloseMetadataDrawer: () => void;
  readonly onCloseHiddenLiveDrawer: () => void;
  readonly onSaveMetadata: (trackId: string, patch: TrackMetadataUpdate) => Promise<void>;
  readonly onAttachTag: (trackId: string, tagName: string) => Promise<void>;
  readonly onDetachTag: (trackId: string, tagName: string) => Promise<void>;
  readonly onToggleVibe: (track: Track, vibeId: VibeId) => Promise<void>;
  readonly onPreferenceChange: (track: Track, next: Preference) => void;
  readonly onLikeAndKeepLiveTrack: (track: Track) => void;
  readonly onPlayTrack: (track: Track, contextTracks: readonly Track[]) => void;
}

export function AppOverlays({
  editingTrack,
  hiddenLiveDrawerOpen,
  isOnline,
  activeTrackId,
  librarySettings,
  manualPlaylists,
  playlistModals,
  uploads,
  onCloseMetadataDrawer,
  onCloseHiddenLiveDrawer,
  onSaveMetadata,
  onAttachTag,
  onDetachTag,
  onToggleVibe,
  onPreferenceChange,
  onLikeAndKeepLiveTrack,
  onPlayTrack,
}: AppOverlaysProps): React.JSX.Element {
  return (
    <>
      <TrackMetadataDrawer
        track={editingTrack}
        onClose={onCloseMetadataDrawer}
        onSaveMetadata={onSaveMetadata}
        onAttachTag={onAttachTag}
        onDetachTag={onDetachTag}
        onToggleVibe={onToggleVibe}
        onPreferenceChange={onPreferenceChange}
      />

      <HiddenLiveTracksDrawer
        open={hiddenLiveDrawerOpen}
        isOnline={isOnline}
        hideLiveRecordings={librarySettings.hideLiveRecordings}
        likedLiveTrackCount={librarySettings.likedLiveTrackCount}
        activeTrackId={activeTrackId}
        onClose={onCloseHiddenLiveDrawer}
        onLikeAndKeep={onLikeAndKeepLiveTrack}
        onPlayTrack={onPlayTrack}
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
    </>
  );
}
