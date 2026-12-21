import type { Track } from "@hum/domain";
import { GripVertical, ListStart, Pause, Play, X } from "lucide-react";
import type { PointerEvent, Ref } from "react";
import { ContentRatingBadge } from "./ContentRatingBadge";
import { TrackArtwork } from "./TrackArtwork";
import { formatDuration } from "./format";

export type QueueRowSection = "history" | "current" | "manual" | "context";

export interface QueueTrackRowProps {
  readonly track: Track;
  readonly queueIndex: number;
  readonly displayPosition: number;
  readonly totalLength: number;
  readonly section: QueueRowSection;
  readonly isPlaying: boolean;
  readonly canMoveToNext: boolean;
  readonly isDragging: boolean;
  readonly isDropBefore: boolean;
  readonly isDropAfter: boolean;
  readonly rowRef?: Ref<HTMLLIElement> | undefined;
  readonly onActivate: () => void;
  readonly onDragStart: (event: PointerEvent<HTMLButtonElement>, index: number) => void;
  readonly onDragMove: (event: PointerEvent<HTMLButtonElement>) => void;
  readonly onFinishDrag: (event: PointerEvent<HTMLButtonElement>, commit: boolean) => void;
  readonly onKeyboardReorder: (fromIndex: number, toIndex: number) => void;
  readonly onPlayNext: (track: Track) => void;
  readonly onRemove: (index: number) => void;
  readonly isOnline?: boolean | undefined;
  readonly onNavigateToArtist?: ((artistName: string) => void) | undefined;
  readonly onNavigateToAlbum?: ((albumName: string, artist?: string | null) => void) | undefined;
}

export function QueueTrackRow({
  track,
  queueIndex,
  displayPosition,
  totalLength,
  section,
  isPlaying,
  canMoveToNext,
  isDragging,
  isDropBefore,
  isDropAfter,
  rowRef,
  onActivate,
  onDragStart,
  onDragMove,
  onFinishDrag,
  onKeyboardReorder,
  onPlayNext,
  onRemove,
  isOnline = true,
  onNavigateToArtist,
  onNavigateToAlbum,
}: QueueTrackRowProps): React.JSX.Element {
  const isCurrent = section === "current";
  const isHistory = section === "history";
  const isManual = section === "manual";
  const isDraggable = !isHistory && !isCurrent;

  const rowClasses = [
    "queue-row",
    isCurrent ? "queue-row--active" : "",
    isHistory ? "queue-row--history" : "",
    isManual ? "queue-row--manual" : "",
    isDragging ? "queue-row--dragging" : "",
    isDropBefore ? "queue-row--drop-before" : "",
    isDropAfter ? "queue-row--drop-after" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <li
      ref={rowRef}
      data-queue-index={queueIndex}
      data-queue-section={section}
      data-queue-active={isCurrent ? "true" : undefined}
      data-track-id={track.id}
      className={rowClasses}
      onClick={(event) => {
        if (event.detail > 1) {
          return;
        }
        onActivate();
      }}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          onActivate();
        }
      }}
    >
      {isDraggable ? (
        <button
          type="button"
          className="icon-btn queue-drag-handle"
          title="Drag to reorder"
          aria-label={`Reorder ${track.metadata.title} (use Up or Down arrow keys)`}
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => onDragStart(event, queueIndex)}
          onPointerMove={onDragMove}
          onPointerUp={(event) => onFinishDrag(event, true)}
          onPointerCancel={(event) => onFinishDrag(event, false)}
          onKeyDown={(event) => {
            if (event.key === "ArrowUp" && queueIndex > 0) {
              event.preventDefault();
              event.stopPropagation();
              onKeyboardReorder(queueIndex, queueIndex - 1);
            } else if (event.key === "ArrowDown" && queueIndex < totalLength - 1) {
              event.preventDefault();
              event.stopPropagation();
              onKeyboardReorder(queueIndex, queueIndex + 1);
            }
          }}
        >
          <GripVertical size={15} />
        </button>
      ) : (
        <span className="queue-drag-placeholder" aria-hidden="true">
          {isCurrent ? (
            <TrackArtwork
              artworkHash={track.artworkHash}
              title={track.metadata.title}
              variant="row"
              isPlaying={isPlaying}
            />
          ) : null}
        </span>
      )}

      <span className="queue-index">
        {isCurrent && isPlaying ? (
          <Pause size={13} fill="currentColor" />
        ) : isCurrent ? (
          <Play size={13} fill="currentColor" />
        ) : (
          displayPosition
        )}
      </span>

      <div className="queue-meta">
        <div className="track-title track-title-with-badge">
          <span className="track-title-text">{track.metadata.title}</span>
          <ContentRatingBadge track={track} compact />
        </div>
        <div className="track-subline">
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
        </div>
      </div>

      <span className="col-duration">{formatDuration(track.durationSeconds)}</span>

      <div className="queue-row-actions">
        {canMoveToNext ? (
          <button
            type="button"
            className="icon-btn"
            title="Play Next"
            aria-label={`Move ${track.metadata.title} to play next`}
            onClick={(event) => {
              event.stopPropagation();
              onPlayNext(track);
            }}
          >
            <ListStart size={14} />
          </button>
        ) : (
          <span className="queue-action-spacer" aria-hidden="true" />
        )}
        <button
          type="button"
          className="icon-btn"
          aria-label={`Remove ${track.metadata.title} from queue`}
          onClick={(event) => {
            event.stopPropagation();
            onRemove(queueIndex);
          }}
        >
          <X size={14} />
        </button>
      </div>
    </li>
  );
}
