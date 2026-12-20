import type { Lyrics, Preference, Track, VibeId } from "@hum/domain";
import {
  AudioLines,
  FolderPlus,
  ListMusic,
  Loader2,
  MessageSquareQuote,
  Minimize2,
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
import { type CSSProperties, useEffect, useState } from "react";
import { useTrackLyrics } from "../hooks/use-track-lyrics";
import { getCanonicalArtworkCacheKey } from "../offline/sw-constants";
import {
  type ExpandedPlayerLayout,
  readExpandedPlayerLayout,
  writeExpandedPlayerLayout,
} from "../player/expanded-player-layout";
import type { AudioPlayerController } from "../player/use-audio-player";
import { PreferenceButtons } from "./PreferenceButtons";
import { QueuePanel } from "./QueuePanel";
import { SyncedLyricsView } from "./SyncedLyricsView";
import { TrackArtwork } from "./TrackArtwork";
import { VibePicker } from "./VibePicker";
import { formatDuration } from "./format";

type SliderStyle = CSSProperties & { "--progress": string };
type RightStageTab = "lyrics" | "queue";

export interface DesktopExpandedPlayerProps {
  readonly open: boolean;
  readonly player: AudioPlayerController;
  readonly eqOpen: boolean;
  readonly eqEnabled: boolean;
  readonly eqProfileName: string;
  readonly isOnline: boolean;
  readonly isAuthenticated: boolean;
  readonly getCachedLyrics?: ((trackId: string) => Promise<Lyrics | null>) | undefined;
  readonly onClose: () => void;
  readonly onToggleEq: () => void;
  readonly onPreferenceChange: (track: Track, next: Preference) => void;
  readonly onToggleVibe?: ((track: Track, vibeId: VibeId) => Promise<void>) | undefined;
  readonly onEditMetadata: (track: Track) => void;
  readonly onAddToPlaylist?: ((track: Track) => void) | undefined;
}

export function DesktopExpandedPlayer({
  open,
  player,
  eqOpen,
  eqEnabled,
  eqProfileName,
  isOnline,
  isAuthenticated,
  getCachedLyrics,
  onClose,
  onToggleEq,
  onPreferenceChange,
  onToggleVibe,
  onEditMetadata,
  onAddToPlaylist,
}: DesktopExpandedPlayerProps): React.JSX.Element | null {
  const { currentTrack, isPlaying, isBuffering, currentTime, duration, volume, muted, queue } =
    player;
  const [failedBackdropHash, setFailedBackdropHash] = useState<string | null>(null);
  const [narrowTab, setNarrowTab] = useState<RightStageTab>("lyrics");
  const [layout, setLayout] = useState<ExpandedPlayerLayout>(() => readExpandedPlayerLayout());
  const { showLyrics, showQueue } = layout;

  useEffect(() => {
    writeExpandedPlayerLayout(layout);
  }, [layout]);

  const lyricsState = useTrackLyrics({
    trackId: currentTrack?.id ?? null,
    enabled: open && showLyrics && currentTrack !== null,
    isOnline,
    isAuthenticated,
    getCachedLyrics,
  });

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") {
        return;
      }
      if (
        eqOpen ||
        document.querySelector(".modal-backdrop, .drawer-backdrop, .vibe-popover") !== null
      ) {
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [eqOpen, onClose, open]);

  if (!open || !currentTrack) {
    return null;
  }

  const effectiveDuration = duration > 0 ? duration : currentTrack.durationSeconds;
  const clampedCurrentTime = Math.min(currentTime, effectiveDuration || 1);
  const remainingSeconds = Math.max(0, effectiveDuration - currentTime);
  const progressPct =
    effectiveDuration > 0 ? Math.min(100, (currentTime / effectiveDuration) * 100) : 0;
  const seekStyle: SliderStyle = { "--progress": `${progressPct}%` };
  const volumeStyle: SliderStyle = { "--progress": `${(muted ? 0 : volume) * 100}%` };
  const artworkHash = currentTrack.artworkHash;
  const showAmbientArtwork = artworkHash !== null && failedBackdropHash !== artworkHash;
  const hasRightPanel = showLyrics || showQueue;
  const bothPanelsOpen = showLyrics && showQueue;
  const bodyLayout = bothPanelsOpen ? "both" : hasRightPanel ? "single" : "solo";

  return (
    <dialog open className="desktop-expanded-player" aria-label="Expanded Now Playing">
      <div className="desktop-expanded-backdrop" aria-hidden="true">
        {showAmbientArtwork ? (
          <img
            key={artworkHash}
            src={getCanonicalArtworkCacheKey(artworkHash)}
            alt=""
            decoding="async"
            className="desktop-expanded-ambient-img"
            onError={() => {
              setFailedBackdropHash(artworkHash);
            }}
          />
        ) : (
          <div className="desktop-expanded-ambient-fallback" />
        )}
        <div className="desktop-expanded-ambient-scrim" />
      </div>

      <div className="desktop-expanded-shell">
        <header className="desktop-expanded-topbar">
          <div className="desktop-expanded-brand">
            <span className="desktop-expanded-eyebrow">Now Playing</span>
            <span className="desktop-expanded-codec-pill">{currentTrack.codec.toUpperCase()}</span>
          </div>

          <div className="desktop-expanded-topbar-actions">
            <div className="desktop-expanded-panel-toggles">
              <button
                type="button"
                className={`desktop-expanded-toggle-btn ${showLyrics ? "desktop-expanded-toggle-btn--active" : ""}`}
                onClick={() => setLayout((prev) => ({ ...prev, showLyrics: !prev.showLyrics }))}
                aria-pressed={showLyrics}
                aria-label={showLyrics ? "Hide Lyrics" : "Show Lyrics"}
                title={showLyrics ? "Hide Lyrics" : "Show Lyrics"}
              >
                <MessageSquareQuote size={15} />
                <span>Lyrics</span>
              </button>
              <button
                type="button"
                className={`desktop-expanded-toggle-btn ${showQueue ? "desktop-expanded-toggle-btn--active" : ""}`}
                onClick={() => setLayout((prev) => ({ ...prev, showQueue: !prev.showQueue }))}
                aria-pressed={showQueue}
                aria-label={showQueue ? "Hide Queue" : "Show Queue"}
                title={showQueue ? "Hide Queue" : "Show Queue"}
              >
                <ListMusic size={15} />
                <span>Queue</span>
                {queue.trackIds.length > 0 ? (
                  <span className="desktop-expanded-toggle-count">{queue.trackIds.length}</span>
                ) : null}
              </button>
            </div>

            <button
              type="button"
              className="desktop-expanded-collapse-btn"
              onClick={onClose}
              aria-label="Collapse Now Playing"
              title="Collapse Now Playing (Esc)"
            >
              <Minimize2 size={16} />
              <span>Collapse</span>
            </button>
          </div>
        </header>

        <div
          className={`desktop-expanded-body desktop-expanded-body--${bodyLayout}`}
          data-layout={bodyLayout}
        >
          <section className="desktop-expanded-stage" aria-label="Current track controls">
            <div className="desktop-expanded-artwork-wrap">
              <TrackArtwork
                artworkHash={artworkHash}
                title={currentTrack.metadata.title}
                variant="sheet"
                isPlaying={isPlaying}
              />
            </div>

            <div className="desktop-expanded-meta-row">
              <div className="desktop-expanded-meta-text">
                <h2 className="desktop-expanded-title" title={currentTrack.metadata.title}>
                  {currentTrack.metadata.title}
                </h2>
                <p className="desktop-expanded-artist">
                  {currentTrack.metadata.artist ?? "Unknown Artist"}
                  {currentTrack.metadata.album ? ` · ${currentTrack.metadata.album}` : ""}
                </p>
              </div>
              <div className="desktop-expanded-meta-actions">
                <PreferenceButtons
                  preference={currentTrack.preference}
                  size="md"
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
                    className="icon-btn desktop-expanded-action-btn"
                    title="Add to Playlist"
                    aria-label="Add current track to playlist"
                    onClick={() => onAddToPlaylist(currentTrack)}
                  >
                    <FolderPlus size={16} />
                  </button>
                ) : null}
                <button
                  type="button"
                  className="icon-btn desktop-expanded-action-btn"
                  title="Edit Track Metadata"
                  aria-label="Edit current track metadata"
                  onClick={() => onEditMetadata(currentTrack)}
                >
                  <SlidersHorizontal size={16} />
                </button>
              </div>
            </div>

            <div className="desktop-expanded-seek">
              <input
                type="range"
                className="seek-slider seek-slider--lg desktop-expanded-seek-slider"
                min={0}
                max={effectiveDuration || 1}
                step={0.25}
                value={clampedCurrentTime}
                aria-label="Seek playback position"
                style={seekStyle}
                onChange={(event) => player.seekTo(Number(event.target.value))}
              />
              <div className="desktop-expanded-time-row">
                <span className="time-label desktop-expanded-time-label">
                  {formatDuration(currentTime)}
                </span>
                <span className="time-label desktop-expanded-time-label">
                  -{formatDuration(remainingSeconds)}
                </span>
              </div>
            </div>

            <div className="desktop-expanded-transport">
              <button
                type="button"
                className={`icon-btn desktop-expanded-control-btn ${queue.shuffled ? "icon-btn--accent" : ""}`}
                onClick={player.toggleShuffle}
                aria-label="Toggle shuffle"
                aria-pressed={queue.shuffled}
                title={queue.shuffled ? "Shuffle on" : "Shuffle off"}
              >
                <Shuffle size={18} />
              </button>

              <button
                type="button"
                className="icon-btn desktop-expanded-transport-btn"
                onClick={player.playPrevious}
                aria-label="Previous track"
              >
                <SkipBack size={24} fill="currentColor" />
              </button>

              <button
                type="button"
                className="play-primary-btn desktop-expanded-play-btn"
                onClick={player.togglePlayPause}
                aria-label={isPlaying ? "Pause" : "Play"}
              >
                {isBuffering ? (
                  <Loader2 size={24} className="spin" />
                ) : isPlaying ? (
                  <Pause size={24} fill="currentColor" />
                ) : (
                  <Play size={24} fill="currentColor" />
                )}
              </button>

              <button
                type="button"
                className="icon-btn desktop-expanded-transport-btn"
                onClick={player.playNext}
                aria-label="Next track"
              >
                <SkipForward size={24} fill="currentColor" />
              </button>

              <button
                type="button"
                className={`icon-btn desktop-expanded-control-btn ${queue.repeatMode !== "off" ? "icon-btn--accent" : ""}`}
                onClick={player.toggleRepeat}
                aria-label={`Repeat mode: ${queue.repeatMode}`}
                title={`Repeat: ${queue.repeatMode}`}
              >
                {queue.repeatMode === "one" ? <Repeat1 size={18} /> : <Repeat size={18} />}
              </button>
            </div>

            {player.errorMessage ? (
              <div className="player-error desktop-expanded-status" role="alert">
                {player.errorMessage}
              </div>
            ) : player.statusNotice ? (
              <output className="player-notice desktop-expanded-status">
                {player.statusNotice}
              </output>
            ) : null}

            <div className="desktop-expanded-utility-row">
              <div className="desktop-expanded-volume">
                <button
                  type="button"
                  className="icon-btn desktop-expanded-action-btn"
                  onClick={player.toggleMute}
                  aria-label={muted || volume === 0 ? "Unmute" : "Mute"}
                >
                  {muted || volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
                </button>
                <input
                  type="range"
                  className="volume-slider desktop-expanded-volume-slider"
                  min={0}
                  max={1}
                  step={0.01}
                  value={muted ? 0 : volume}
                  aria-label="Volume"
                  style={volumeStyle}
                  onChange={(event) => player.setVolume(Number(event.target.value))}
                />
              </div>

              <button
                type="button"
                className={`eq-bar-btn desktop-expanded-eq-btn ${eqOpen || eqEnabled ? "eq-bar-btn--active" : ""}`}
                onClick={onToggleEq}
                aria-label={`Open EQ & Output Mode (${eqEnabled ? eqProfileName : "Bypassed"})`}
                aria-pressed={eqOpen}
                title={eqEnabled ? `EQ Active: ${eqProfileName}` : "EQ & Output Mode (Bypassed)"}
              >
                <AudioLines size={15} />
                <span className="eq-bar-btn-label">{eqEnabled ? eqProfileName : "EQ"}</span>
              </button>
            </div>
          </section>

          {hasRightPanel ? (
            <section
              className="desktop-expanded-right"
              data-active-tab={bothPanelsOpen ? narrowTab : showLyrics ? "lyrics" : "queue"}
              aria-label="Lyrics and Up Next queue"
            >
              {bothPanelsOpen ? (
                <div
                  className="desktop-expanded-tab-switch"
                  role="tablist"
                  aria-label="Right panel"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={narrowTab === "lyrics"}
                    className={`desktop-expanded-tab-btn ${narrowTab === "lyrics" ? "desktop-expanded-tab-btn--active" : ""}`}
                    onClick={() => setNarrowTab("lyrics")}
                  >
                    <MessageSquareQuote size={15} />
                    <span>Lyrics</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={narrowTab === "queue"}
                    className={`desktop-expanded-tab-btn ${narrowTab === "queue" ? "desktop-expanded-tab-btn--active" : ""}`}
                    onClick={() => setNarrowTab("queue")}
                  >
                    <ListMusic size={15} />
                    <span>Up Next ({queue.trackIds.length})</span>
                  </button>
                </div>
              ) : null}

              <div
                className={`desktop-expanded-panels ${bothPanelsOpen ? "" : "desktop-expanded-panels--single"}`}
              >
                {showLyrics ? (
                  <div
                    className={`desktop-expanded-panel desktop-expanded-lyrics-panel ${!bothPanelsOpen || narrowTab === "lyrics" ? "desktop-expanded-panel--active" : ""}`}
                  >
                    <div className="desktop-expanded-panel-header">
                      <MessageSquareQuote size={15} />
                      <span>Lyrics</span>
                    </div>
                    <SyncedLyricsView
                      state={lyricsState}
                      currentTime={currentTime}
                      isPlaying={isPlaying}
                      onSeekTo={player.seekTo}
                      variant="desktop"
                      track={currentTrack}
                      canFixLyrics={isOnline && isAuthenticated}
                    />
                  </div>
                ) : null}

                {showQueue ? (
                  <div
                    className={`desktop-expanded-panel desktop-expanded-queue-panel ${!bothPanelsOpen || narrowTab === "queue" ? "desktop-expanded-panel--active" : ""}`}
                  >
                    <div className="desktop-expanded-panel-header">
                      <ListMusic size={15} />
                      <span>Up Next</span>
                      <span className="desktop-expanded-panel-count">{queue.trackIds.length}</span>
                    </div>
                    <div className="expanded-queue-panel">
                      <QueuePanel player={player} isOnline={isOnline} />
                    </div>
                  </div>
                ) : null}
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </dialog>
  );
}
