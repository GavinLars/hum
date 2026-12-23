import type { Lyrics, Preference, Track, VibeId } from "@hum/domain";
import {
  ChevronDown,
  FolderPlus,
  ListMusic,
  Loader2,
  MessageSquareQuote,
  Pause,
  Pencil,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
} from "lucide-react";
import { type CSSProperties, useEffect, useState } from "react";
import { useEscapeLayer } from "../hooks/use-overlay-dialog";
import { useTrackLyrics } from "../hooks/use-track-lyrics";
import { getCanonicalArtworkCacheKey } from "../offline/sw-constants";
import type { AudioPlayerController } from "../player/use-audio-player";
import { ContentRatingBadge } from "./ContentRatingBadge";
import { DjChapterBanner } from "./DjChapterBanner";
import { PreferenceButtons } from "./PreferenceButtons";
import { QueuePanel } from "./QueuePanel";
import { SleepTimerPopover } from "./SleepTimerPopover";
import { SyncedLyricsView } from "./SyncedLyricsView";
import { TrackArtwork } from "./TrackArtwork";
import { VibePicker } from "./VibePicker";
import { formatDuration } from "./format";

type SliderStyle = CSSProperties & { "--progress": string };
type SheetViewMode = "artwork" | "lyrics" | "queue";

export interface MobileNowPlayingProps {
  readonly player: AudioPlayerController;
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  readonly onPreferenceChange: (track: Track, next: Preference) => void;
  readonly onToggleVibe?: ((track: Track, vibeId: VibeId) => Promise<void>) | undefined;
  readonly onEditMetadata?: ((track: Track) => void) | undefined;
  readonly onAddToPlaylist?: ((track: Track) => void) | undefined;
  readonly onSaveQueueAsPlaylist?: ((tracks: readonly Track[]) => void) | undefined;
  readonly onOpenQueue: () => void;
  readonly eqEnabled: boolean;
  readonly eqProfileName: string;
  readonly onOpenEq: () => void;
  readonly isOnline: boolean;
  readonly isAuthenticated: boolean;
  readonly isAdmin?: boolean | undefined;
  readonly getCachedLyrics?: ((trackId: string) => Promise<Lyrics | null>) | undefined;
  readonly onNavigateToArtist?: ((artistName: string) => void) | undefined;
  readonly onNavigateToAlbum?: ((albumName: string, artist?: string | null) => void) | undefined;
}

