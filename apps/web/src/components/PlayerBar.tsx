import type { Preference, Track, VibeId } from "@hum/domain";
import {
  AudioLines,
  Disc3,
  FolderPlus,
  ListMusic,
  Loader2,
  Maximize2,
  MessageSquareQuote,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Sparkles,
  UserRound,
  Volume2,
  VolumeX,
} from "lucide-react";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useEscapeLayer } from "../hooks/use-overlay-dialog";
import type { AudioPlayerController } from "../player/use-audio-player";
import { ContentRatingBadge } from "./ContentRatingBadge";
import { PreferenceButtons } from "./PreferenceButtons";
import { SleepTimerPopover } from "./SleepTimerPopover";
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
  readonly onEditMetadata?: ((track: Track) => void) | undefined;
  readonly onAddToPlaylist?: ((track: Track) => void) | undefined;
  readonly onOpenQueue: () => void;
  readonly onPlayWhenEmpty?: (() => void) | undefined;
  readonly onNavigateToArtist?: ((artistName: string) => void) | undefined;
  readonly onNavigateToAlbum?: ((albumName: string, artist?: string | null) => void) | undefined;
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
  onPlayWhenEmpty,
  onNavigateToArtist,
  onNavigateToAlbum,
  expandedPlayerOpen,
  onToggleExpandedPlayer,
}: PlayerBarProps): React.JSX.Element {
  const { currentTrack, isPlaying, isBuffering, currentTime, duration, volume, muted, queue } =
    player;
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [vibesSubmenuOpen, setVibesSubmenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  useEscapeLayer(moreMenuOpen, () => {
    setMoreMenuOpen(false);
    setVibesSubmenuOpen(false);
  });

  useEffect(() => {
    if (!moreMenuOpen) {
      return;
    }
    const handlePointerDown = (event: MouseEvent): void => {
      const target = event.target;
      if (target instanceof Node && moreMenuRef.current && !moreMenuRef.current.contains(target)) {
        setMoreMenuOpen(false);
        setVibesSubmenuOpen(false);
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
    };
  }, [moreMenuOpen]);

  useEffect(() => {
    if (!currentTrack) {
      setMoreMenuOpen(false);
      setVibesSubmenuOpen(false);
    }
  }, [currentTrack]);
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
              <div
                className="player-bar-title track-title-with-badge"
                title={currentTrack.metadata.title}
              >
                <span className="track-title-text">{currentTrack.metadata.title}</span>
                <ContentRatingBadge track={currentTrack} compact />
              </div>
              <div className="player-bar-artist">
                {currentTrack.metadata.artist && onNavigateToArtist && isOnline ? (
                  <button
                    type="button"
                    className="inline-entity-link"
                    onClick={() => {
                      if (currentTrack.metadata.artist) {
                        onNavigateToArtist(currentTrack.metadata.artist);
                      }
                    }}
                  >
                    {currentTrack.metadata.artist}
                  </button>
                ) : (
                  <span>{currentTrack.metadata.artist ?? "Unknown Artist"}</span>
                )}
                {currentTrack.metadata.album ? (
                  <>
                    <span aria-hidden="true"> · </span>
                    {onNavigateToAlbum && isOnline ? (
                      <button
                        type="button"
                        className="inline-entity-link"
                        onClick={() => {
                          if (currentTrack.metadata.album) {
                            onNavigateToAlbum(
                              currentTrack.metadata.album,
                              currentTrack.metadata.albumArtist ?? currentTrack.metadata.artist,
                            );
                          }
                        }}
                      >
                        {currentTrack.metadata.album}
                      </button>
                    ) : (
                      <span>{currentTrack.metadata.album}</span>
                    )}
                  </>
                ) : null}
              </div>
            </div>
            <PreferenceButtons
              preference={currentTrack.preference}
              trackTitle={currentTrack.metadata.title}
              onChange={(next) => onPreferenceChange(currentTrack, next)}
            />
            <div ref={moreMenuRef} className="player-bar-more-anchor">
              <button
                type="button"
                className={`icon-btn ${moreMenuOpen ? "icon-btn--accent" : ""}`}
                title="More track actions"
                aria-label="More actions for current track"
                aria-haspopup="menu"
                aria-expanded={moreMenuOpen}
                onClick={() => {
                  setMoreMenuOpen((prev) => !prev);
                  setVibesSubmenuOpen(false);
                }}
              >
                <MoreHorizontal size={16} />
              </button>
              {moreMenuOpen ? (
                <div
                  className="player-bar-more-menu"
                  role="menu"
                  aria-label="Current track actions"
                >
                  {onNavigateToAlbum && currentTrack.metadata.album ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="player-bar-more-item"
                      disabled={!isOnline}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        if (currentTrack.metadata.album) {
                          onNavigateToAlbum(
                            currentTrack.metadata.album,
                            currentTrack.metadata.albumArtist ?? currentTrack.metadata.artist,
                          );
                        }
                      }}
                    >
                      <Disc3 size={15} />
                      <span>Go to Album</span>
                    </button>
                  ) : null}
                  {onNavigateToArtist &&
                  (currentTrack.metadata.albumArtist ?? currentTrack.metadata.artist) ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="player-bar-more-item"
                      disabled={!isOnline}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        const artistTarget =
                          currentTrack.metadata.albumArtist ?? currentTrack.metadata.artist;
                        if (artistTarget) {
                          onNavigateToArtist(artistTarget);
                        }
                      }}
                    >
                      <UserRound size={15} />
                      <span>Go to Artist</span>
                    </button>
                  ) : null}
                  {onAddToPlaylist ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="player-bar-more-item"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onAddToPlaylist(currentTrack);
                      }}
                    >
                      <FolderPlus size={15} />
                      <span>Add to Playlist</span>
                    </button>
                  ) : null}
                  {onToggleVibe ? (
                    <div className="player-bar-more-vibes">
                      <button
                        type="button"
                        role="menuitem"
                        className="player-bar-more-item"
                        aria-expanded={vibesSubmenuOpen}
                        disabled={!isOnline}
                        onClick={() => setVibesSubmenuOpen((prev) => !prev)}
                      >
                        <Sparkles size={15} />
                        <span>Assign Vibes</span>
                      </button>
                      {vibesSubmenuOpen ? (
                        <div className="player-bar-more-vibes-pills">
                          <VibePicker
                            track={currentTrack}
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
                      role="menuitem"
                      className="player-bar-more-item"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onEditMetadata(currentTrack);
                      }}
                    >
                      <Pencil size={15} />
                      <span>Edit Track Metadata</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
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
            onClick={() => {
              if (currentTrack) {
                player.togglePlayPause();
              } else {
                onPlayWhenEmpty?.();
              }
            }}
            disabled={!currentTrack && !onPlayWhenEmpty}
            aria-label={
              currentTrack ? (isPlaying ? "Pause" : "Play") : "Start shuffled library playback"
            }
            title={currentTrack ? (isPlaying ? "Pause" : "Play") : "Shuffle & play library"}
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
        <SleepTimerPopover sleepTimer={player.sleepTimer} disabled={!currentTrack} placement="up" />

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
