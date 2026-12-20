import type { CreatePlaylistInput, PlaylistSummary, Track } from "@hum/domain";
import { ArrowLeft, Check, Info, Plus, Search } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import type { AddPlaylistTracksResponse } from "../api/client";
import { type AddTrackFeedbackState, classifyAddTrackOutcome } from "../hooks/use-playlists";
import { PlaylistCover } from "./PlaylistCover";
import { TrackArtwork } from "./TrackArtwork";

export interface AddToPlaylistModalProps {
  readonly track: Track | null;
  readonly playlists: readonly PlaylistSummary[];
  readonly isOnline: boolean;
  readonly onClose: () => void;
  readonly onAddTrack: (
    playlistId: string,
    trackIds: readonly string[],
  ) => Promise<AddPlaylistTracksResponse>;
  readonly onCreatePlaylist: (input: CreatePlaylistInput) => Promise<PlaylistSummary>;
}

export function AddToPlaylistModal({
  track,
  playlists,
  isOnline,
  onClose,
  onAddTrack,
  onCreatePlaylist,
}: AddToPlaylistModalProps): React.JSX.Element | null {
  const [filterQuery, setFilterQuery] = useState("");
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [busyPlaylistId, setBusyPlaylistId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [feedbackByPlaylistId, setFeedbackByPlaylistId] = useState<
    Readonly<Record<string, AddTrackFeedbackState>>
  >({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!track) {
      return;
    }
    setFilterQuery("");
    setNewPlaylistName("");
    setShowCreateForm(playlists.length === 0);
    setBusyPlaylistId(null);
    setIsCreating(false);
    setFeedbackByPlaylistId({});
    setErrorMessage(null);
  }, [playlists.length, track]);

  useEffect(() => {
    if (!track) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose, track]);

  if (!track) {
    return null;
  }

  const normalizedFilter = filterQuery.trim().toLowerCase();
  const visiblePlaylists = normalizedFilter
    ? playlists.filter((playlist) => playlist.name.toLowerCase().includes(normalizedFilter))
    : playlists;

  const handleSelectPlaylist = async (playlist: PlaylistSummary): Promise<void> => {
    if (!isOnline || busyPlaylistId !== null) {
      return;
    }
    setBusyPlaylistId(playlist.id);
    setErrorMessage(null);
    try {
      const result = await onAddTrack(playlist.id, [track.id]);
      const feedback = classifyAddTrackOutcome(result, track.id);
      setFeedbackByPlaylistId((prev) => ({
        ...prev,
        [playlist.id]: feedback,
      }));
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to add track to playlist");
    } finally {
      setBusyPlaylistId(null);
    }
  };

  const handleCreateAndAdd = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const trimmed = newPlaylistName.trim();
    if (!trimmed || !isOnline || isCreating) {
      return;
    }
    setIsCreating(true);
    setErrorMessage(null);
    try {
      const created = await onCreatePlaylist({
        name: trimmed,
        trackIds: [track.id],
      });
      setNewPlaylistName("");
      setShowCreateForm(false);
      setFeedbackByPlaylistId((prev) => ({
        ...prev,
        [created.id]: { status: "added", message: "Created & Added" },
      }));
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to create playlist");
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <button
        type="button"
        className="modal-backdrop-btn"
        aria-label="Close Add to Playlist dialog"
        onClick={onClose}
      />
      <dialog
        open
        className="playlist-modal playlist-modal--picker"
        aria-label={`Add ${track.metadata.title} to Playlist`}
      >
        <div className="playlist-modal-header">
          <button type="button" className="btn-secondary btn-xs" onClick={onClose}>
            <ArrowLeft size={14} />
            <span>Done</span>
          </button>
          <h2>Add to Playlist</h2>
        </div>

        <div className="picker-track-preview">
          <TrackArtwork
            artworkHash={track.artworkHash}
            title={track.metadata.title}
            variant="mini"
          />
          <div className="picker-track-meta">
            <div className="picker-track-title">{track.metadata.title}</div>
            <div className="picker-track-artist">
              {track.metadata.artist ?? "Unknown Artist"}
              {track.metadata.album ? ` · ${track.metadata.album}` : ""}
            </div>
          </div>
        </div>

        {showCreateForm ? (
          <form
            className="picker-inline-create"
            onSubmit={(event) => void handleCreateAndAdd(event)}
          >
            <input
              type="text"
              className="text-input"
              placeholder="New playlist name…"
              maxLength={200}
              value={newPlaylistName}
              disabled={!isOnline || isCreating}
              onChange={(event) => setNewPlaylistName(event.target.value)}
            />
            <button
              type="submit"
              className="btn-primary btn-xs"
              disabled={!isOnline || isCreating || newPlaylistName.trim().length === 0}
            >
              {isCreating ? "Creating…" : "Create & Add"}
            </button>
          </form>
        ) : (
          <button
            type="button"
            className="picker-new-btn"
            disabled={!isOnline}
            onClick={() => setShowCreateForm(true)}
          >
            <Plus size={15} />
            <span>Create new playlist</span>
          </button>
        )}

        {playlists.length > 5 ? (
          <div className="search-box picker-search-box">
            <Search size={14} className="search-icon" />
            <input
              type="search"
              className="search-input"
              placeholder="Filter playlists…"
              aria-label="Filter playlists"
              value={filterQuery}
              onChange={(event) => setFilterQuery(event.target.value)}
            />
          </div>
        ) : null}

        {errorMessage ? (
          <div className="error-banner" role="alert">
            <span>{errorMessage}</span>
          </div>
        ) : null}

        {visiblePlaylists.length === 0 ? (
          <p className="empty-subtitle picker-empty">
            {playlists.length === 0
              ? "Create your first manual playlist above to add this track."
              : "No playlists match your filter."}
          </p>
        ) : (
          <ul className="picker-list" aria-label="Manual Playlists">
            {visiblePlaylists.map((playlist) => {
              const feedback = feedbackByPlaylistId[playlist.id];
              const isBusy = busyPlaylistId === playlist.id;
              return (
                <li key={playlist.id} className="picker-list-item">
                  <button
                    type="button"
                    className={`picker-row ${feedback ? `picker-row--${feedback.status}` : ""}`}
                    disabled={!isOnline || isBusy}
                    onClick={() => void handleSelectPlaylist(playlist)}
                  >
                    <PlaylistCover
                      name={playlist.name}
                      coverStyle={playlist.coverStyle}
                      coverPreset={playlist.coverPreset}
                      coverImageHash={playlist.coverImageHash}
                      mosaicArtworkHashes={playlist.mosaicArtworkHashes}
                      variant="mini"
                    />
                    <div className="picker-row-info">
                      <span className="picker-row-title">{playlist.name}</span>
                      <span className="picker-row-sub">
                        {playlist.trackCount} {playlist.trackCount === 1 ? "track" : "tracks"}
                      </span>
                    </div>
                    <div className="picker-row-status">
                      {isBusy ? (
                        <span className="picker-badge">Adding…</span>
                      ) : feedback?.status === "added" ? (
                        <span className="picker-badge picker-badge--added">
                          <Check size={12} />
                          {feedback.message}
                        </span>
                      ) : feedback?.status === "duplicate" ? (
                        <span className="picker-badge picker-badge--duplicate">
                          <Info size={12} />
                          {feedback.message}
                        </span>
                      ) : (
                        <Plus size={15} className="picker-row-plus" />
                      )}
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </dialog>
    </div>
  );
}
