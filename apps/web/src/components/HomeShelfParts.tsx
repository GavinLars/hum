import {
  type AlbumSummary,
  type PlaybackContextSource,
  type Track,
  getCurrentTrackId,
  isTrackHiddenInFamilyMode,
} from "@hum/domain";
import { Pause, Play } from "lucide-react";
import { useFamilyModeActive } from "../hooks/use-family-mode";
import type { HomeFeedController } from "../hooks/use-home-feed";
import type { AudioPlayerController } from "../player/use-audio-player";
import { ContentRatingBadge } from "./ContentRatingBadge";
import { TrackArtwork } from "./TrackArtwork";
import { formatDuration } from "./format";

export interface HomeContinueListeningCardProps {
  readonly home: HomeFeedController;
  readonly player: AudioPlayerController;
  readonly onOpenAlbum: (albumName: string, artist?: string | null) => void;
  readonly onOpenArtist: (artistName: string) => void;
}

export function HomeContinueListeningCard({
  home,
  player,
  onOpenAlbum,
  onOpenArtist,
}: HomeContinueListeningCardProps): React.JSX.Element | null {
  const familyMode = useFamilyModeActive();
  const activeTrack = player.currentTrack;
  const session = home.persistedSession;

  let sessionTrack: Track | null = null;
  if (!activeTrack && session) {
    const persistedCurrentId = getCurrentTrackId(session.queueState.queue);
    const candidate =
      (persistedCurrentId
        ? session.tracks.find((item) => item.id === persistedCurrentId)
        : undefined) ??
      session.tracks[0] ??
      null;
    if (candidate && !isTrackHiddenInFamilyMode(candidate, familyMode)) {
      sessionTrack = candidate;
    }
  }

  const track = activeTrack ?? sessionTrack;
  if (!track) {
    return null;
  }

  const isLivePlayer = activeTrack !== null;
  const currentTime = isLivePlayer ? player.currentTime : (session?.currentTime ?? 0);
  const duration = isLivePlayer
    ? player.duration > 0
      ? player.duration
      : track.durationSeconds
    : track.durationSeconds;
  const progressPct = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;
  const contextLabel = isLivePlayer
    ? (player.queueState.contextSource?.label ?? track.metadata.album ?? "Now Playing")
    : (session?.queueState.contextSource?.label ?? track.metadata.album ?? "Last Session");
  const isPlayingCurrent = isLivePlayer && player.isPlaying;

  const handleResume = (): void => {
    if (isLivePlayer) {
      player.togglePlayPause();
      return;
    }
    if (session) {
      player.playTrackFromList(track, session.tracks, session.queueState.contextSource);
    }
  };

  return (
    <section className="home-section home-continue-section" aria-label="Continue Listening">
      <div className="home-continue-card">
        <button
          type="button"
          className="home-continue-art-btn"
          onClick={handleResume}
          aria-label={
            isPlayingCurrent ? `Pause ${track.metadata.title}` : `Resume ${track.metadata.title}`
          }
        >
          <TrackArtwork
            artworkHash={track.artworkHash}
            title={track.metadata.title}
            variant="card"
            isPlaying={isPlayingCurrent}
          />
          <span className="home-card-play-badge home-card-play-badge--visible" aria-hidden="true">
            {isPlayingCurrent ? <Pause size={18} /> : <Play size={18} />}
          </span>
        </button>

        <div className="home-continue-body">
          <div className="home-continue-eyebrow">
            <span>{isPlayingCurrent ? "Now Playing" : "Continue Listening"}</span>
            <span className="home-continue-dot" aria-hidden="true">
              ·
            </span>
            <span className="home-continue-context">{contextLabel}</span>
          </div>

          <h2 className="home-continue-title">
            {track.metadata.title}
            <ContentRatingBadge track={track} />
          </h2>

          <div className="home-continue-subtitle">
            {track.metadata.artist ? (
              <button
                type="button"
                className="home-inline-link"
                onClick={() => {
                  if (track.metadata.artist) {
                    onOpenArtist(track.metadata.artist);
                  }
                }}
              >
                {track.metadata.artist}
              </button>
            ) : (
              <span>Unknown Artist</span>
            )}
            {track.metadata.album ? (
              <>
                <span aria-hidden="true"> · </span>
                <button
                  type="button"
                  className="home-inline-link"
                  onClick={() => {
                    if (track.metadata.album) {
                      onOpenAlbum(track.metadata.album, track.metadata.artist);
                    }
                  }}
                >
                  {track.metadata.album}
                </button>
              </>
            ) : null}
          </div>

          <div className="home-continue-progress-row">
            <div className="home-continue-progress-track" aria-hidden="true">
              <div
                className="home-continue-progress-fill"
                style={{ width: `${progressPct.toFixed(1)}%` }}
              />
            </div>
            <span className="home-continue-time">
              {formatDuration(currentTime)} / {formatDuration(duration)}
            </span>
          </div>
        </div>

        <button type="button" className="btn-primary home-continue-cta" onClick={handleResume}>
          {isPlayingCurrent ? <Pause size={16} /> : <Play size={16} />}
          <span>{isPlayingCurrent ? "Pause" : "Resume"}</span>
        </button>
      </div>
    </section>
  );
}

