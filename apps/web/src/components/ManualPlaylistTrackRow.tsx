import { type Preference, type Track, isTrackHiddenInFamilyMode } from "@hum/domain";
import {
  ArrowDown,
  ArrowUp,
  FolderPlus,
  GripVertical,
  ListPlus,
  ListStart,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  X,
} from "lucide-react";
import type { PointerEvent } from "react";
import { useFamilyModeActive } from "../hooks/use-family-mode";
import { ContentRatingBadge } from "./ContentRatingBadge";
import { PreferenceButtons } from "./PreferenceButtons";
import { TrackArtwork } from "./TrackArtwork";
import { formatDuration } from "./format";

export interface ManualPlaylistTrackRowProps {
  readonly track: Track;
  readonly index: number;
  readonly totalTracks: number;
  readonly playlistName: string;
  readonly isOnline: boolean;
  readonly isCurrent: boolean;
  readonly isCurrentlyPlaying: boolean;
  readonly isDragging: boolean;
  readonly isDropBefore: boolean;
  readonly isDropAfter: boolean;
  readonly onActivate: () => void;
  readonly onDragStart: (event: PointerEvent<HTMLButtonElement>, index: number) => void;
  readonly onDragMove: (event: PointerEvent<HTMLButtonElement>) => void;
  readonly onFinishDrag: (event: PointerEvent<HTMLButtonElement>, commit: boolean) => void;
  readonly onReorder: (fromIndex: number, toIndex: number) => void;
  readonly onPreferenceChange: (track: Track, next: Preference) => void;
  readonly onPlayTrackNext: (track: Track) => void;
  readonly onEnqueueTrack: (track: Track) => void;
  readonly onAddToPlaylist: (track: Track) => void;
  readonly onEditMetadata?: ((track: Track) => void) | undefined;
  readonly onRemoveTrack: (trackId: string) => void;
  readonly onOpenActionSheet: (trackId: string) => void;
  readonly onNavigateToArtist?: ((artistName: string) => void) | undefined;
  readonly onNavigateToAlbum?: ((albumName: string, artist?: string | null) => void) | undefined;
}

