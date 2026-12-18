import { GripVertical, ListStart, Pause, Play, Trash2, X } from "lucide-react";
import { type PointerEvent, useRef, useState } from "react";
import type { AudioPlayerController } from "../player/use-audio-player";
import { formatDuration } from "./format";

export interface QueuePanelProps {
  readonly player: AudioPlayerController;
}

interface DragReorderState {
  readonly fromIndex: number;
  readonly overIndex: number;
  readonly pointerId: number;
}

function findDropIndex(listElement: HTMLUListElement | null, clientY: number): number | null {
  if (!listElement) {
    return null;
  }
  const rows = listElement.querySelectorAll<HTMLLIElement>("li[data-queue-index]");
  let bestIndex: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const row of rows) {
    const rawIdx = row.dataset.queueIndex;
    if (rawIdx === undefined) {
      continue;
    }
    const idx = Number.parseInt(rawIdx, 10);
    if (!Number.isInteger(idx)) {
      continue;
    }
    const rect = row.getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    const distance = Math.abs(clientY - midY);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = idx;
    }
  }
  return bestIndex;
}

export function QueuePanel({ player }: QueuePanelProps): React.JSX.Element {
  const { queuedTracks, queue, isPlaying } = player;
  const listRef = useRef<HTMLUListElement | null>(null);
  const [dragState, setDragState] = useState<DragReorderState | null>(null);

  if (queuedTracks.length === 0) {
    return (
      <div className="track-list-empty">
        <p className="empty-title">Playback Queue is empty</p>
        <p className="empty-subtitle">Play a track from your library to build a queue.</p>
      </div>
    );
  }

  const handleDragStart = (event: PointerEvent<HTMLButtonElement>, index: number): void => {
    if (event.button !== 0 && event.pointerType === "mouse") {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic events in tests without active pointers.
    }
    setDragState({ fromIndex: index, overIndex: index, pointerId: event.pointerId });
  };

  const handleDragMove = (event: PointerEvent<HTMLButtonElement>): void => {
    if (!dragState || event.pointerId !== dragState.pointerId) {
      return;
    }
    event.stopPropagation();
    const targetIndex = findDropIndex(listRef.current, event.clientY);
    if (targetIndex !== null && targetIndex !== dragState.overIndex) {
      setDragState((prev) => (prev ? { ...prev, overIndex: targetIndex } : null));
    }
  };

  const finishDrag = (event: PointerEvent<HTMLButtonElement>, commit: boolean): void => {
    if (!dragState || event.pointerId !== dragState.pointerId) {
      return;
    }
    event.stopPropagation();
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore release errors if pointer capture was already dropped.
    }
    const { fromIndex, overIndex } = dragState;
    setDragState(null);
    if (commit && fromIndex !== overIndex) {
      player.reorderQueue(fromIndex, overIndex);
    }
  };

  return (
    <div className="queue-panel">
      <div className="queue-panel-bar">
        <span className="queue-summary">
          {queuedTracks.length} {queuedTracks.length === 1 ? "track" : "tracks"} ·{" "}
          {queue.shuffled ? "Shuffled" : "In order"} · Repeat: {queue.repeatMode}
        </span>
        <button type="button" className="btn-ghost" onClick={player.clearQueue}>
          <Trash2 size={14} />
          <span>Clear Queue</span>
        </button>
      </div>

      <ul ref={listRef} className="queue-list" aria-label="Playback Queue">
        {queuedTracks.map((track, index) => {
          const isCurrent = index === queue.currentIndex;
          const canMoveToNext =
            queue.currentIndex >= 0 &&
            index !== queue.currentIndex &&
            index !== queue.currentIndex + 1;
          const isDragging = dragState !== null && dragState.fromIndex === index;
          const isDropBefore =
            dragState !== null && dragState.overIndex === index && dragState.fromIndex > index;
          const isDropAfter =
            dragState !== null && dragState.overIndex === index && dragState.fromIndex < index;

          const activateRow = (): void => {
            if (isCurrent) {
              player.togglePlayPause();
            } else {
              player.jumpToIndex(index);
            }
          };

          const rowClasses = [
            "queue-row",
            isCurrent ? "queue-row--active" : "",
            isDragging ? "queue-row--dragging" : "",
            isDropBefore ? "queue-row--drop-before" : "",
            isDropAfter ? "queue-row--drop-after" : "",
          ]
            .filter(Boolean)
            .join(" ");

          return (
            <li
              key={track.id}
              data-queue-index={index}
              data-track-id={track.id}
              className={rowClasses}
              onClick={activateRow}
              onKeyDown={(event) => {
                if (
                  event.target === event.currentTarget &&
                  (event.key === "Enter" || event.key === " ")
                ) {
                  event.preventDefault();
                  activateRow();
                }
              }}
            >
              <button
                type="button"
                className="icon-btn queue-drag-handle"
                title="Drag to reorder"
                aria-label={`Reorder ${track.metadata.title} (use Up or Down arrow keys)`}
                onClick={(event) => event.stopPropagation()}
                onPointerDown={(event) => handleDragStart(event, index)}
                onPointerMove={handleDragMove}
                onPointerUp={(event) => finishDrag(event, true)}
                onPointerCancel={(event) => finishDrag(event, false)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowUp" && index > 0) {
                    event.preventDefault();
                    event.stopPropagation();
                    player.reorderQueue(index, index - 1);
                  } else if (event.key === "ArrowDown" && index < queuedTracks.length - 1) {
                    event.preventDefault();
                    event.stopPropagation();
                    player.reorderQueue(index, index + 1);
                  }
                }}
              >
                <GripVertical size={15} />
              </button>

              <span className="queue-index">
                {isCurrent && isPlaying ? (
                  <Pause size={13} fill="currentColor" />
                ) : isCurrent ? (
                  <Play size={13} fill="currentColor" />
                ) : (
                  index + 1
                )}
              </span>

              <div className="queue-meta">
                <div className="track-title">{track.metadata.title}</div>
                <div className="track-subline">
                  {track.metadata.artist ?? "Unknown Artist"}
                  {track.metadata.album ? ` · ${track.metadata.album}` : ""}
                </div>
              </div>

              <span className="col-duration">{formatDuration(track.durationSeconds)}</span>

              <div className="queue-row-actions">
                {canMoveToNext ? (
                  <button
                    type="button"
                    className="icon-btn"
                    title="Move to Next"
                    aria-label={`Move ${track.metadata.title} to play next`}
                    onClick={(event) => {
                      event.stopPropagation();
                      const targetIndex =
                        index < queue.currentIndex ? queue.currentIndex : queue.currentIndex + 1;
                      player.reorderQueue(index, targetIndex);
                    }}
                  >
                    <ListStart size={14} />
                  </button>
                ) : null}
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Remove ${track.metadata.title} from queue`}
                  onClick={(event) => {
                    event.stopPropagation();
                    player.removeQueueIndex(index);
                  }}
                >
                  <X size={14} />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
