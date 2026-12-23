import {
  type PlaybackContextSource,
  type RecapDailyActivity,
  type RecapRange,
  RecapRangeSchema,
  type Track,
  computeRecapDailyAverage,
} from "@hum/domain";
import { BarChart3, Clock, Disc3, Pause, Play, RefreshCw, Sparkles, WifiOff } from "lucide-react";
import type { RecapController } from "../hooks/use-recap";
import { RecapHistoryPanel } from "./RecapHistoryPanel";
import { TrackArtwork } from "./TrackArtwork";
import { formatListeningTime } from "./format";

export interface RecapViewProps {
  readonly controller: RecapController;
  readonly isOnline: boolean;
  readonly activeTrackId: string | null;
  readonly isPlaying: boolean;
  readonly onPlayTrack: (
    track: Track,
    contextTracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
  readonly onTogglePlayPause: () => void;
  readonly onNavigateToArtist?: ((artistName: string) => void) | undefined;
  readonly onNavigateToAlbum?: ((albumName: string, artist?: string | null) => void) | undefined;
}

const RANGE_LABELS: Readonly<Record<RecapRange, string>> = {
  "7d": "7 Days",
  "30d": "30 Days",
  year: "This Year",
  all: "All Time",
};

const RANGE_SUBTITLES: Readonly<Record<RecapRange, string>> = {
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  year: "Year to date",
  all: "All recorded listening",
};

function formatShortUtcDate(isoDate: string): string {
  const parts = isoDate.split("-");
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    return isoDate;
  }
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

function DailyActivityChart({
  activity,
  range,
}: {
  readonly activity: readonly RecapDailyActivity[];
  readonly range: RecapRange;
}): React.JSX.Element {
  const visibleBars = activity.length > 45 ? activity.slice(-45) : activity;
  const peak = visibleBars.reduce<RecapDailyActivity | null>(
    (best, entry) => (!best || entry.listenedSeconds > best.listenedSeconds ? entry : best),
    null,
  );
  const maxSeconds = Math.max(peak?.listenedSeconds ?? 0, 1);
  const firstLabel = visibleBars[0] ? formatShortUtcDate(visibleBars[0].date) : "";
  const lastLabel = visibleBars[visibleBars.length - 1]
    ? formatShortUtcDate(visibleBars[visibleBars.length - 1]?.date ?? "")
    : "";

  return (
    <section className="recap-section recap-activity-card" aria-label="Daily listening activity">
      <div className="recap-section-head">
        <div>
          <h2 className="recap-section-title">Daily Activity</h2>
          <p className="recap-section-sub">
            {activity.length > 45
              ? `Most recent 45 active days (${RANGE_SUBTITLES[range]})`
              : `Minutes listened per day · ${RANGE_SUBTITLES[range]}`}
          </p>
        </div>
        {peak && peak.listenedSeconds > 0 ? (
          <span className="recap-peak-pill">
            Peak: {formatListeningTime(peak.listenedSeconds)} on {formatShortUtcDate(peak.date)}
          </span>
        ) : null}
      </div>

      {visibleBars.length === 0 ? (
        <div className="recap-chart-empty">
          No daily listening activity recorded in this window.
        </div>
      ) : (
        <>
          <ul className="recap-activity-bars" aria-label="Daily listening bars">
            {visibleBars.map((entry) => {
              const pct =
                entry.listenedSeconds > 0
                  ? Math.max(6, Math.round((entry.listenedSeconds / maxSeconds) * 100))
                  : 3;
              const isPeak = peak !== null && entry.date === peak.date && entry.listenedSeconds > 0;
              const tooltip = `${formatShortUtcDate(entry.date)}: ${formatListeningTime(entry.listenedSeconds)} (${entry.playCount} ${entry.playCount === 1 ? "play" : "plays"})`;
              return (
                <li key={entry.date} className="recap-bar-col" title={tooltip} aria-label={tooltip}>
                  <div
                    className={`recap-bar ${entry.listenedSeconds > 0 ? "recap-bar--active" : ""} ${isPeak ? "recap-bar--peak" : ""}`}
                    style={{ height: `${pct}%` }}
                  />
                </li>
              );
            })}
          </ul>
          <div className="recap-activity-axis" aria-hidden="true">
            <span>{firstLabel}</span>
            <span>{lastLabel}</span>
          </div>
        </>
      )}
    </section>
  );
}

export function RecapView({
  controller,
  isOnline,
  activeTrackId,
  isPlaying,
  onPlayTrack,
  onTogglePlayPause,
  onNavigateToArtist,
  onNavigateToAlbum,
}: RecapViewProps): React.JSX.Element {
  const { recap, range, isLoading, isLaunchingPlayback, errorMessage } = controller;
  const topArtist = recap?.topArtists[0] ?? null;
  const topTrackEntry = recap?.topTracks[0] ?? null;
  const topArtistMaxSeconds = Math.max(topArtist?.totalListenedSeconds ?? 0, 1);
  const topTracksContext = recap ? recap.topTracks.map((entry) => entry.track) : [];

  const dailyAverage = recap ? computeRecapDailyAverage(recap) : null;
  const periodDailyAvgSeconds = dailyAverage?.periodAverageSeconds ?? 0;
  const activeDayAvgSeconds = dailyAverage?.activeDayAverageSeconds ?? 0;
  const dailyAvgTooltip =
    dailyAverage && dailyAverage.periodDays > 0
      ? `${formatListeningTime(periodDailyAvgSeconds)}/day across ${dailyAverage.periodDays} ${dailyAverage.periodDays === 1 ? "day" : "days"}${
          dailyAverage.activeDays > 0 && dailyAverage.activeDays < dailyAverage.periodDays
            ? ` (${formatListeningTime(activeDayAvgSeconds)}/active day across ${dailyAverage.activeDays} active ${dailyAverage.activeDays === 1 ? "day" : "days"})`
            : ""
        }`
      : undefined;

  return (
    <div className="recap-scroll">
      <div className="recap-toolbar">
        <div
          className="segmented-control recap-range-control"
          role="tablist"
          aria-label="Recap time range"
        >
          {RecapRangeSchema.options.map((option) => {
            const isSelected = range === option;
            return (
              <button
                key={option}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className={`segmented-tab ${isSelected ? "segmented-tab--active" : ""}`}
                onClick={() => controller.setRange(option)}
              >
                {RANGE_LABELS[option]}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          className="btn-secondary recap-refresh-btn"
          disabled={!isOnline || isLoading}
          onClick={controller.refresh}
        >
          <RefreshCw size={14} className={isLoading ? "spin" : ""} />
          <span>Refresh</span>
        </button>
      </div>

      {!isOnline ? (
        <div className="empty-state recap-empty">
          <WifiOff size={28} />
          <p className="empty-title">Recap requires a server connection</p>
          <p className="empty-subtitle">
            Listening sessions played offline are queued automatically and will sync into your Recap
            when you reconnect.
          </p>
        </div>
      ) : errorMessage && !recap ? (
        <div className="empty-state recap-empty" role="alert">
          <BarChart3 size={28} />
          <p className="empty-title">Could not load Recap</p>
          <p className="empty-subtitle">{errorMessage}</p>
          <button type="button" className="btn-primary" onClick={controller.refresh}>
            Retry
          </button>
        </div>
      ) : isLoading && !recap ? (
        <div className="recap-loading-grid" aria-busy="true" aria-label="Loading Recap">
          <div className="recap-skeleton-card" />
          <div className="recap-skeleton-card" />
          <div className="recap-skeleton-card" />
          <div className="recap-skeleton-card" />
        </div>
      ) : recap && recap.totalListenedSeconds === 0 ? (
        <div className="recap-content">
          <div className="empty-state recap-empty">
            <Sparkles size={30} />
            <p className="empty-title">No listening stats for {RANGE_LABELS[range]} yet</p>
            <p className="empty-subtitle">
              Press play on a few tracks in your library. Actual listening time is recorded
              automatically as tracks finish or switch.
            </p>
          </div>
          <RecapHistoryPanel controller={controller} isOnline={isOnline} />
        </div>
      ) : recap ? (
        <div className="recap-content">
          {errorMessage ? (
            <div className="error-banner" role="alert">
              <span>{errorMessage}</span>
            </div>
          ) : null}

          <section className="recap-hero-grid" aria-label="Listening summary">
            <article className="recap-stat-card recap-stat-card--accent">
              <div className="recap-stat-label">
                <Clock size={14} />
                <span>Total Listening Time</span>
              </div>
              <div className="recap-stat-value">
                {formatListeningTime(recap.totalListenedSeconds)}
              </div>
              <div className="recap-stat-sub" title={dailyAvgTooltip}>
                {RANGE_SUBTITLES[range]}
                {periodDailyAvgSeconds > 0
                  ? ` · ${formatListeningTime(periodDailyAvgSeconds)}/day avg`
                  : ""}
              </div>
            </article>

            <article className="recap-stat-card">
              <div className="recap-stat-label">
                <Disc3 size={14} />
                <span>Tracks Played</span>
              </div>
              <div className="recap-stat-value">{recap.totalPlays.toLocaleString()}</div>
              <div className="recap-stat-sub">
                {recap.uniqueTracksPlayed.toLocaleString()} unique{" "}
                {recap.uniqueTracksPlayed === 1 ? "track" : "tracks"} ·{" "}
                {recap.uniqueArtistsPlayed.toLocaleString()}{" "}
                {recap.uniqueArtistsPlayed === 1 ? "artist" : "artists"}
              </div>
            </article>

            <article className="recap-stat-card recap-stat-card--spotlight">
              <div className="recap-stat-label">
                <Sparkles size={14} />
                <span>Top Artist</span>
              </div>
              {topArtist ? (
                <div className="recap-spotlight-row">
                  <div className="recap-spotlight-art recap-spotlight-art--round">
                    <TrackArtwork
                      artworkHash={topArtist.artworkHash}
                      title={topArtist.artist}
                      variant="row"
                    />
                  </div>
                  <div className="recap-spotlight-meta">
                    <div className="recap-spotlight-title" title={topArtist.artist}>
                      {onNavigateToArtist ? (
                        <button
                          type="button"
                          className="inline-entity-link inline-entity-link--strong inline-entity-link--ellipsis"
                          onClick={() => onNavigateToArtist(topArtist.artist)}
                        >
                          {topArtist.artist}
                        </button>
                      ) : (
                        topArtist.artist
                      )}
                    </div>
                    <div className="recap-stat-sub">
                      {formatListeningTime(topArtist.totalListenedSeconds)} · {topArtist.playCount}{" "}
                      {topArtist.playCount === 1 ? "play" : "plays"}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="recap-play-pill"
                    disabled={isLaunchingPlayback}
                    aria-label={`Play top artist ${topArtist.artist}`}
                    onClick={() => void controller.playArtist(topArtist.artist)}
                  >
                    <Play size={14} fill="currentColor" />
                  </button>
                </div>
              ) : (
                <div className="recap-stat-sub">No artist data yet</div>
              )}
            </article>

            <article className="recap-stat-card recap-stat-card--spotlight">
              <div className="recap-stat-label">
                <BarChart3 size={14} />
                <span>Top Track</span>
              </div>
              {topTrackEntry ? (
                <div className="recap-spotlight-row">
                  <div className="recap-spotlight-art">
                    <TrackArtwork
                      artworkHash={topTrackEntry.track.artworkHash}
                      title={topTrackEntry.track.metadata.title}
                      variant="row"
                    />
                  </div>
                  <div className="recap-spotlight-meta">
                    <div
                      className="recap-spotlight-title"
                      title={topTrackEntry.track.metadata.title}
                    >
                      {topTrackEntry.track.metadata.title}
                    </div>
                    <div className="recap-stat-sub">
                      {topTrackEntry.track.metadata.artist && onNavigateToArtist ? (
                        <button
                          type="button"
                          className="inline-entity-link"
                          onClick={() => {
                            if (topTrackEntry.track.metadata.artist) {
                              onNavigateToArtist(topTrackEntry.track.metadata.artist);
                            }
                          }}
                        >
                          {topTrackEntry.track.metadata.artist}
                        </button>
                      ) : (
                        (topTrackEntry.track.metadata.artist ?? "Unknown Artist")
                      )}{" "}
                      · {topTrackEntry.playCount} {topTrackEntry.playCount === 1 ? "play" : "plays"}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="recap-play-pill"
                    aria-label={`Play top track ${topTrackEntry.track.metadata.title}`}
                    onClick={() => {
                      if (activeTrackId === topTrackEntry.track.id) {
                        onTogglePlayPause();
                      } else {
                        onPlayTrack(topTrackEntry.track, topTracksContext, {
                          kind: "recap",
                          label: "Top Tracks",
                        });
                      }
                    }}
                  >
                    {activeTrackId === topTrackEntry.track.id && isPlaying ? (
                      <Pause size={14} fill="currentColor" />
                    ) : (
                      <Play size={14} fill="currentColor" />
                    )}
                  </button>
                </div>
              ) : (
                <div className="recap-stat-sub">No track data yet</div>
              )}
            </article>
          </section>

          <DailyActivityChart activity={recap.dailyActivity} range={range} />

          <div className="recap-columns">
            <section className="recap-section recap-panel" aria-label="Top Artists">
              <div className="recap-section-head">
                <div>
                  <h2 className="recap-section-title">Top Artists</h2>
                  <p className="recap-section-sub">Ranked by total listening time</p>
                </div>
              </div>

              {recap.topArtists.length === 0 ? (
                <p className="recap-panel-empty">No artists ranked yet.</p>
              ) : (
                <ol className="recap-artist-list">
                  {recap.topArtists.map((artist, index) => {
                    const widthPct = Math.max(
                      6,
                      Math.round((artist.totalListenedSeconds / topArtistMaxSeconds) * 100),
                    );
                    return (
                      <li key={artist.artist} className="recap-artist-row">
                        <span className="recap-rank">{index + 1}</span>
                        <div className="recap-artist-avatar">
                          <TrackArtwork
                            artworkHash={artist.artworkHash}
                            title={artist.artist}
                            variant="row"
                          />
                        </div>
                        <div className="recap-artist-main">
                          <div className="recap-artist-top">
                            {onNavigateToArtist ? (
                              <button
                                type="button"
                                className="recap-artist-name inline-entity-link inline-entity-link--strong inline-entity-link--ellipsis"
                                title={artist.artist}
                                onClick={() => onNavigateToArtist(artist.artist)}
                              >
                                {artist.artist}
                              </button>
                            ) : (
                              <span className="recap-artist-name" title={artist.artist}>
                                {artist.artist}
                              </span>
                            )}
                            <span className="recap-artist-time">
                              {formatListeningTime(artist.totalListenedSeconds)}
                            </span>
                          </div>
                          <div className="recap-artist-bar-track" aria-hidden="true">
                            <div
                              className="recap-artist-bar-fill"
                              style={{ width: `${widthPct}%` }}
                            />
                          </div>
                          <span className="recap-artist-plays">
                            {artist.playCount} {artist.playCount === 1 ? "play" : "plays"}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="icon-btn recap-row-play-btn"
                          disabled={isLaunchingPlayback}
                          title={`Play ${artist.artist}`}
                          aria-label={`Play ${artist.artist}`}
                          onClick={() => void controller.playArtist(artist.artist)}
                        >
                          <Play size={14} fill="currentColor" />
                        </button>
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>

            <section className="recap-section recap-panel" aria-label="Top Tracks">
              <div className="recap-section-head">
                <div>
                  <h2 className="recap-section-title">Top Tracks</h2>
                  <p className="recap-section-sub">One tap to play from your top rotation</p>
                </div>
              </div>

              {recap.topTracks.length === 0 ? (
                <p className="recap-panel-empty">No tracks ranked yet.</p>
              ) : (
                <ol className="recap-track-list">
                  {recap.topTracks.map((entry, index) => {
                    const isCurrent = activeTrackId === entry.track.id;
                    const isCurrentPlaying = isCurrent && isPlaying;
                    return (
                      <li
                        key={entry.track.id}
                        className={`recap-track-row ${isCurrent ? "recap-track-row--active" : ""}`}
                      >
                        <span className="recap-rank">{index + 1}</span>
                        <TrackArtwork
                          artworkHash={entry.track.artworkHash}
                          title={entry.track.metadata.title}
                          variant="row"
                          isPlaying={isCurrentPlaying}
                        />
                        <div className="recap-track-main">
                          <span className="recap-track-title" title={entry.track.metadata.title}>
                            {entry.track.metadata.title}
                          </span>
                          <span className="recap-track-sub">
                            {entry.track.metadata.artist && onNavigateToArtist ? (
                              <button
                                type="button"
                                className="inline-entity-link"
                                onClick={() => {
                                  if (entry.track.metadata.artist) {
                                    onNavigateToArtist(entry.track.metadata.artist);
                                  }
                                }}
                              >
                                {entry.track.metadata.artist}
                              </button>
                            ) : (
                              (entry.track.metadata.artist ?? "Unknown Artist")
                            )}{" "}
                            · {formatListeningTime(entry.totalListenedSeconds)}
                          </span>
                        </div>
                        <span className="recap-track-plays">
                          {entry.playCount} {entry.playCount === 1 ? "play" : "plays"}
                        </span>
                        <button
                          type="button"
                          className={`icon-btn recap-row-play-btn ${isCurrent ? "recap-row-play-btn--active" : ""}`}
                          title={
                            isCurrentPlaying
                              ? `Pause ${entry.track.metadata.title}`
                              : `Play ${entry.track.metadata.title}`
                          }
                          aria-label={
                            isCurrentPlaying
                              ? `Pause ${entry.track.metadata.title}`
                              : `Play ${entry.track.metadata.title}`
                          }
                          onClick={() => {
                            if (isCurrent) {
                              onTogglePlayPause();
                            } else {
                              onPlayTrack(entry.track, topTracksContext, {
                                kind: "recap",
                                label: "Top Tracks",
                              });
                            }
                          }}
                        >
                          {isCurrentPlaying ? (
                            <Pause size={14} fill="currentColor" />
                          ) : (
                            <Play size={14} fill="currentColor" />
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
          </div>

          {recap.topAlbums.length > 0 ? (
            <section className="recap-section" aria-label="Top Albums">
              <div className="recap-section-head">
                <div>
                  <h2 className="recap-section-title">Top Albums</h2>
                  <p className="recap-section-sub">Most listened releases</p>
                </div>
              </div>

              <div className="recap-album-grid">
                {recap.topAlbums.map((album, index) => (
                  <div key={album.album} className="recap-album-card">
                    <div className="recap-album-art-wrap">
                      {onNavigateToAlbum ? (
                        <button
                          type="button"
                          className="recap-album-art-link"
                          aria-label={`Open album ${album.album}`}
                          onClick={() => onNavigateToAlbum(album.album, album.artist)}
                        >
                          <TrackArtwork
                            artworkHash={album.artworkHash}
                            title={album.album}
                            variant="card"
                          />
                        </button>
                      ) : (
                        <TrackArtwork
                          artworkHash={album.artworkHash}
                          title={album.album}
                          variant="card"
                        />
                      )}
                      <span className="recap-album-rank">#{index + 1}</span>
                      <button
                        type="button"
                        className="recap-album-play-btn"
                        disabled={isLaunchingPlayback}
                        title={`Play album ${album.album}`}
                        aria-label={`Play album ${album.album}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          void controller.playAlbum(album.album);
                        }}
                      >
                        <Play size={16} fill="currentColor" />
                      </button>
                    </div>
                    <div className="recap-album-meta">
                      {onNavigateToAlbum ? (
                        <button
                          type="button"
                          className="recap-album-title inline-entity-link inline-entity-link--strong inline-entity-link--ellipsis"
                          title={album.album}
                          onClick={() => onNavigateToAlbum(album.album, album.artist)}
                        >
                          {album.album}
                        </button>
                      ) : (
                        <span className="recap-album-title" title={album.album}>
                          {album.album}
                        </span>
                      )}
                      {album.artist && onNavigateToArtist ? (
                        <button
                          type="button"
                          className="recap-album-artist inline-entity-link inline-entity-link--ellipsis"
                          title={album.artist}
                          onClick={() => {
                            if (album.artist) {
                              onNavigateToArtist(album.artist);
                            }
                          }}
                        >
                          {album.artist}
                        </button>
                      ) : (
                        <span
                          className="recap-album-artist"
                          title={album.artist ?? "Unknown Artist"}
                        >
                          {album.artist ?? "Unknown Artist"}
                        </span>
                      )}
                      <span className="recap-album-stats">
                        {formatListeningTime(album.totalListenedSeconds)} · {album.playCount}{" "}
                        {album.playCount === 1 ? "play" : "plays"}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          <RecapHistoryPanel controller={controller} isOnline={isOnline} />
        </div>
      ) : null}
    </div>
  );
}