export function ManualPlaylistTrackRow({
  track,
  index,
  totalTracks,
  playlistName,
  isOnline,
  isCurrent,
  isCurrentlyPlaying,
  isDragging,
  isDropBefore,
  isDropAfter,
  onActivate,
  onDragStart,
  onDragMove,
  onFinishDrag,
  onReorder,
  onPreferenceChange,
  onPlayTrackNext,
  onEnqueueTrack,
  onAddToPlaylist,
  onEditMetadata,
  onRemoveTrack,
  onOpenActionSheet,
  onNavigateToArtist,
  onNavigateToAlbum,
}: ManualPlaylistTrackRowProps): React.JSX.Element {
  const familyMode = useFamilyModeActive();
  const isFamilySkipped = isTrackHiddenInFamilyMode(track, familyMode);
  const isDisliked = track.preference === "disliked";
  const rowClasses = [
    "browse-track-row",
    "playlist-track-row",
    isCurrent ? "browse-track-row--active" : "",
    isDisliked ? "browse-track-row--disliked" : "",
    isFamilySkipped ? "playlist-track-row--family-skipped" : "",
    isDragging ? "queue-row--dragging" : "",
    isDropBefore ? "queue-row--drop-before" : "",
    isDropAfter ? "queue-row--drop-after" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <li
      data-playlist-index={index}
      data-track-id={track.id}
      className={rowClasses}
      onClick={(event) => {
        if (event.detail > 1) {
          return;
        }
        onActivate();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        onOpenActionSheet(track.id);
      }}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          onActivate();
        }
      }}
    >
      <button
        type="button"
        className="icon-btn queue-drag-handle"
        title="Drag to reorder"
        disabled={!isOnline}
        aria-label={`Reorder ${track.metadata.title} (use Up or Down arrow keys)`}
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => onDragStart(event, index)}
        onPointerMove={onDragMove}
        onPointerUp={(event) => onFinishDrag(event, true)}
        onPointerCancel={(event) => onFinishDrag(event, false)}
        onKeyDown={(event) => {
          if (!isOnline) {
            return;
          }
          if (event.key === "ArrowUp" && index > 0) {
            event.preventDefault();
            event.stopPropagation();
            onReorder(index, index - 1);
          } else if (event.key === "ArrowDown" && index < totalTracks - 1) {
            event.preventDefault();
            event.stopPropagation();
            onReorder(index, index + 1);
          }
        }}
      >
        <GripVertical size={15} />
      </button>

      <button
        type="button"
        className={`browse-track-num-btn ${isCurrent ? "browse-track-num-btn--active" : ""}`}
        aria-label={
          isCurrentlyPlaying ? `Pause ${track.metadata.title}` : `Play ${track.metadata.title}`
        }
        onClick={(event) => {
          event.stopPropagation();
          onActivate();
        }}
      >
        {isCurrentlyPlaying ? (
          <Pause size={14} fill="currentColor" />
        ) : isCurrent ? (
          <Play size={14} fill="currentColor" />
        ) : (
          <span className="browse-track-num">{index + 1}</span>
        )}
      </button>

      <TrackArtwork
        artworkHash={track.artworkHash}
        title={track.metadata.title}
        variant="row"
        isPlaying={isCurrentlyPlaying}
      />

      <div className="browse-track-main">
        <span className="browse-track-title track-title-with-badge">
          <span className="track-title-text">{track.metadata.title}</span>
          <ContentRatingBadge track={track} compact />
          {isFamilySkipped ? (
            <span className="family-skipped-pill" title="Skipped while Family Mode is active">
              Skipped
            </span>
          ) : null}
        </span>
        <span className="browse-track-sub">
          {track.metadata.artist && onNavigateToArtist && isOnline ? (
            <button
              type="button"
              className="inline-entity-link"
              onClick={(event) => {
                event.stopPropagation();
                if (track.metadata.artist) {
                  onNavigateToArtist(track.metadata.artist);
                }
              }}
            >
              {track.metadata.artist}
            </button>
          ) : (
            <span>{track.metadata.artist ?? "Unknown Artist"}</span>
          )}
          {track.metadata.album ? (
            <>
              <span aria-hidden="true"> · </span>
              {onNavigateToAlbum && isOnline ? (
                <button
                  type="button"
                  className="inline-entity-link"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (track.metadata.album) {
                      onNavigateToAlbum(
                        track.metadata.album,
                        track.metadata.albumArtist ?? track.metadata.artist,
                      );
                    }
                  }}
                >
                  {track.metadata.album}
                </button>
              ) : (
                <span>{track.metadata.album}</span>
              )}
            </>
          ) : null}
        </span>
      </div>

      <div className="browse-track-pref">
        <PreferenceButtons
          preference={track.preference}
          size="sm"
          trackTitle={track.metadata.title}
          onChange={(next) => onPreferenceChange(track, next)}
        />
      </div>

      <span className="browse-track-duration">{formatDuration(track.durationSeconds)}</span>

      <div className="browse-track-actions playlist-track-actions">
        <button
          type="button"
          className="icon-btn playlist-move-btn"
          title="Move Up"
          aria-label={`Move ${track.metadata.title} up`}
          disabled={!isOnline || index === 0}
          onClick={(event) => {
            event.stopPropagation();
            onReorder(index, index - 1);
          }}
        >
          <ArrowUp size={14} />
        </button>
        <button
          type="button"
          className="icon-btn playlist-move-btn"
          title="Move Down"
          aria-label={`Move ${track.metadata.title} down`}
          disabled={!isOnline || index === totalTracks - 1}
          onClick={(event) => {
            event.stopPropagation();
            onReorder(index, index + 1);
          }}
        >
          <ArrowDown size={14} />
        </button>
        <button
          type="button"
          className="icon-btn"
          title="Play Next"
          aria-label={`Play ${track.metadata.title} next`}
          onClick={(event) => {
            event.stopPropagation();
            onPlayTrackNext(track);
          }}
        >
          <ListStart size={15} />
        </button>
        <button
          type="button"
          className="icon-btn"
          title="Add to Queue"
          aria-label={`Add ${track.metadata.title} to queue`}
          onClick={(event) => {
            event.stopPropagation();
            onEnqueueTrack(track);
          }}
        >
          <ListPlus size={15} />
        </button>
        <button
          type="button"
          className="icon-btn"
          title="Add to Playlist"
          aria-label={`Add ${track.metadata.title} to another playlist`}
          onClick={(event) => {
            event.stopPropagation();
            onAddToPlaylist(track);
          }}
        >
          <FolderPlus size={14} />
        </button>
        {onEditMetadata ? (
          <button
            type="button"
            className="icon-btn"
            title="Edit Track Metadata & Tags"
            aria-label={`Edit metadata for ${track.metadata.title}`}
            onClick={(event) => {
              event.stopPropagation();
              onEditMetadata(track);
            }}
          >
            <Pencil size={14} />
          </button>
        ) : null}
        <button
          type="button"
          className="icon-btn rule-remove-btn"
          title="Remove from Playlist"
          aria-label={`Remove ${track.metadata.title} from ${playlistName}`}
          disabled={!isOnline}
          onClick={(event) => {
            event.stopPropagation();
            onRemoveTrack(track.id);
          }}
        >
          <X size={14} />
        </button>
      </div>

      <button
        type="button"
        className="icon-btn track-overflow-btn"
        aria-label={`More actions for ${track.metadata.title}`}
        onClick={(event) => {
          event.stopPropagation();
          onOpenActionSheet(track.id);
        }}
      >
        <MoreHorizontal size={20} />
      </button>
    </li>
  );
}
