import type { Preference, Track, VibeId } from "@hum/domain";
import {
  Disc3,
  FolderPlus,
  Heart,
  ListPlus,
  ListStart,
  Pencil,
  Radio,
  Sparkles,
  ThumbsDown,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useEscapeLayer, useFocusTrap } from "../hooks/use-overlay-dialog";
import { TrackArtwork } from "./TrackArtwork";
import { VibePicker } from "./VibePicker";

export interface TrackActionSheetProps {
  readonly track: Track | null;
  readonly isOnline?: boolean | undefined;
  readonly onClose: () => void;
  readonly onPreferenceChange: (track: Track, next: Preference) => void;
  readonly onPlayTrackNext: (track: Track) => void;
  readonly onEnqueueTrack: (track: Track) => void;
  readonly onStartRadio?: ((track: Track) => void) | undefined;
  readonly onAddToPlaylist?: ((track: Track) => void) | undefined;
  readonly onToggleVibe?: ((track: Track, vibeId: VibeId) => Promise<void>) | undefined;
  readonly onGoToAlbum?: ((albumName: string, artist?: string | null) => void) | undefined;
  readonly onGoToArtist?: ((artistName: string) => void) | undefined;
  readonly onEditMetadata?: ((track: Track) => void) | undefined;
  readonly onRemoveFromPlaylist?: ((track: Track) => void) | undefined;
}

export function TrackActionSheet({
  track,
  isOnline = true,
  onClose,
  onPreferenceChange,
  onPlayTrackNext,
  onEnqueueTrack,
  onStartRadio,
  onAddToPlaylist,
  onToggleVibe,
  onGoToAlbum,
  onGoToArtist,
  onEditMetadata,
  onRemoveFromPlaylist,
}: TrackActionSheetProps): React.JSX.Element | null {
  const [vibesExpanded, setVibesExpanded] = useState(false);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    if (!track) {
      setVibesExpanded(false);
    }
  }, [track]);

  useEscapeLayer(track !== null, onClose);
  useFocusTrap(dialogRef, track !== null);

  if (!track) {
    return null;
  }

  const isLiked = track.preference === "liked";
  const isDisliked = track.preference === "disliked";
  const trackArtistName = track.metadata.albumArtist ?? track.metadata.artist;
  const trackAlbumName = track.metadata.album;

  const sheet = (
    <div className="track-action-sheet-backdrop">
      <button
        type="button"
        className="track-action-sheet-scrim"
        aria-label="Close track actions"
        onClick={onClose}
      />
      <dialog
        ref={dialogRef}
        open
        aria-modal="true"
        className="track-action-sheet"
        aria-label={`Actions for ${track.metadata.title}`}
      >
        <div className="track-action-sheet-grabber" aria-hidden="true" />
        <div className="track-action-sheet-header">
          <TrackArtwork
            artworkHash={track.artworkHash}
            title={track.metadata.title}
            variant="row"
          />
          <div className="track-action-sheet-meta">
            <div className="track-action-sheet-title">{track.metadata.title}</div>
            <div className="track-action-sheet-artist">
              {track.metadata.artist ?? "Unknown Artist"}
              {track.metadata.album ? ` · ${track.metadata.album}` : ""}
            </div>
          </div>
          <button
            type="button"
            className="icon-btn track-action-sheet-close"
            aria-label="Close track actions"
            onClick={onClose}
          >
            <X size={20} />
          </button>
        </div>

        <div className="track-action-sheet-list">
          <button
            type="button"
            className={`track-action-sheet-item ${isLiked ? "track-action-sheet-item--liked" : ""}`}
            onClick={() => {
              onPreferenceChange(track, isLiked ? "neutral" : "liked");
              onClose();
            }}
          >
            <Heart size={18} fill={isLiked ? "currentColor" : "none"} />
            <span>{isLiked ? "Remove Like" : "Like"}</span>
          </button>

          <button
            type="button"
            className={`track-action-sheet-item ${isDisliked ? "track-action-sheet-item--disliked" : ""}`}
            onClick={() => {
              onPreferenceChange(track, isDisliked ? "neutral" : "disliked");
              onClose();
            }}
          >
            <ThumbsDown size={18} fill={isDisliked ? "currentColor" : "none"} />
            <span>{isDisliked ? "Remove Dislike" : "Dislike"}</span>
          </button>

          <button
            type="button"
            className="track-action-sheet-item"
            onClick={() => {
              onPlayTrackNext(track);
              onClose();
            }}
          >
            <ListStart size={18} />
            <span>Play Next</span>
          </button>

          <button
            type="button"
            className="track-action-sheet-item"
            onClick={() => {
              onEnqueueTrack(track);
              onClose();
            }}
          >
            <ListPlus size={18} />
            <span>Add to Queue</span>
          </button>

          {onStartRadio ? (
            <button
              type="button"
              className="track-action-sheet-item"
              disabled={!isOnline}
              onClick={() => {
                onStartRadio(track);
                onClose();
              }}
            >
              <Radio size={18} />
              <span>Start Radio</span>
            </button>
          ) : null}

          {onGoToAlbum && trackAlbumName ? (
            <button
              type="button"
              className="track-action-sheet-item"
              disabled={!isOnline}
              onClick={() => {
                onClose();
                onGoToAlbum(trackAlbumName, trackArtistName);
              }}
            >
              <Disc3 size={18} />
              <span>Go to Album</span>
            </button>
          ) : null}

          {onGoToArtist && trackArtistName ? (
            <button
              type="button"
              className="track-action-sheet-item"
              disabled={!isOnline}
              onClick={() => {
                onClose();
                onGoToArtist(trackArtistName);
              }}
            >
              <UserRound size={18} />
              <span>Go to Artist</span>
            </button>
          ) : null}

          {onAddToPlaylist ? (
            <button
              type="button"
              className="track-action-sheet-item"
              onClick={() => {
                onAddToPlaylist(track);
                onClose();
              }}
            >
              <FolderPlus size={18} />
              <span>Add to Playlist</span>
            </button>
          ) : null}

          {onToggleVibe ? (
            <div className="track-action-sheet-vibes-group">
              <button
                type="button"
                className="track-action-sheet-item"
                aria-expanded={vibesExpanded}
                onClick={() => setVibesExpanded((prev) => !prev)}
              >
                <Sparkles size={18} />
                <span>Vibes</span>
              </button>
              {vibesExpanded ? (
                <div className="track-action-sheet-vibes-picker">
                  <VibePicker
                    track={track}
                    variant="pills"
                    disabled={!isOnline}
                    onToggleVibe={onToggleVibe}
                  />
                </div>
              ) : null}
            </div>
          ) : null}

          {onEditMetadata ? (
            <button
              type="button"
              className="track-action-sheet-item"
              onClick={() => {
                onEditMetadata(track);
                onClose();
              }}
            >
              <Pencil size={18} />
              <span>Edit Track Metadata</span>
            </button>
          ) : null}

          {onRemoveFromPlaylist ? (
            <button
              type="button"
              className="track-action-sheet-item track-action-sheet-item--danger"
              disabled={!isOnline}
              onClick={() => {
                onRemoveFromPlaylist(track);
                onClose();
              }}
            >
              <Trash2 size={18} />
              <span>Remove from Playlist</span>
            </button>
          ) : null}
        </div>
      </dialog>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(sheet, document.body) : sheet;
}