export function MobileNowPlaying({
  player,
  expanded,
  onExpandedChange,
  onPreferenceChange,
  onToggleVibe,
  onEditMetadata,
  onAddToPlaylist,
  onSaveQueueAsPlaylist,
  onOpenQueue: _onOpenQueue,
  eqEnabled,
  eqProfileName,
  onOpenEq,
  isOnline,
  isAuthenticated,
  isAdmin = false,
  getCachedLyrics,
  onNavigateToArtist,
  onNavigateToAlbum,
}: MobileNowPlayingProps): React.JSX.Element | null {
  const { currentTrack, isPlaying, isBuffering, currentTime, duration, queue } = player;
  const [failedBackdropHash, setFailedBackdropHash] = useState<string | null>(null);
  const [sheetView, setSheetView] = useState<SheetViewMode>("artwork");
  const showLyrics = sheetView === "lyrics";
  const showQueue = sheetView === "queue";
  const isUtilityStage = showLyrics || showQueue;

  useEffect(() => {
    if (!expanded) {
      setSheetView("artwork");
    }
  }, [expanded]);

  const lyricsState = useTrackLyrics({
    trackId: currentTrack?.id ?? null,
    enabled: expanded && showLyrics,
    isOnline,
    isAuthenticated,
    getCachedLyrics,
  });

  useEscapeLayer(expanded, () => onExpandedChange(false));

  if (!currentTrack) {
    return null;
  }

  const effectiveDuration = duration > 0 ? duration : currentTrack.durationSeconds;
  const progressPct =
    effectiveDuration > 0 ? Math.min(100, (currentTime / effectiveDuration) * 100) : 0;
  const seekStyle: SliderStyle = { "--progress": `${progressPct}%` };
  const artworkHash = currentTrack.artworkHash;
  const showAmbientArtwork = artworkHash !== null && failedBackdropHash !== artworkHash;

  return (
    <>
      <section className="mobile-mini-player" aria-label="Mini player">
        <div className="mini-progress-track">
          <div className="mini-progress-fill" style={{ width: `${progressPct}%` }} />
        </div>
        <div className="mini-player-inner">
          <div className="mini-player-expand">
            <button
              type="button"
              className="mini-player-expand-art"
              onClick={() => onExpandedChange(true)}
              aria-label={`Open Now Playing for ${currentTrack.metadata.title}`}
            >
              <TrackArtwork
                artworkHash={artworkHash}
                title={currentTrack.metadata.title}
                variant="mini"
                isPlaying={isPlaying}
              />
            </button>
            <div className="mini-player-meta">
              <button
                type="button"
                className="mini-player-title-btn"
                onClick={() => onExpandedChange(true)}
                aria-label={`Open Now Playing for ${currentTrack.metadata.title}`}
              >
                <span className="mini-player-title track-title-with-badge">
                  <span className="track-title-text">{currentTrack.metadata.title}</span>
                  <ContentRatingBadge track={currentTrack} compact />
                </span>
              </button>
              <div className="mini-player-artist">
                {player.statusNotice ? (
                  player.statusNotice
                ) : currentTrack.metadata.artist && onNavigateToArtist && isOnline ? (
                  <button
                    type="button"
                    className="inline-entity-link inline-entity-link--ellipsis"
                    onClick={() => {
                      if (currentTrack.metadata.artist) {
                        onNavigateToArtist(currentTrack.metadata.artist);
                      }
                    }}
                  >
                    {currentTrack.metadata.artist}
                  </button>
                ) : (
                  (currentTrack.metadata.artist ?? "Unknown Artist")
                )}
              </div>
            </div>
          </div>
          <div className="mini-player-actions">
            {player.sleepTimer.state.mode !== "off" && player.sleepTimer.state.label ? (
              <button
                type="button"
                className="sleep-timer-mini-pill"
                onClick={() => onExpandedChange(true)}
                aria-label={`Sleep Timer active: ${player.sleepTimer.state.label}`}
              >
                {player.sleepTimer.state.label}
              </button>
            ) : null}
            <PreferenceButtons
              preference={currentTrack.preference}
              trackTitle={currentTrack.metadata.title}
              showDislike={false}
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
            <button
              type="button"
              className="icon-btn mini-next-btn"
              onClick={player.playNext}
              aria-label="Next track"
            >
              <SkipForward size={18} fill="currentColor" />
            </button>
          </div>
        </div>
      </section>

      {expanded ? (
        <dialog open className="now-playing-sheet" aria-label="Now Playing">
          <div className="sheet-ambient-backdrop" aria-hidden="true">
            {showAmbientArtwork ? (
              <img
                key={artworkHash}
                src={getCanonicalArtworkCacheKey(artworkHash)}
                alt=""
                decoding="async"
                className="sheet-ambient-img"
                onError={() => {
                  setFailedBackdropHash(artworkHash);
                }}
              />
            ) : (
              <div className="sheet-ambient-fallback" />
            )}
            <div className="sheet-ambient-scrim" />
          </div>

          <div className="sheet-content">
            <div className="sheet-top">
              <div className="sheet-grabber" aria-hidden="true" />
              <div className="sheet-header">
                <button
                  type="button"
                  className="icon-btn sheet-icon-btn"
                  onClick={() => onExpandedChange(false)}
                  aria-label="Collapse Now Playing"
                >
                  <ChevronDown size={24} />
                </button>
                <div className="sheet-header-label">
                  {showLyrics ? "Lyrics" : showQueue ? "Up Next" : "Now Playing"}
                </div>
                <div className="sheet-header-actions">
                  <SleepTimerPopover sleepTimer={player.sleepTimer} placement="down" compact />
                  {onAddToPlaylist ? (
                    <button
                      type="button"
                      className="icon-btn sheet-icon-btn"
                      onClick={() => {
                        onExpandedChange(false);
                        onAddToPlaylist(currentTrack);
                      }}
                      aria-label="Add Track to Playlist"
                    >
                      <FolderPlus size={19} />
                    </button>
                  ) : null}
                  {onEditMetadata ? (
                    <button
                      type="button"
                      className="icon-btn sheet-icon-btn"
                      onClick={() => {
                        onExpandedChange(false);
                        onEditMetadata(currentTrack);
                      }}
                      aria-label="Edit Track Metadata"
                    >
                      <Pencil size={19} />
                    </button>
                  ) : null}
                </div>
              </div>
            </div>

            {showLyrics ? (
              <div className="sheet-lyrics-stage">
                <div className="sheet-lyrics-mini-bar">
                  <TrackArtwork
                    artworkHash={artworkHash}
                    title={currentTrack.metadata.title}
                    variant="mini"
                    isPlaying={isPlaying}
                  />
                  <div className="sheet-meta-text">
                    <h2 className="sheet-lyrics-title">{currentTrack.metadata.title}</h2>
                    <p className="sheet-lyrics-artist">
                      {currentTrack.metadata.artist && onNavigateToArtist && isOnline ? (
                        <button
                          type="button"
                          className="inline-entity-link inline-entity-link--ellipsis"
                          onClick={() => {
                            if (currentTrack.metadata.artist) {
                              onNavigateToArtist(currentTrack.metadata.artist);
                            }
                          }}
                        >
                          {currentTrack.metadata.artist}
                        </button>
                      ) : (
                        (currentTrack.metadata.artist ?? "Unknown Artist")
                      )}
                    </p>
                  </div>
                  <PreferenceButtons
                    preference={currentTrack.preference}
                    size="md"
                    trackTitle={currentTrack.metadata.title}
                    onChange={(next) => onPreferenceChange(currentTrack, next)}
                  />
                </div>
                <SyncedLyricsView
                  state={lyricsState}
                  currentTime={currentTime}
                  getCurrentAudioTime={player.getCurrentAudioTime}
                  isPlaying={isPlaying}
                  onSeekTo={player.seekTo}
                  variant="mobile"
                  track={currentTrack}
                  canFixLyrics={isOnline && isAuthenticated && isAdmin}
                />
              </div>
            ) : showQueue ? (
              <div className="sheet-queue-stage">
                <div className="sheet-lyrics-mini-bar">
                  <TrackArtwork
                    artworkHash={artworkHash}
                    title={currentTrack.metadata.title}
                    variant="mini"
                    isPlaying={isPlaying}
                  />
                  <div className="sheet-meta-text">
                    <h2 className="sheet-lyrics-title">{currentTrack.metadata.title}</h2>
                    <p className="sheet-lyrics-artist">
                      {currentTrack.metadata.artist && onNavigateToArtist && isOnline ? (
                        <button
                          type="button"
                          className="inline-entity-link inline-entity-link--ellipsis"
                          onClick={() => {
                            if (currentTrack.metadata.artist) {
                              onNavigateToArtist(currentTrack.metadata.artist);
                            }
                          }}
                        >
                          {currentTrack.metadata.artist}
                        </button>
                      ) : (
                        (currentTrack.metadata.artist ?? "Unknown Artist")
                      )}
                    </p>
                  </div>
                  <PreferenceButtons
                    preference={currentTrack.preference}
                    size="md"
                    trackTitle={currentTrack.metadata.title}
                    onChange={(next) => onPreferenceChange(currentTrack, next)}
                  />
                </div>
                <div className="sheet-queue-body">
                  <QueuePanel
                    player={player}
                    isOnline={isOnline}
                    onNavigateToArtist={onNavigateToArtist}
                    onNavigateToAlbum={onNavigateToAlbum}
                    onSaveAsPlaylist={
                      onSaveQueueAsPlaylist
                        ? (tracks) => {
                            onExpandedChange(false);
                            onSaveQueueAsPlaylist(tracks);
                          }
                        : undefined
                    }
                  />
                </div>
              </div>
            ) : (
              <div className="sheet-artwork">
                <TrackArtwork
                  artworkHash={artworkHash}
                  title={currentTrack.metadata.title}
                  variant="sheet"
                  isPlaying={isPlaying}
                />
              </div>
            )}

            <div className={`sheet-lower ${isUtilityStage ? "sheet-lower--compact" : ""}`}>
              {!isUtilityStage ? (
                <>
                  <DjChapterBanner dj={player.dj} isOnline={isOnline} variant="now-playing" />

                  <div className="sheet-meta-row">
                    <div className="sheet-meta-text">
                      <h2 className="sheet-title track-title-with-badge">
                        <span className="track-title-text">{currentTrack.metadata.title}</span>
                        <ContentRatingBadge track={currentTrack} />
                      </h2>
                      <p className="sheet-artist">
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
                                      currentTrack.metadata.albumArtist ??
                                        currentTrack.metadata.artist,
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
                    <PreferenceButtons
                      preference={currentTrack.preference}
                      size="md"
                      trackTitle={currentTrack.metadata.title}
                      onChange={(next) => onPreferenceChange(currentTrack, next)}
                    />
                  </div>

                  {onToggleVibe ? (
                    <div className="sheet-vibes">
                      <VibePicker
                        track={currentTrack}
                        variant="pills"
                        disabled={!isOnline}
                        onToggleVibe={onToggleVibe}
                      />
                    </div>
                  ) : null}

                  {currentTrack.tags.length > 0 ? (
                    <div className="sheet-tags">
                      {currentTrack.tags.map((tagName) => (
                        <span key={tagName} className="tag-chip sheet-tag-chip">
                          #{tagName}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </>
              ) : null}

              <div className="sheet-seek">
                <input
                  type="range"
                  className="seek-slider seek-slider--lg sheet-seek-slider"
                  min={0}
                  max={effectiveDuration || 1}
                  step={0.25}
                  value={Math.min(currentTime, effectiveDuration || 1)}
                  aria-label="Seek playback position"
                  style={seekStyle}
                  onChange={(event) => player.seekTo(Number(event.target.value))}
                />
                <div className="sheet-time-row">
                  <span className="time-label sheet-time-label">{formatDuration(currentTime)}</span>
                  <span className="time-label sheet-time-label">
                    {formatDuration(effectiveDuration)}
                  </span>
                </div>
              </div>

              <div className="sheet-controls">
                <button
                  type="button"
                  className={`icon-btn sheet-icon-btn ${queue.shuffled ? "icon-btn--accent" : ""}`}
                  onClick={player.toggleShuffle}
                  aria-label="Toggle shuffle"
                >
                  <Shuffle size={20} />
                </button>

                <button
                  type="button"
                  className="icon-btn sheet-transport-btn"
                  onClick={player.playPrevious}
                  aria-label="Previous track"
                >
                  <SkipBack size={28} fill="currentColor" />
                </button>

                <button
                  type="button"
                  className="play-primary-btn play-primary-btn--lg sheet-play-btn"
                  onClick={player.togglePlayPause}
                  aria-label={isPlaying ? "Pause" : "Play"}
                >
                  {isBuffering ? (
                    <Loader2 size={28} className="spin" />
                  ) : isPlaying ? (
                    <Pause size={28} fill="currentColor" />
                  ) : (
                    <Play size={28} fill="currentColor" />
                  )}
                </button>

                <button
                  type="button"
                  className="icon-btn sheet-transport-btn"
                  onClick={player.playNext}
                  aria-label="Next track"
                >
                  <SkipForward size={28} fill="currentColor" />
                </button>

                <button
                  type="button"
                  className={`icon-btn sheet-icon-btn ${queue.repeatMode !== "off" ? "icon-btn--accent" : ""}`}
                  onClick={player.toggleRepeat}
                  aria-label={`Repeat mode: ${queue.repeatMode}`}
                >
                  {queue.repeatMode === "one" ? <Repeat1 size={20} /> : <Repeat size={20} />}
                </button>
              </div>

              {player.errorMessage ? (
                <div className="player-error sheet-status-line" role="alert">
                  {player.errorMessage}
                </div>
              ) : player.statusNotice ? (
                <output className="player-notice sheet-status-line">{player.statusNotice}</output>
              ) : null}

              <div className="sheet-footer">
                <div className="sheet-footer-actions">
                  <button
                    type="button"
                    className={`btn-ghost sheet-eq-btn ${eqEnabled ? "sheet-lyrics-toggle--active" : ""}`}
                    aria-label={`Open EQ & Output Mode (${eqEnabled ? eqProfileName : "Off"})`}
                    onClick={onOpenEq}
                  >
                    <SlidersHorizontal size={16} />
                    <span className="sheet-eq-label">{eqEnabled ? eqProfileName : "EQ"}</span>
                  </button>
                  <button
                    type="button"
                    className={`btn-ghost sheet-lyrics-toggle ${showLyrics ? "sheet-lyrics-toggle--active" : ""}`}
                    aria-pressed={showLyrics}
                    aria-label={showLyrics ? "Hide Lyrics" : "Show Lyrics"}
                    onClick={() =>
                      setSheetView((prev) => (prev === "lyrics" ? "artwork" : "lyrics"))
                    }
                  >
                    <MessageSquareQuote size={16} />
                    <span>Lyrics</span>
                  </button>
                  <button
                    type="button"
                    className={`btn-ghost sheet-queue-btn ${showQueue ? "sheet-lyrics-toggle--active" : ""}`}
                    aria-pressed={showQueue}
                    aria-label={showQueue ? "Hide Queue" : "Show Queue"}
                    onClick={() => setSheetView((prev) => (prev === "queue" ? "artwork" : "queue"))}
                  >
                    <ListMusic size={16} />
                    <span>
                      {player.queueMetrics.upNextCount > 0
                        ? `Queue (${player.queueMetrics.upNextCount})`
                        : "Queue"}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </dialog>
      ) : null}
    </>
  );
}
