import type { Preference, Track, VibeId } from "@hum/domain";
import {
  AudioLines,
  FolderPlus,
  ListMusic,
  Loader2,
  Maximize2,
  MessageSquareQuote,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { CSSProperties } from "react";
import type { AudioPlayerController } from "../player/use-audio-player";
import { PreferenceButtons } from "./PreferenceButtons";
import { TrackArtwork } from "./TrackArtwork";
import { VibePicker } from "./VibePicker";
import { formatDuration } from "./format";

type SliderStyle = CSSProperties & { "--progress": string };

export interface PlayerBarProps {
  readonly player: AudioPlayerController;
  readonly lyricsOpen: boolean;
  readonly onToggleLyrics: () => void;
  readonly eqOpen: boolean;
  readonly eqEnabled: boolean;
  readonly eqProfileName: string;
  readonly onToggleEq: () => void;
  readonly onPreferenceChange: (track: Track, next: Preference) => void;
  readonly onToggleVibe?: ((track: Track, vibeId: VibeId) => Promise<void>) | undefined;
  readonly isOnline?: boolean | undefined;
  readonly onEditMetadata: (track: Track) => void;
  readonly onAddToPlaylist?: ((track: Track) => void) | undefined;
  readonly onOpenQueue: () => void;
  readonly expandedPlayerOpen: boolean;
  readonly onToggleExpandedPlayer: () => void;
}

export function PlayerBar({
  player,
  lyricsOpen,
  onToggleLyrics,
  eqOpen,
  eqEnabled,
  eqProfileName,
  onToggleEq,
  onPreferenceChange,
  onToggleVibe,
  isOnline = true,
  onEditMetadata,
  onAddToPlaylist,
  onOpenQueue,
  expandedPlayerOpen,
  onToggleExpandedPlayer,
}: PlayerBarProps): React.JSX.Element {
  const { currentTrack, isPlaying, isBuffering, currentTime, duration, volume, muted, queue } =
    player;
  const effectiveDuration = duration > 0 ? duration : (currentTrack?.durationSeconds ?? 0);
  const progressPct =
    effectiveDuration > 0 ? Math.min(100, (currentTime / effectiveDuration) * 100) : 0;
  const seekStyle: SliderStyle = { "--progress": `${progressPct}%` };
  const volumeStyle: SliderStyle = { "--progress": `${(muted ? 0 : volume) * 100}%` };

  return (
    <footer className="player-bar" aria-label="Audio player">
      <div className="player-bar-track">
        {currentTrack ? (
          <>
            <button
              type="button"
              className="player-bar-art-btn"
              onClick={onToggleExpandedPlayer}
              aria-label={
                expandedPlayerOpen
                  ? "Collapse Now Playing"
                  : `Expand Now Playing for ${currentTrack.metadata.title}`
              }
              aria-pressed={expandedPlayerOpen}
              title={expandedPlayerOpen ? "Collapse Now Playing" : "Expand Now Playing"}
            >
              <TrackArtwork
                artworkHash={currentTrack.artworkHash}
                title={currentTrack.metadata.title}
                variant="bar"
                isPlaying={isPlaying}
              />
              <span className="player-bar-art-expand-hint" aria-hidden="true">
                <Maximize2 size={13} />
              </span>
            </button>
            <div className="player-bar-meta">
              <div className="player-bar-title" title={currentTrack.metadata.title}>
                {currentTrack.metadata.title}
              </div>
              <div className="player-bar-artist">
                {currentTrack.metadata.artist ?? "Unknown Artist"}
                {currentTrack.metadata.album ? ` · ${currentTrack.metadata.album}` : ""}
              </div>
            </div>
            <PreferenceButtons
              preference={currentTrack.preference}
              trackTitle={currentTrack.metadata.title}
              onChange={(next) => onPreferenceChange(currentTrack, next)}
            />
            {onToggleVibe ? (
              <VibePicker
                track={currentTrack}
                variant="popover"
                disabled={!isOnline}
                onToggleVibe={onToggleVibe}
              />
            ) : null}
            {onAddToPlaylist ? (
              <button
                type="button"
                className="icon-btn"
                title="Add to Playlist"
                aria-label="Add current track to playlist"
                onClick={() => onAddToPlaylist(currentTrack)}
              >
                <FolderPlus size={15} />
              </button>
            ) : null}
            <button
              type="button"
              className="icon-btn"
              title="Edit Track Metadata"
              aria-label="Edit current track metadata"
              onClick={() => onEditMetadata(currentTrack)}
            >
              <SlidersHorizontal size={15} />
            </button>
          </>
        ) : (
          <div className="player-bar-idle">Select any track to begin listening</div>
        )}
      </div>

      <div className="player-bar-center">
        <div className="transport-controls">
          <button
            type="button"
            className={`icon-btn ${queue.shuffled ? "icon-btn--accent" : ""}`}
            onClick={player.toggleShuffle}
            aria-label="Toggle shuffle"
            aria-pressed={queue.shuffled}
            title={queue.shuffled ? "Shuffle on" : "Shuffle off"}
          >
            <Shuffle size={15} />
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={player.playPrevious}
            disabled={!currentTrack}
            aria-label="Previous track"
          >
            <SkipBack size={17} fill="currentColor" />
          </button>

          <button
            type="button"
            className="play-primary-btn"
            onClick={player.togglePlayPause}
            disabled={!currentTrack}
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

          <button
            type="button"
            className="icon-btn"
            onClick={player.playNext}
            disabled={!currentTrack}
            aria-label="Next track"
          >
            <SkipForward size={17} fill="currentColor" />
          </button>

          <button
            type="button"
            className={`icon-btn ${queue.repeatMode !== "off" ? "icon-btn--accent" : ""}`}
            onClick={player.toggleRepeat}
            aria-label={`Repeat mode: ${queue.repeatMode}`}
            title={`Repeat: ${queue.repeatMode}`}
          >
            {queue.repeatMode === "one" ? <Repeat1 size={15} /> : <Repeat size={15} />}
          </button>
        </div>

        <div className="seek-row">
          <span className="time-label">{formatDuration(currentTime)}</span>
          <input
            type="range"
            className="seek-slider"
            min={0}
            max={effectiveDuration || 1}
            step={0.25}
            value={Math.min(currentTime, effectiveDuration || 1)}
            disabled={!currentTrack}
            aria-label="Seek playback position"
            style={seekStyle}
            onChange={(event) => player.seekTo(Number(event.target.value))}
          />
          <span className="time-label">{formatDuration(effectiveDuration)}</span>
        </div>

        {player.errorMessage ? <div className="player-error">{player.errorMessage}</div> : null}
        {!player.errorMessage && player.statusNotice ? (
          <output className="player-notice">{player.statusNotice}</output>
        ) : null}
      </div>

      <div className="player-bar-right">
        <button
          type="button"
          className={`eq-bar-btn ${eqOpen || eqEnabled ? "eq-bar-btn--active" : ""}`}
          onClick={onToggleEq}
          aria-label={`Open EQ & Output Mode (${eqEnabled ? eqProfileName : "Bypassed"})`}
          aria-pressed={eqOpen}
          title={eqEnabled ? `EQ Active: ${eqProfileName}` : "EQ & Output Mode (Bypassed)"}
        >
          <AudioLines size={15} />
          <span className="eq-bar-btn-label">{eqEnabled ? eqProfileName : "EQ"}</span>
        </button>

        <button
          type="button"
          className={`icon-btn ${lyricsOpen && currentTrack ? "icon-btn--accent" : ""}`}
          onClick={onToggleLyrics}
          disabled={!currentTrack}
          aria-label="Toggle Lyrics"
          aria-pressed={lyricsOpen && currentTrack !== null}
          title={lyricsOpen ? "Hide Lyrics" : "Show Lyrics"}
        >
          <MessageSquareQuote size={16} />
        </button>

        <button
          type="button"
          className="icon-btn"
          onClick={onOpenQueue}
          aria-label="Open Playback Queue"
          title="Playback Queue"
        >
          <ListMusic size={16} />
        </button>

        <button
          type="button"
          className="icon-btn"
          onClick={player.toggleMute}
          aria-label={muted || volume === 0 ? "Unmute" : "Mute"}
        >
          {muted || volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
        </button>

        <input
          type="range"
          className="volume-slider"
          min={0}
          max={1}
          step={0.01}
          value={muted ? 0 : volume}
          aria-label="Volume"
          style={volumeStyle}
          onChange={(event) => player.setVolume(Number(event.target.value))}
        />

        <button
          type="button"
          className={`icon-btn ${expandedPlayerOpen && currentTrack ? "icon-btn--accent" : ""}`}
          onClick={onToggleExpandedPlayer}
          disabled={!currentTrack}
          aria-label={expandedPlayerOpen ? "Collapse Now Playing" : "Expand Now Playing"}
          aria-pressed={expandedPlayerOpen && currentTrack !== null}
          title={expandedPlayerOpen ? "Collapse Now Playing" : "Expand Now Playing"}
        >
          <Maximize2 size={15} />
        </button>
      </div>
    </footer>
  );
}
