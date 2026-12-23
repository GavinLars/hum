import type { Lyrics, Preference, Track, VibeId } from "@hum/domain";
import {
  AudioLines,
  FolderPlus,
  ListMusic,
  Loader2,
  MessageSquareQuote,
  Minimize2,
  Pause,
  Pencil,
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
import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { useEscapeLayer, useFocusTrap } from "../hooks/use-overlay-dialog";
import { notifyTrackLyricsUpdated, useTrackLyrics } from "../hooks/use-track-lyrics";
import { getCanonicalArtworkCacheKey } from "../offline/sw-constants";
import {
  type ExpandedPlayerLayout,
  readExpandedPlayerLayout,
  writeExpandedPlayerLayout,
} from "../player/expanded-player-layout";
import type { AudioPlayerController } from "../player/use-audio-player";
import { ContentRatingBadge } from "./ContentRatingBadge";
import { DjChapterBanner } from "./DjChapterBanner";
import { FixLyricsModal } from "./FixLyricsModal";
import { PreferenceButtons } from "./PreferenceButtons";
import { QueuePanel } from "./QueuePanel";
import { SleepTimerPopover } from "./SleepTimerPopover";
import { SyncedLyricsView } from "./SyncedLyricsView";
import { TrackArtwork } from "./TrackArtwork";
import { VibePicker } from "./VibePicker";
import { formatDuration } from "./format";

type SliderStyle = CSSProperties & { "--progress": string };

export interface DesktopExpandedPlayerProps {
  readonly open: boolean;
  readonly player: AudioPlayerController;
  readonly eqOpen: boolean;
  readonly eqEnabled: boolean;
  readonly eqProfileName: string;
  readonly isOnline: boolean;
  readonly isAuthenticated: boolean;
  readonly isAdmin?: boolean | undefined;
  readonly getCachedLyrics?: ((trackId: string) => Promise<Lyrics | null>) | undefined;
  readonly onClose: () => void;
  readonly onToggleEq: () => void;
  readonly onPreferenceChange: (track: Track, next: Preference) => void;
  readonly onToggleVibe?: ((track: Track, vibeId: VibeId) => Promise<void>) | undefined;
  readonly onEditMetadata?: ((track: Track) => void) | undefined;
  readonly onAddToPlaylist?: ((track: Track) => void) | undefined;
  readonly onSaveQueueAsPlaylist?: ((tracks: readonly Track[]) => void) | undefined;
  readonly onNavigateToArtist?: ((artistName: string) => void) | undefined;
  readonly onNavigateToAlbum?: ((albumName: string, artist?: string | null) => void) | undefined;
}

export function DesktopExpandedPlayer({
  open,
  player,
  eqOpen,
  eqEnabled,
  eqProfileName,
  isOnline,
  isAuthenticated,
  isAdmin = false,
  getCachedLyrics,
  onClose,
  onToggleEq,
  onPreferenceChange,
  onToggleVibe,
  onEditMetadata,
  onAddToPlaylist,
  onSaveQueueAsPlaylist,
  onNavigateToArtist,
  onNavigateToAlbum,
}: DesktopExpandedPlayerProps): React.JSX.Element | null {
  const { currentTrack, isPlaying, isBuffering, currentTime, duration, volume, muted, queue } =
    player;
  const [failedBackdropHash, setFailedBackdropHash] = useState<string | null>(null);
  const [findLyricsOpen, setFindLyricsOpen] = useState(false);
  const [layout, setLayout] = useState<ExpandedPlayerLayout>(() => readExpandedPlayerLayout());
  const dialogRef = useRef<HTMLDialogElement | null>(null);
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

  const isDialogActive = open && currentTrack !== null;
  useEscapeLayer(isDialogActive, onClose);
  useFocusTrap(dialogRef, isDialogActive);

  const handleLyricsSaved = useCallback(
    (saved: Lyrics): void => {
      if (currentTrack) {
        notifyTrackLyricsUpdated(currentTrack.id, saved);
      }
    },
    [currentTrack],
  );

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
  const isLyricsMissing =
    showLyrics && lyricsState.status === "ready" && lyricsState.lyrics.status === "not_found";
  const effectiveShowLyrics = showLyrics && !isLyricsMissing;
  const hasRightPanel = effectiveShowLyrics || showQueue;
  const bothPanelsOpen = effectiveShowLyrics && showQueue;
  const bodyLayout = bothPanelsOpen ? "both" : hasRightPanel ? "single" : "solo";
  const canFixLyrics = isOnline && isAuthenticated && isAdmin;

  return (
    <dialog
      ref={dialogRef}
      open
      aria-modal="true"
      className="desktop-expanded-player"
      aria-label="Expanded Now Playing"
    >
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
          </div>

          <div className="desktop-expanded-topbar-actions">
            <div className="desktop-expanded-panel-toggles">
              <button
                type="button"
                className={`desktop-expanded-toggle-btn ${effectiveShowLyrics ? "desktop-expanded-toggle-btn--active" : ""}`}
                onClick={() => setLayout((prev) => ({ ...prev, showLyrics: !prev.showLyrics }))}
                aria-pressed={showLyrics}
                aria-label={showLyrics ? "Hide Lyrics" : "Show Lyrics"}
                title={
                  isLyricsMissing
                    ? "No lyrics found for this track"
                    : showLyrics
                      ? "Hide Lyrics"
                      : "Show Lyrics"
                }
              >
                <MessageSquareQuote size={15} />
                <span>Lyrics</span>
              </button>
              {isLyricsMissing && canFixLyrics ? (
                <button
                  type="button"
                  className="desktop-expanded-toggle-btn desktop-expanded-find-lyrics-btn"
                  onClick={() => setFindLyricsOpen(true)}
                  aria-label="Find Lyrics"
                  title="Search or paste lyrics for this track"
                >
                  <SlidersHorizontal size={14} />
                  <span>Find Lyrics</span>
                </button>
              ) : null}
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
                {player.queueMetrics.upNextCount > 0 ? (
                  <span className="desktop-expanded-toggle-count">
                    {player.queueMetrics.upNextCount}
                  </span>
                ) : null}
              </button>
            </div>

            <SleepTimerPopover
              sleepTimer={player.sleepTimer}
              disabled={!currentTrack}
              placement="down"
            />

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
            <DjChapterBanner dj={player.dj} isOnline={isOnline} variant="now-playing" />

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
                <h2
                  className="desktop-expanded-title track-title-with-badge"
                  title={currentTrack.metadata.title}
                >
                  <span className="track-title-text">{currentTrack.metadata.title}</span>
                  <ContentRatingBadge track={currentTrack} />
                </h2>
                <p className="desktop-expanded-artist">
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
                {onEditMetadata ? (
                  <button
                    type="button"
                    className="icon-btn desktop-expanded-action-btn"
                    title="Edit Track Metadata"
                    aria-label="Edit current track metadata"
                    onClick={() => onEditMetadata(currentTrack)}
                  >
                    <Pencil size={16} />
                  </button>
                ) : null}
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
            <section className="desktop-expanded-right" aria-label="Lyrics and Up Next queue">
              <div
                className={`desktop-expanded-panels ${bothPanelsOpen ? "" : "desktop-expanded-panels--single"}`}
              >
                {effectiveShowLyrics ? (
                  <div className="desktop-expanded-panel desktop-expanded-lyrics-panel desktop-expanded-panel--active">
                    <div className="desktop-expanded-panel-header">
                      <MessageSquareQuote size={15} />
                      <span>Lyrics</span>
                    </div>
                    <SyncedLyricsView
                      state={lyricsState}
                      currentTime={currentTime}
                      getCurrentAudioTime={player.getCurrentAudioTime}
                      isPlaying={isPlaying}
                      onSeekTo={player.seekTo}
                      variant="desktop"
                      track={currentTrack}
                      canFixLyrics={canFixLyrics}
                    />
                  </div>
                ) : null}

                {showQueue ? (
                  <div className="desktop-expanded-panel desktop-expanded-queue-panel desktop-expanded-panel--active">
                    <div className="desktop-expanded-panel-header">
                      <ListMusic size={15} />
                      <span>Up Next</span>
                      <span className="desktop-expanded-panel-count">
                        {player.queueMetrics.upNextCount}
                      </span>
                    </div>
                    <div className="expanded-queue-panel">
                      <QueuePanel
                        player={player}
                        isOnline={isOnline}
                        onSaveAsPlaylist={onSaveQueueAsPlaylist}
                        onNavigateToArtist={onNavigateToArtist}
                        onNavigateToAlbum={onNavigateToAlbum}
                      />
                    </div>
                  </div>
                ) : null}
              </div>
            </section>
          ) : null}
        </div>
      </div>

      {canFixLyrics ? (
        <FixLyricsModal
          open={findLyricsOpen}
          track={currentTrack}
          currentLyrics={lyricsState.status === "ready" ? lyricsState.lyrics : null}
          onSaved={handleLyricsSaved}
          onClose={() => setFindLyricsOpen(false)}
        />
      ) : null}
    </dialog>
  );
}
