import type {
  CreatePlaylistInput,
  PlaylistSummary,
  SmartPlaylist,
  Track,
  UpdatePlaylistInput,
  Vibe,
} from "@hum/domain";
import { useCallback, useMemo, useState } from "react";
import type { PlaylistSnapshotSeed } from "../components/PlaylistEditorModal";

export interface UsePlaylistModalsOptions {
  readonly createPlaylist: (
    input: CreatePlaylistInput,
    coverFile?: File | null,
  ) => Promise<PlaylistSummary>;
  readonly updatePlaylist: (
    id: string,
    patch: UpdatePlaylistInput,
    coverFile?: File | null,
  ) => Promise<PlaylistSummary>;
  readonly onPlaylistCreated: (created: PlaylistSummary) => void;
}

export interface PlaylistModalsController {
  readonly addingTrack: Track | null;
  readonly editorOpen: boolean;
  readonly editingPlaylist: PlaylistSummary | null;
  readonly snapshotSeed: PlaylistSnapshotSeed | null;
  openAddToPlaylist(track: Track): void;
  closeAddToPlaylist(): void;
  openCreate(): void;
  openEdit(playlist: PlaylistSummary): void;
  openSaveSmartPlaylist(playlist: SmartPlaylist, tracks: readonly Track[]): void;
  openSaveVibe(vibe: Vibe, tracks: readonly Track[]): void;
  openSaveQueue(tracks: readonly Track[]): void;
  closeEditor(): void;
  handleCreate(input: CreatePlaylistInput, coverFile: File | null): Promise<PlaylistSummary>;
  handleUpdate(
    id: string,
    patch: UpdatePlaylistInput,
    coverFile: File | null,
  ): Promise<PlaylistSummary>;
}

function extractMosaicHashes(tracks: readonly Track[]): readonly string[] {
  const hashes: string[] = [];
  for (const track of tracks) {
    if (track.artworkHash && !hashes.includes(track.artworkHash)) {
      hashes.push(track.artworkHash);
      if (hashes.length >= 4) {
        break;
      }
    }
  }
  return hashes;
}

export function usePlaylistModals({
  createPlaylist,
  updatePlaylist,
  onPlaylistCreated,
}: UsePlaylistModalsOptions): PlaylistModalsController {
  const [addingTrack, setAddingTrack] = useState<Track | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingPlaylist, setEditingPlaylist] = useState<PlaylistSummary | null>(null);
  const [snapshotSeed, setSnapshotSeed] = useState<PlaylistSnapshotSeed | null>(null);

  const openAddToPlaylist = useCallback((track: Track): void => {
    setAddingTrack(track);
  }, []);

  const closeAddToPlaylist = useCallback((): void => {
    setAddingTrack(null);
  }, []);

  const openCreate = useCallback((): void => {
    setEditingPlaylist(null);
    setSnapshotSeed(null);
    setEditorOpen(true);
  }, []);

  const openEdit = useCallback((playlist: PlaylistSummary): void => {
    setEditingPlaylist(playlist);
    setSnapshotSeed(null);
    setEditorOpen(true);
  }, []);

  const openSnapshot = useCallback(
    (name: string, tracks: readonly Track[], sourceLabel: string): void => {
      setEditingPlaylist(null);
      setSnapshotSeed({
        name,
        trackIds: tracks.map((track) => track.id),
        mosaicArtworkHashes: extractMosaicHashes(tracks),
        sourceLabel,
      });
      setEditorOpen(true);
    },
    [],
  );

  const openSaveSmartPlaylist = useCallback(
    (playlist: SmartPlaylist, tracks: readonly Track[]): void => {
      openSnapshot(playlist.name, tracks, "Smart Playlist");
    },
    [openSnapshot],
  );

  const openSaveVibe = useCallback(
    (vibe: Vibe, tracks: readonly Track[]): void => {
      openSnapshot(`${vibe.label} Vibe`, tracks, `${vibe.label} Vibe`);
    },
    [openSnapshot],
  );

  const openSaveQueue = useCallback(
    (tracks: readonly Track[]): void => {
      openSnapshot("Queue Snapshot", tracks, "Playback Queue");
    },
    [openSnapshot],
  );

  const closeEditor = useCallback((): void => {
    setEditorOpen(false);
  }, []);

  const handleCreate = useCallback(
    async (input: CreatePlaylistInput, coverFile: File | null): Promise<PlaylistSummary> => {
      const created = await createPlaylist(input, coverFile);
      onPlaylistCreated(created);
      return created;
    },
    [createPlaylist, onPlaylistCreated],
  );

  const handleUpdate = useCallback(
    async (
      id: string,
      patch: UpdatePlaylistInput,
      coverFile: File | null,
    ): Promise<PlaylistSummary> => {
      return updatePlaylist(id, patch, coverFile);
    },
    [updatePlaylist],
  );

  return useMemo(
    () => ({
      addingTrack,
      editorOpen,
      editingPlaylist,
      snapshotSeed,
      openAddToPlaylist,
      closeAddToPlaylist,
      openCreate,
      openEdit,
      openSaveSmartPlaylist,
      openSaveVibe,
      openSaveQueue,
      closeEditor,
      handleCreate,
      handleUpdate,
    }),
    [
      addingTrack,
      closeAddToPlaylist,
      closeEditor,
      editingPlaylist,
      editorOpen,
      handleCreate,
      handleUpdate,
      openAddToPlaylist,
      openCreate,
      openEdit,
      openSaveQueue,
      openSaveSmartPlaylist,
      openSaveVibe,
      snapshotSeed,
    ],
  );
}