export interface HomeCompactTrackGridProps {
  readonly tracks: readonly Track[];
  readonly contextSource: PlaybackContextSource;
  readonly activeTrackId: string | null;
  readonly isPlaying: boolean;
  readonly onPlayTrack: (
    track: Track,
    contextTracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
  readonly onTogglePlayPause: () => void;
  readonly onOpenArtist: (artistName: string) => void;
}

export function HomeCompactTrackGrid({
  tracks,
  contextSource,
  activeTrackId,
  isPlaying,
  onPlayTrack,
  onTogglePlayPause,
  onOpenArtist,
}: HomeCompactTrackGridProps): React.JSX.Element {
  return (
    <div className="home-track-grid">
      {tracks.map((track) => {
        const isCurrent = activeTrackId === track.id;
        return (
          <div
            key={track.id}
            className={`home-track-tile ${isCurrent ? "home-track-tile--active" : ""}`}
          >
            <button
              type="button"
              className="home-track-tile-play"
              onClick={() => {
                if (isCurrent) {
                  onTogglePlayPause();
                } else {
                  onPlayTrack(track, tracks, contextSource);
                }
              }}
              aria-label={
                isCurrent && isPlaying
                  ? `Pause ${track.metadata.title}`
                  : `Play ${track.metadata.title}`
              }
            >
              <TrackArtwork
                artworkHash={track.artworkHash}
                title={track.metadata.title}
                variant="row"
                isPlaying={isCurrent && isPlaying}
              />
              <span className="home-track-tile-overlay" aria-hidden="true">
                {isCurrent && isPlaying ? <Pause size={15} /> : <Play size={15} />}
              </span>
            </button>

            <button
              type="button"
              className="home-track-tile-meta"
              onClick={() => {
                if (isCurrent) {
                  onTogglePlayPause();
                } else {
                  onPlayTrack(track, tracks, contextSource);
                }
              }}
            >
              <span className="home-track-tile-title">
                <span className="home-track-tile-title-text">{track.metadata.title}</span>
                <ContentRatingBadge track={track} compact />
              </span>
              <span className="home-track-tile-sub">
                {track.metadata.artist ?? "Unknown Artist"}
                {track.metadata.album ? ` · ${track.metadata.album}` : ""}
              </span>
            </button>

            {track.metadata.artist ? (
              <button
                type="button"
                className="home-track-tile-artist-btn"
                title={`View ${track.metadata.artist}`}
                aria-label={`View artist ${track.metadata.artist}`}
                onClick={() => {
                  if (track.metadata.artist) {
                    onOpenArtist(track.metadata.artist);
                  }
                }}
              >
                {formatDuration(track.durationSeconds)}
              </button>
            ) : (
              <span className="home-track-tile-dur">{formatDuration(track.durationSeconds)}</span>
            )}
          </div>
        );
      })}
    </div>
  );
}

export interface HomeAlbumShelfCardProps {
  readonly album: AlbumSummary;
  readonly isBusy: boolean;
  readonly isOnline: boolean;
  readonly onOpen: () => void;
  readonly onPlay: () => void;
}

export function HomeAlbumShelfCard({
  album,
  isBusy,
  isOnline,
  onOpen,
  onPlay,
}: HomeAlbumShelfCardProps): React.JSX.Element {
  return (
    <article className="home-media-card">
      <div className="home-media-card-art-wrap">
        <button
          type="button"
          className="home-media-card-art-trigger"
          onClick={onOpen}
          aria-label={`Open album ${album.album}`}
        >
          <TrackArtwork artworkHash={album.artworkHash} title={album.album} variant="card" />
        </button>
        <button
          type="button"
          className="home-card-play-badge"
          disabled={!isOnline || isBusy}
          onClick={onPlay}
          aria-label={`Play album ${album.album}`}
          title={`Play ${album.album}`}
        >
          <Play size={16} />
        </button>
      </div>
      <button type="button" className="home-media-card-meta" onClick={onOpen}>
        <span className="home-media-card-title" title={album.album}>
          {album.album}
        </span>
        <span className="home-media-card-sub" title={album.artist ?? "Unknown Artist"}>
          {album.artist ?? "Unknown Artist"}
        </span>
      </button>
    </article>
  );
}
