import { Pause, Play, Trash2, X } from "lucide-react";
import type { AudioPlayerController } from "../player/use-audio-player";
import { formatDuration } from "./format";

export interface QueuePanelProps {
  readonly player: AudioPlayerController;
}

export function QueuePanel({ player }: QueuePanelProps): React.JSX.Element {
  const { queuedTracks, queue, isPlaying } = player;

  if (queuedTracks.length === 0) {
    return (
      <div className="track-list-empty">
        <p className="empty-title">Playback Queue is empty</p>
        <p className="empty-subtitle">Play a track from your library to build a queue.</p>
      </div>
    );
  }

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

      <ul className="queue-list" aria-label="Playback Queue">
        {queuedTracks.map((track, index) => {
          const isCurrent = index === queue.currentIndex;
          const activateRow = (): void => {
            if (isCurrent) {
              player.togglePlayPause();
            } else {
              player.jumpToIndex(index);
            }
          };
          return (
            <li
              key={`${track.id}-${index}`}
              className={`queue-row ${isCurrent ? "queue-row--active" : ""}`}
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
            </li>
          );
        })}
      </ul>
    </div>
  );
}
