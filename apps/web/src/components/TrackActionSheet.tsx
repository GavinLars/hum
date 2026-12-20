import type { Preference, Track, VibeId } from "@hum/domain";
import {
  FolderPlus,
  Heart,
  ListPlus,
  ListStart,
  Pencil,
  Sparkles,
  ThumbsDown,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { TrackArtwork } from "./TrackArtwork";
import { VibePicker } from "./VibePicker";

export interface TrackActionSheetProps {
  readonly track: Track | null;
  readonly isOnline?: boolean | undefined;
  readonly onClose: () => void;
  readonly onPreferenceChange: (track: Track, next: Preference) => void;
  readonly onPlayTrackNext: (track: Track) => void;
  readonly onEnqueueTrack: (track: Track) => void;
  readonly onAddToPlaylist?: ((track: Track) => void) | undefined;
  readonly onToggleVibe?: ((track: Track, vibeId: VibeId) => Promise<void>) | undefined;
  readonly onEditMetadata: (track: Track) => void;
  readonly onRemoveFromPlaylist?: ((track: Track) => void) | undefined;
}

export function TrackActionSheet({
  track,
  isOnline = true,
  onClose,
  onPreferenceChange,
  onPlayTrackNext,
  onEnqueueTrack,
  onAddToPlaylist,
  onToggleVibe,
  onEditMetadata,
  onRemoveFromPlaylist,
}: TrackActionSheetProps): React.JSX.Element | null {
  const [vibesExpanded, setVibesExpanded] = useState(false);

  useEffect(() => {
    if (!track) {
      setVibesExpanded(false);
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

  const isLiked = track.preference === "liked";
  const isDisliked = track.preference === "disliked";

  const sheet = (
    <div className="track-action-sheet-backdrop">
      <button
        type="button"
        className="track-action-sheet-scrim"
        aria-label="Close track actions"
        onClick={onClose}
      />
      <dialog
        open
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
