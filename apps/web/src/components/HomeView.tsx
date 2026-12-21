import {
  type AlbumSummary,
  type HomeRecentlyPlayedItem,
  type OfflineBundle,
  type PlaybackContextSource,
  type Track,
  type Vibe,
  type VibeId,
  isTrackExplicit,
} from "@hum/domain";
import {
  BarChart3,
  CheckCircle2,
  Disc3,
  Heart,
  ListMusic,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import type { HomeFeedController } from "../hooks/use-home-feed";
import type { AudioPlayerController } from "../player/use-audio-player";
import { TrackArtwork } from "./TrackArtwork";
import { VibeIconGlyph } from "./VibeIconGlyph";
import { formatDuration } from "./format";
import { PLAYLIST_COVER_PRESETS } from "./playlist-cover-presets";

export interface HomeViewProps {
  readonly home: HomeFeedController;
  readonly player: AudioPlayerController;
  readonly isOnline: boolean;
  readonly getBundleForVibe: (vibeId: VibeId) => OfflineBundle | null;
  readonly onOpenAlbum: (albumName: string, artist?: string | null) => void;
  readonly onOpenArtist: (artistName: string) => void;
  readonly onOpenVibe: (vibe: Vibe) => void;
  readonly onOpenPlaylist: (playlistId: string) => void;
  readonly onOpenLibrary: () => void;
  readonly onOpenLiked: () => void;
  readonly onOpenRecap: () => void;
  readonly onOpenPlaylists: () => void;
}

function getTimeOfDayGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) {
    return "Good morning";
  }
  if (hour < 18) {
    return "Good afternoon";
  }
  return "Good evening";
}

