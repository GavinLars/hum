import type { Preference, Track } from "@hum/domain";
import {
  ChevronDown,
  ListMusic,
  Loader2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
} from "lucide-react";
import type { CSSProperties } from "react";
import type { AudioPlayerController } from "../player/use-audio-player";
import { PreferenceButtons } from "./PreferenceButtons";
import { formatDuration } from "./format";

type SliderStyle = CSSProperties & { "--progress": string };

export interface MobileNowPlayingProps {
  readonly player: AudioPlayerController;
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  readonly onPreferenceChange: (track: Track, next: Preference) => void;
  readonly onEditMetadata: (track: Track) => void;
  readonly onOpenQueue: () => void;
}

export function MobileNowPlaying({
  player,
  expanded,
  onExpandedChange,
  onPreferenceChange,
  onEditMetadata,
  onOpenQueue,
}: MobileNowPlayingProps): React.JSX.Element | null {
  const { currentTrack, isPlaying, isBuffering, currentTime, duration, queue } = player;

  if (!currentTrack) {
    return null;
  }

  const effectiveDuration = duration > 0 ? duration : currentTrack.durationSeconds;
  const progressPct =
    effectiveDuration > 0 ? Math.min(100, (currentTime / effectiveDuration) * 100) : 0;
  const seekStyle: SliderStyle = { "--progress": `${progressPct}%` };

  return (
    <>
      <section className="mobile-mini-player" aria-label="Mini player">
        <div className="mini-progress-track">
          <div className="mini-progress-fill" style={{ width: `${progressPct}%` }} />
        </div>
        <div className="mini-player-inner">
          <button
            type="button"
            className="mini-player-expand"
            onClick={() => onExpandedChange(true)}
            aria-label={`Open Now Playing for ${currentTrack.metadata.title}`}
          >
            <div
              className={`track-glyph ${isPlaying ? "track-glyph--playing" : ""}`}
              aria-hidden="true"
            >
              <span />
              <span />
              <span />
            </div>
            <div className="mini-player-meta">
              <div className="mini-player-title">{currentTrack.metadata.title}</div>
              <div className="mini-player-artist">
                {currentTrack.metadata.artist ?? "Unknown Artist"}
              </div>
            </div>
          </button>
          <div className="mini-player-actions">
            <PreferenceButtons
              preference={currentTrack.preference}
              trackTitle={currentTrack.metadata.title}
              onChange={(next) => onPreferenceChange(currentTrack, next)}
            />
            <button
              type="button"
              className="mini-play-btn"
              onClick={player.togglePlayPause}
              aria-label={isPlaying ? "Pause" : "Play"}
            >
              {isBuffering ? (
                <Loader2 size={18} className="spin" />
              ) : isPlaying ? (
                <Pause size={18} fill="currentColor" />
              ) : (
                <Play size={18} fill="currentColor" />
              )}
            </button>
          </div>
        </div>
      </section>

      {expanded ? (
        <dialog open className="now-playing-sheet" aria-label="Now Playing">
          <div className="sheet-header">
            <button
              type="button"
              className="icon-btn"
              onClick={() => onExpandedChange(false)}
              aria-label="Collapse Now Playing"
            >
              <ChevronDown size={22} />
            </button>
            <div className="sheet-header-label">Now Playing</div>
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                onExpandedChange(false);
                onEditMetadata(currentTrack);
              }}
              aria-label="Edit Track Metadata"
            >
              <SlidersHorizontal size={18} />
            </button>
          </div>

          <div className="sheet-artwork" aria-hidden="true">
            <div className={`sheet-orb ${isPlaying ? "sheet-orb--playing" : ""}`}>
              <div className="sheet-orb-bars">
                <span />
                <span />
                <span />
                <span />
                <span />
              </div>
            </div>
          </div>

          <div className="sheet-meta-row">
            <div className="sheet-meta-text">
              <h2 className="sheet-title">{currentTrack.metadata.title}</h2>
              <p className="sheet-artist">
                {currentTrack.metadata.artist ?? "Unknown Artist"}
                {currentTrack.metadata.album ? ` · ${currentTrack.metadata.album}` : ""}
              </p>
            </div>
            <PreferenceButtons
              preference={currentTrack.preference}
              size="md"
              trackTitle={currentTrack.metadata.title}
              onChange={(next) => onPreferenceChange(currentTrack, next)}
            />
          </div>

          {currentTrack.tags.length > 0 ? (
            <div className="sheet-tags">
              {currentTrack.tags.map((tagName) => (
                <span key={tagName} className="tag-chip">
                  #{tagName}
                </span>
              ))}
            </div>
          ) : null}

          <div className="sheet-seek">
            <input
              type="range"
              className="seek-slider seek-slider--lg"
              min={0}
              max={effectiveDuration || 1}
              step={0.25}
              value={Math.min(currentTime, effectiveDuration || 1)}
              aria-label="Seek playback position"
              style={seekStyle}
              onChange={(event) => player.seekTo(Number(event.target.value))}
            />
            <div className="sheet-time-row">
              <span className="time-label">{formatDuration(currentTime)}</span>
              <span className="time-label">{formatDuration(effectiveDuration)}</span>
            </div>
          </div>

          <div className="sheet-controls">
            <button
              type="button"
              className={`icon-btn ${queue.shuffled ? "icon-btn--accent" : ""}`}
              onClick={player.toggleShuffle}
              aria-label="Toggle shuffle"
            >
              <Shuffle size={20} />
            </button>

            <button
              type="button"
              className="icon-btn"
              onClick={player.playPrevious}
              aria-label="Previous track"
            >
              <SkipBack size={26} fill="currentColor" />
            </button>

            <button
              type="button"
              className="play-primary-btn play-primary-btn--lg"
              onClick={player.togglePlayPause}
              aria-label={isPlaying ? "Pause" : "Play"}
            >
              {isBuffering ? (
                <Loader2 size={26} className="spin" />
              ) : isPlaying ? (
                <Pause size={26} fill="currentColor" />
              ) : (
                <Play size={26} fill="currentColor" />
              )}
            </button>

            <button
              type="button"
              className="icon-btn"
              onClick={player.playNext}
              aria-label="Next track"
            >
              <SkipForward size={26} fill="currentColor" />
            </button>

            <button
              type="button"
              className={`icon-btn ${queue.repeatMode !== "off" ? "icon-btn--accent" : ""}`}
              onClick={player.toggleRepeat}
              aria-label={`Repeat mode: ${queue.repeatMode}`}
            >
              {queue.repeatMode === "one" ? <Repeat1 size={20} /> : <Repeat size={20} />}
            </button>
          </div>

          <div className="sheet-footer">
            <span className="sheet-codec-pill">{currentTrack.codec.toUpperCase()}</span>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                onExpandedChange(false);
                onOpenQueue();
              }}
            >
              <ListMusic size={15} />
              <span>Queue ({queue.trackIds.length})</span>
            </button>
          </div>
        </dialog>
      ) : null}
    </>
  );
}
