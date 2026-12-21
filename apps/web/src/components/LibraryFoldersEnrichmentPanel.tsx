import { CheckCircle2, MicOff, RefreshCw, Sparkles } from "lucide-react";
import { useState } from "react";
import type { LibraryRootsController } from "../hooks/use-library-roots";
import type { LibrarySettingsController } from "../hooks/use-library-settings";
import { computeEnrichmentProgressPercent } from "../hooks/use-metadata-enrichment";
import { formatTimestamp } from "./format";

export interface LibraryFoldersEnrichmentPanelProps {
  readonly enrichment: LibraryRootsController["enrichment"];
  readonly isOnline: boolean;
  readonly librarySettings?: LibrarySettingsController | undefined;
  readonly onOpenHiddenLiveDrawer?: (() => void) | undefined;
  readonly showLiveFilter?: boolean | undefined;
}

export function LibraryFoldersEnrichmentPanel({
  enrichment,
  isOnline,
  librarySettings,
  onOpenHiddenLiveDrawer,
  showLiveFilter = true,
}: LibraryFoldersEnrichmentPanelProps): React.JSX.Element {
  const [overwriteGenres, setOverwriteGenres] = useState(false);

  const enrichmentStatus = enrichment.status;
  const isEnrichmentRunning = enrichmentStatus?.state === "running";
  const enrichmentPercent = computeEnrichmentProgressPercent(enrichmentStatus);

  return (
    <>
      {showLiveFilter && librarySettings ? (
        <section className="offline-section" aria-label="Live Recordings Filter">
          <article className="folders-enrich-card">
            <div className="folders-enrich-header">
              <div className="folders-enrich-title-block">
                <div className="offline-bundle-title-row">
                  <h2>
                    <MicOff size={15} className="folders-enrich-icon" />
                    <span>Hide Live Recordings</span>
                  </h2>
                  <span
                    className={`offline-pill ${
                      librarySettings.hideLiveRecordings
                        ? "offline-pill--ready"
                        : "offline-pill--cached"
                    }`}
                  >
                    {librarySettings.hideLiveRecordings ? "Active" : "Off"}
                  </span>
                </div>
                <p className="folders-enrich-copy">
                  {librarySettings.hideLiveRecordings
                    ? `Hiding ${librarySettings.hiddenLiveTrackCount.toLocaleString()} live ${
                        librarySettings.hiddenLiveTrackCount === 1 ? "track" : "tracks"
                      } · Liked live tracks always stay visible${
                        librarySettings.likedLiveTrackCount > 0
                          ? ` (${librarySettings.likedLiveTrackCount.toLocaleString()} kept)`
                          : ""
                      }.`
                    : `${librarySettings.hiddenLiveTrackCount.toLocaleString()} unliked live ${
                        librarySettings.hiddenLiveTrackCount === 1 ? "track" : "tracks"
                      } detected · Syncs across Desktop and iPhone; manual Playlists stay untouched.`}
                </p>
              </div>

              <div className="folders-enrich-actions">
                <label className="folders-enrich-toggle">
                  <input
                    type="checkbox"
                    checked={librarySettings.hideLiveRecordings}
                    disabled={!isOnline || librarySettings.isUpdating}
                    onChange={(event) =>
                      void librarySettings.setHideLiveRecordings(event.target.checked)
                    }
                  />
                  <span>Hide Live Recordings</span>
                </label>

                {onOpenHiddenLiveDrawer ? (
                  <button
                    type="button"
                    className="btn-secondary btn-xs"
                    disabled={!isOnline}
                    onClick={onOpenHiddenLiveDrawer}
                  >
                    <MicOff size={13} />
                    <span>Review Hidden Live Tracks</span>
                  </button>
                ) : null}
              </div>
            </div>

            {librarySettings.errorMessage ? (
              <div className="error-banner" role="alert">
                <span>{librarySettings.errorMessage}</span>
                <button
                  type="button"
                  className="btn-ghost btn-xs"
                  onClick={librarySettings.clearError}
                >
                  Dismiss
                </button>
              </div>
            ) : null}
          </article>
        </section>
      ) : null}

      <section className="offline-section" aria-label="Enrich Years and Genres">
        <article className="folders-enrich-card">
          <div className="folders-enrich-header">
            <div className="folders-enrich-title-block">
              <div className="offline-bundle-title-row">
                <h2>
                  <Sparkles size={15} className="folders-enrich-icon" />
                  <span>Enrich Years &amp; Genres (MusicBrainz)</span>
                </h2>
                {enrichmentStatus && enrichmentStatus.state !== "idle" ? (
                  <span
                    className={`offline-pill ${
                      enrichmentStatus.state === "completed"
                        ? "offline-pill--ready"
                        : "offline-pill--cached"
                    }`}
                  >
                    {enrichmentStatus.state === "running" ? (
                      <RefreshCw size={11} className="icon-spin" />
                    ) : (
                      <CheckCircle2 size={11} />
                    )}
                    {enrichmentStatus.state}
                  </span>
                ) : null}
              </div>
              <p className="folders-enrich-copy">
                Looks up each unique artist &amp; album once via MusicBrainz (1 req / 1.1s) to fix
                original release years and replace generic &ldquo;Music&rdquo; or empty genres in
                your hum library. Original audio files are never modified on disk.
              </p>
            </div>

            <div className="folders-enrich-actions">
              <label className="folders-enrich-toggle">
                <input
                  type="checkbox"
                  checked={overwriteGenres}
                  disabled={!isOnline || isEnrichmentRunning || enrichment.isStarting}
                  onChange={(event) => setOverwriteGenres(event.target.checked)}
                />
                <span>Overwrite existing genres</span>
              </label>

              <button
                type="button"
                className="btn-secondary btn-xs"
                disabled={!isOnline || isEnrichmentRunning || enrichment.isStarting}
                onClick={() =>
                  void enrichment.start({
                    overwrite: overwriteGenres,
                    retryMissed: true,
                  })
                }
              >
                <RefreshCw size={13} className={isEnrichmentRunning ? "icon-spin" : ""} />
                <span>Retry Missed</span>
              </button>

              <button
                type="button"
                className="btn-primary btn-xs"
                disabled={!isOnline || isEnrichmentRunning || enrichment.isStarting}
                onClick={() =>
                  void enrichment.start({
                    overwrite: overwriteGenres,
                  })
                }
              >
                {isEnrichmentRunning || enrichment.isStarting ? (
                  <RefreshCw size={13} className="icon-spin" />
                ) : (
                  <Sparkles size={13} />
                )}
                <span>
                  {isEnrichmentRunning
                    ? "Enriching…"
                    : enrichment.isStarting
                      ? "Starting…"
                      : "Enrich Years & Genres"}
                </span>
              </button>
            </div>
          </div>

          {enrichment.errorMessage ? (
            <div className="error-banner" role="alert">
              <span>{enrichment.errorMessage}</span>
              <button type="button" className="btn-ghost btn-xs" onClick={enrichment.clearError}>
                Dismiss
              </button>
            </div>
          ) : null}

          {enrichmentStatus && enrichmentStatus.state !== "idle" ? (
            <div className="folders-enrich-progress" aria-live="polite">
              <div className="offline-progress-bar" aria-hidden="true">
                <div className="offline-progress-fill" style={{ width: `${enrichmentPercent}%` }} />
              </div>

              <div className="offline-progress-meta">
                <span>
                  {enrichmentStatus.processedAlbums} / {enrichmentStatus.totalAlbums} albums
                  processed ({enrichmentPercent}%)
                </span>
                {enrichmentStatus.finishedAt ? (
                  <span>Finished {formatTimestamp(enrichmentStatus.finishedAt)}</span>
                ) : enrichmentStatus.startedAt ? (
                  <span>Started {formatTimestamp(enrichmentStatus.startedAt)}</span>
                ) : null}
              </div>

              <div className="folders-scan-counts">
                <span className="folders-count-chip">
                  <strong>{enrichmentStatus.enriched}</strong> enriched
                </span>
                <span className="folders-count-chip">
                  <strong>{enrichmentStatus.updatedTracks}</strong>{" "}
                  {enrichmentStatus.updatedTracks === 1 ? "track" : "tracks"} updated
                </span>
                <span className="folders-count-chip">
                  <strong>{enrichmentStatus.stillMissed}</strong> still missed
                </span>
                <span className="folders-count-chip">
                  <strong>{enrichmentStatus.skippedAlbums}</strong> skipped
                </span>
                <span
                  className={`folders-count-chip ${
                    enrichmentStatus.failedAlbums > 0 ? "folders-count-chip--error" : ""
                  }`}
                >
                  <strong>{enrichmentStatus.failedAlbums}</strong> failed
                </span>
              </div>
            </div>
          ) : null}
        </article>
      </section>
    </>
  );
}