function renderContinueListening(
  home: HomeFeedController,
  player: AudioPlayerController,
  onOpenAlbum: (albumName: string, artist?: string | null) => void,
  onOpenArtist: (artistName: string) => void,
): React.JSX.Element | null {
  const activeTrack = player.currentTrack;
  const session = home.persistedSession;
  const sessionTrack =
    !activeTrack && session
      ? (session.tracks[session.queueState.queue.currentIndex] ?? session.tracks[0] ?? null)
      : null;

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
            {isTrackExplicit(track) ? (
              <span className="explicit-badge" title="Explicit" aria-label="Explicit">
                E
              </span>
            ) : null}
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

function HomeCompactTrackGrid({
  tracks,
  contextSource,
  activeTrackId,
  isPlaying,
  onPlayTrack,
  onTogglePlayPause,
  onOpenArtist,
}: {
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
}): React.JSX.Element {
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
                {isTrackExplicit(track) ? (
                  <span className="explicit-badge" title="Explicit" aria-label="Explicit">
                    E
                  </span>
                ) : null}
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

function HomeAlbumShelfCard({
  album,
  isBusy,
  isOnline,
  onOpen,
  onPlay,
}: {
  readonly album: AlbumSummary;
  readonly isBusy: boolean;
  readonly isOnline: boolean;
  readonly onOpen: () => void;
  readonly onPlay: () => void;
}): React.JSX.Element {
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

export function HomeView({
  home,
  player,
  isOnline,
  getBundleForVibe,
  onOpenAlbum,
  onOpenArtist,
  onOpenVibe,
  onOpenPlaylist,
  onOpenLibrary,
  onOpenLiked,
  onOpenRecap,
  onOpenPlaylists,
}: HomeViewProps): React.JSX.Element {
  const activeTrackId = player.currentTrack?.id ?? null;
  const feed = home.feed;

  const renderRecentlyPlayedCard = (item: HomeRecentlyPlayedItem): React.JSX.Element => {
    if (item.kind === "album") {
      return (
        <HomeAlbumShelfCard
          key={`recent-album:${item.album.album}`}
          album={item.album}
          isBusy={home.busyKey === `album:${item.album.album}`}
          isOnline={isOnline}
          onOpen={() => onOpenAlbum(item.album.album, item.album.artist)}
          onPlay={() => void home.playAlbum(item.album)}
        />
      );
    }

    if (item.kind === "playlist") {
      const preset = PLAYLIST_COVER_PRESETS[item.playlist.coverPreset ?? "violet"];
      return (
        <article key={`recent-playlist:${item.playlist.id}`} className="home-media-card">
          <div className="home-media-card-art-wrap">
            <button
              type="button"
              className="home-media-card-art-trigger home-playlist-art-fallback"
              style={{ background: preset.background, color: preset.accent }}
              onClick={() => onOpenPlaylist(item.playlist.id)}
              aria-label={`Open playlist ${item.playlist.name}`}
            >
              <ListMusic size={34} />
            </button>
            <button
              type="button"
              className="home-card-play-badge"
              disabled={!isOnline || home.busyKey === `playlist:${item.playlist.id}`}
              onClick={() => void home.playPlaylist(item.playlist.id, item.playlist.name)}
              aria-label={`Play playlist ${item.playlist.name}`}
            >
              <Play size={16} />
            </button>
          </div>
          <button
            type="button"
            className="home-media-card-meta"
            onClick={() => onOpenPlaylist(item.playlist.id)}
          >
            <span className="home-media-card-title">{item.playlist.name}</span>
            <span className="home-media-card-sub">
              {item.playlist.trackCount} {item.playlist.trackCount === 1 ? "track" : "tracks"}
            </span>
          </button>
        </article>
      );
    }

    const isCurrent = activeTrackId === item.track.id;
    return (
      <article key={`recent-track:${item.track.id}`} className="home-media-card">
        <div className="home-media-card-art-wrap">
          <button
            type="button"
            className="home-media-card-art-trigger"
            onClick={() => {
              if (isCurrent) {
                player.togglePlayPause();
              } else {
                player.playTrackFromList(item.track, [item.track], {
                  kind: "library",
                  label: "Recently Played",
                });
              }
            }}
            aria-label={`Play ${item.track.metadata.title}`}
          >
            <TrackArtwork
              artworkHash={item.track.artworkHash}
              title={item.track.metadata.title}
              variant="card"
              isPlaying={isCurrent && player.isPlaying}
            />
          </button>
          <button
            type="button"
            className="home-card-play-badge"
            onClick={() => {
              if (isCurrent) {
                player.togglePlayPause();
              } else {
                player.playTrackFromList(item.track, [item.track], {
                  kind: "library",
                  label: "Recently Played",
                });
              }
            }}
            aria-label={
              isCurrent && player.isPlaying
                ? `Pause ${item.track.metadata.title}`
                : `Play ${item.track.metadata.title}`
            }
          >
            {isCurrent && player.isPlaying ? <Pause size={16} /> : <Play size={16} />}
          </button>
        </div>
        <button
          type="button"
          className="home-media-card-meta"
          onClick={() => {
            if (item.track.metadata.artist) {
              onOpenArtist(item.track.metadata.artist);
            }
          }}
        >
          <span className="home-media-card-title">{item.track.metadata.title}</span>
          <span className="home-media-card-sub">
            {item.track.metadata.artist ?? "Unknown Artist"}
          </span>
        </button>
      </article>
    );
  };

  return (
    <div className="panel-scroll home-view" aria-label="Home">
      <div className="home-hero-bar">
        <div className="home-hero-greeting">
          <p className="home-greeting-text">{getTimeOfDayGreeting()}</p>
          <p className="home-greeting-sub">Jump back in or explore your personal library.</p>
        </div>
        <div className="home-quick-links" aria-label="Quick destinations">
          <button type="button" className="home-quick-pill" onClick={onOpenLiked}>
            <Heart size={14} />
            <span>Liked</span>
          </button>
          <button type="button" className="home-quick-pill" onClick={onOpenRecap}>
            <BarChart3 size={14} />
            <span>Recap</span>
          </button>
          <button type="button" className="home-quick-pill" onClick={onOpenLibrary}>
            <Disc3 size={14} />
            <span>Library</span>
          </button>
        </div>
      </div>

      {renderContinueListening(home, player, onOpenAlbum, onOpenArtist)}

      {home.errorMessage && !feed ? (
        <section className="home-empty-state" role="alert">
          <p className="empty-title">Could not load your Home feed</p>
          <p className="empty-subtitle">{home.errorMessage}</p>
          <button type="button" className="btn-secondary" onClick={home.refresh}>
            <RefreshCw size={14} />
            <span>Retry</span>
          </button>
        </section>
      ) : null}

      {home.isLoading && !feed ? (
        <section className="home-section" aria-label="Loading Home shelves" aria-busy="true">
          <div className="home-skeleton-heading" />
          <div className="home-skeleton-row">
            <div className="home-skeleton-card" />
            <div className="home-skeleton-card" />
            <div className="home-skeleton-card" />
            <div className="home-skeleton-card" />
          </div>
        </section>
      ) : null}

      {feed && feed.recentlyPlayed.length > 0 ? (
        <section className="home-section" aria-label="Recently Played">
          <div className="home-section-header">
            <h2>Recently Played</h2>
          </div>
          <div className="home-shelf-row">{feed.recentlyPlayed.map(renderRecentlyPlayedCard)}</div>
        </section>
      ) : null}

      {feed && feed.vibes.length > 0 ? (
        <section className="home-section" aria-label="Vibes">
          <div className="home-section-header">
            <h2>Vibes</h2>
            <button type="button" className="home-section-link" onClick={onOpenPlaylists}>
              <Sparkles size={13} />
              <span>All Playlists</span>
            </button>
          </div>
          <div className="home-vibes-row">
            {feed.vibes.map(({ vibe, trackCount }) => {
              const preset = PLAYLIST_COVER_PRESETS[vibe.coverPreset];
              const isOfflineReady = getBundleForVibe(vibe.id)?.status === "ready";
              const isBusy = home.busyKey === `vibe:${vibe.id}`;
              return (
                <article
                  key={vibe.id}
                  className="home-vibe-card"
                  style={{ background: preset.background }}
                >
                  <button
                    type="button"
                    className="home-vibe-card-main"
                    onClick={() => onOpenVibe(vibe)}
                    aria-label={`Open ${vibe.label} Vibe (${trackCount} tracks)`}
                  >
                    <span
                      className="home-vibe-icon"
                      style={{ color: preset.accent }}
                      aria-hidden="true"
                    >
                      <VibeIconGlyph icon={vibe.icon} size={20} />
                    </span>
                    <span className="home-vibe-title">{vibe.label}</span>
                    <span className="home-vibe-sub">
                      {isOfflineReady ? (
                        <span className="home-vibe-offline">
                          <CheckCircle2 size={11} />
                          Offline
                        </span>
                      ) : (
                        `${trackCount.toLocaleString()} ${trackCount === 1 ? "track" : "tracks"}`
                      )}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="home-vibe-play-btn"
                    disabled={!isOnline || isBusy || trackCount === 0}
                    onClick={() => void home.playVibe(vibe)}
                    aria-label={`Play ${vibe.label} Vibe`}
                    title={`Play ${vibe.label} Vibe`}
                  >
                    <Play size={14} />
                  </button>
                </article>
              );
            })}
          </div>
        </section>
      ) : null}

      {feed && feed.recentlyAdded.length > 0 ? (
        <section className="home-section" aria-label="Recently Added">
          <div className="home-section-header">
            <h2>Recently Added</h2>
            <button type="button" className="home-section-link" onClick={onOpenLibrary}>
              <span>Browse Library</span>
            </button>
          </div>
          <div className="home-shelf-row">
            {feed.recentlyAdded.map((album) => (
              <HomeAlbumShelfCard
                key={`added:${album.album}`}
                album={album}
                isBusy={home.busyKey === `album:${album.album}`}
                isOnline={isOnline}
                onOpen={() => onOpenAlbum(album.album, album.artist)}
                onPlay={() => void home.playAlbum(album)}
              />
            ))}
          </div>
        </section>
      ) : null}

      {feed && feed.rediscover.length > 0 ? (
        <section className="home-section" aria-label="Rediscover">
          <div className="home-section-header">
            <div>
              <h2>Rediscover</h2>
              <p className="home-section-sub">Liked tracks you haven&apos;t played in 30+ days</p>
            </div>
            <button
              type="button"
              className="home-section-link"
              onClick={() => {
                const first = feed.rediscover[0];
                if (first) {
                  player.playTrackFromList(first, feed.rediscover, {
                    kind: "library",
                    label: "Rediscover",
                  });
                }
              }}
            >
              <Play size={13} />
              <span>Play All</span>
            </button>
          </div>
          <HomeCompactTrackGrid
            tracks={feed.rediscover.slice(0, 8)}
            contextSource={{ kind: "library", label: "Rediscover" }}
            activeTrackId={activeTrackId}
            isPlaying={player.isPlaying}
            onPlayTrack={player.playTrackFromList}
            onTogglePlayPause={player.togglePlayPause}
            onOpenArtist={onOpenArtist}
          />
        </section>
      ) : null}

      {feed && feed.unheardGems.length > 0 ? (
        <section className="home-section" aria-label="Unheard Gems">
          <div className="home-section-header">
            <div>
              <h2>Unheard Gems</h2>
              <p className="home-section-sub">
                Tracks in your library waiting for their first spin
              </p>
            </div>
            <button
              type="button"
              className="home-section-link"
              onClick={() => {
                const first = feed.unheardGems[0];
                if (first) {
                  player.playTrackFromList(first, feed.unheardGems, {
                    kind: "library",
                    label: "Unheard Gems",
                  });
                }
              }}
            >
              <Play size={13} />
              <span>Play All</span>
            </button>
          </div>
          <HomeCompactTrackGrid
            tracks={feed.unheardGems.slice(0, 8)}
            contextSource={{ kind: "library", label: "Unheard Gems" }}
            activeTrackId={activeTrackId}
            isPlaying={player.isPlaying}
            onPlayTrack={player.playTrackFromList}
            onTogglePlayPause={player.togglePlayPause}
            onOpenArtist={onOpenArtist}
          />
        </section>
      ) : null}
    </div>
  );
}
