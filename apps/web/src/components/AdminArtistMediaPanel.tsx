import type { ArtistMedia, ArtistMediaEnrichResult, ArtistSummary } from "@hum/domain";
import { Film, Image, RefreshCw, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { defaultApiClient } from "../api/client";
import { AdminArtistMediaOverrideForm } from "./AdminArtistMediaOverrideForm";

export interface AdminArtistMediaPanelProps {
  readonly isOnline: boolean;
  readonly onMediaUpdated?: (() => void) | undefined;
}

async function loadAllOwnedArtists(signal: AbortSignal): Promise<readonly ArtistSummary[]> {
  const all: ArtistSummary[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const res = await defaultApiClient.listArtists(
      {
        sortBy: "artist",
        sortDirection: "asc",
        limit: 100,
        cursor,
      },
      signal,
    );
    all.push(...res.items);
    if (!res.nextCursor) {
      break;
    }
    cursor = res.nextCursor;
  }
  return all;
}

export function AdminArtistMediaPanel({
  isOnline,
  onMediaUpdated,
}: AdminArtistMediaPanelProps): React.JSX.Element {
  const [artists, setArtists] = useState<readonly ArtistSummary[]>([]);
  const [artistsLoading, setArtistsLoading] = useState(false);
  const [artistFilter, setArtistFilter] = useState("");
  const [selectedArtistName, setSelectedArtistName] = useState<string>("");

  const [selectedMedia, setSelectedMedia] = useState<ArtistMedia | null>(null);
  const [mediaLoading, setMediaLoading] = useState(false);

  const [isEnrichingAll, setIsEnrichingAll] = useState(false);
  const [forceEnrich, setForceEnrich] = useState(false);
  const [enrichResult, setEnrichResult] = useState<ArtistMediaEnrichResult | null>(null);
  const [isEnrichingSingle, setIsEnrichingSingle] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!isOnline) {
      return;
    }
    const controller = new AbortController();
    setArtistsLoading(true);
    void loadAllOwnedArtists(controller.signal)
      .then((loaded) => {
        if (controller.signal.aborted) {
          return;
        }
        setArtists(loaded);
        setSelectedArtistName((prev) => {
          if (prev.length > 0 && loaded.some((a) => a.artist === prev)) {
            return prev;
          }
          return loaded[0]?.artist ?? "";
        });
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setErrorMessage(err instanceof Error ? err.message : "Failed to load artists");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setArtistsLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [isOnline]);

  useEffect(() => {
    if (!isOnline || selectedArtistName.trim().length === 0) {
      setSelectedMedia(null);
      return;
    }
    const controller = new AbortController();
    setMediaLoading(true);
    setErrorMessage(null);
    void defaultApiClient
      .getArtistMedia(selectedArtistName, controller.signal)
      .then((media) => {
        if (!controller.signal.aborted) {
          setSelectedMedia(media);
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setErrorMessage(err instanceof Error ? err.message : "Failed to load artist media");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setMediaLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [isOnline, selectedArtistName]);

  const filteredArtists = useMemo(() => {
    const query = artistFilter.trim().toLowerCase();
    if (query.length === 0) {
      return artists;
    }
    return artists.filter((a) => a.artist.toLowerCase().includes(query));
  }, [artistFilter, artists]);

  const selectedArtistSummary = useMemo(
    () => artists.find((a) => a.artist === selectedArtistName) ?? null,
    [artists, selectedArtistName],
  );

  const handleEnrichAll = async (): Promise<void> => {
    setErrorMessage(null);
    setStatusMessage(null);
    setIsEnrichingAll(true);
    try {
      const result = await defaultApiClient.enrichArtistMedia({ force: forceEnrich });
      setEnrichResult(result);
      setStatusMessage(
        `Enriched ${result.enrichedCount} of ${result.totalArtists} artists (${result.similarLinksUpdated} similar links updated).`,
      );
      if (selectedArtistName.trim().length > 0) {
        const refreshed = await defaultApiClient.getArtistMedia(selectedArtistName);
        setSelectedMedia(refreshed);
      }
      onMediaUpdated?.();
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to enrich artist media");
    } finally {
      setIsEnrichingAll(false);
    }
  };

  const handleEnrichSelected = async (): Promise<void> => {
    if (selectedArtistName.trim().length === 0) {
      return;
    }
    setErrorMessage(null);
    setStatusMessage(null);
    setIsEnrichingSingle(true);
    try {
      const result = await defaultApiClient.enrichArtistMedia({
        artist: selectedArtistName,
        force: true,
      });
      const refreshed = await defaultApiClient.getArtistMedia(selectedArtistName);
      setSelectedMedia(refreshed);
      if (result.skippedManualCount > 0) {
        setStatusMessage(
          `Skipped "${selectedArtistName}" because Manual Override is locked. Uncheck Manual Override to allow auto-enrichment.`,
        );
      } else {
        setStatusMessage(`Refreshed media for ${selectedArtistName}.`);
      }
      onMediaUpdated?.();
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to refresh artist media");
    } finally {
      setIsEnrichingSingle(false);
    }
  };

  const remainingCount = enrichResult
    ? Math.max(
        0,
        enrichResult.totalArtists -
          enrichResult.enrichedCount -
          enrichResult.skippedExistingCount -
          enrichResult.skippedManualCount,
      )
    : null;

  return (
    <section className="settings-group" aria-label="Artist Media Manager">
      <div className="settings-group-header">
        <div className="settings-group-title">
          <Image size={16} />
          <h2>Artist Media</h2>
          {artists.length > 0 ? <span className="track-count-pill">{artists.length}</span> : null}
        </div>
      </div>

      <div className="settings-card-list">
        <div className="settings-row settings-row--column">
          <div className="settings-row-top-split">
            <div className="settings-row-copy">
              <div className="settings-row-title-line">
                <Sparkles size={15} className="settings-inline-icon" />
                <span className="settings-row-title">Library Artist Media Enrichment</span>
              </div>
              <div className="settings-row-sub">
                Fetch high-resolution artist portraits, wide hero banners, concise biographies, and
                similar-artist links across your owned library.
              </div>
            </div>
            <div className="settings-row-control settings-row-control--wrap">
              <button
                type="button"
                className="btn-primary btn-xs"
                disabled={!isOnline || isEnrichingAll || artists.length === 0}
                onClick={() => void handleEnrichAll()}
              >
                <RefreshCw size={13} className={isEnrichingAll ? "spin" : ""} />
                <span>{isEnrichingAll ? "Enriching Library…" : "Enrich Artist Media"}</span>
              </button>
            </div>
          </div>

          <label className="artist-media-checkbox-label">
            <input
              type="checkbox"
              checked={forceEnrich}
              disabled={!isOnline || isEnrichingAll}
              onChange={(event) => setForceEnrich(event.target.checked)}
            />
            <span>Refresh already-enriched artists (manual overrides stay protected)</span>
          </label>

          {isEnrichingAll ? (
            <output className="artist-media-progress-banner" aria-live="polite">
              <RefreshCw size={14} className="spin" />
              <span>
                Enriching {artists.length} library {artists.length === 1 ? "artist" : "artists"}…
                this may take a minute on the first run.
              </span>
            </output>
          ) : null}

          {enrichResult ? (
            <div className="artist-media-stats-strip" aria-label="Enrichment results">
              <span className="offline-pill offline-pill--ready">
                {enrichResult.enrichedCount} enriched
              </span>
              <span className="offline-pill offline-pill--cached">
                {enrichResult.skippedExistingCount + enrichResult.skippedManualCount} kept
              </span>
              {remainingCount !== null ? (
                <span className="offline-pill offline-pill--cached">
                  {remainingCount} remaining
                </span>
              ) : null}
              <span className="offline-pill offline-pill--cached">
                {enrichResult.similarLinksUpdated} similar links
              </span>
              {enrichResult.failedCount > 0 ? (
                <span className="offline-pill">{enrichResult.failedCount} failed</span>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="settings-row settings-row--column">
          <div className="settings-row-copy">
            <div className="settings-row-title-line">
              <Film size={15} className="settings-inline-icon" />
              <span className="settings-row-title">Per-Artist Override</span>
            </div>
            <div className="settings-row-sub">
              Customize an artist&apos;s biography, ambient accent color, portrait, wide hero image,
              wordmark, or muted looping hero video.
            </div>
          </div>

          <div className="artist-media-selector-row">
            <input
              type="search"
              className="rule-control artist-media-filter-input"
              placeholder="Filter artists…"
              aria-label="Filter artists"
              value={artistFilter}
              disabled={!isOnline || artistsLoading}
              onChange={(event) => {
                const nextFilter = event.target.value;
                setArtistFilter(nextFilter);
                const normalized = nextFilter.trim().toLowerCase();
                const nextMatches =
                  normalized.length === 0
                    ? artists
                    : artists.filter((a) => a.artist.toLowerCase().includes(normalized));
                if (
                  nextMatches.length > 0 &&
                  !nextMatches.some((a) => a.artist === selectedArtistName)
                ) {
                  setSelectedArtistName(nextMatches[0]?.artist ?? "");
                }
              }}
            />
            <select
              className="rule-control artist-media-select"
              aria-label="Select artist to customize"
              value={selectedArtistName}
              disabled={!isOnline || artistsLoading || filteredArtists.length === 0}
              onChange={(event) => setSelectedArtistName(event.target.value)}
            >
              {filteredArtists.map((artist) => (
                <option key={artist.artist} value={artist.artist}>
                  {artist.artist} ({artist.trackCount})
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn-secondary btn-xs"
              disabled={!isOnline || isEnrichingSingle || selectedArtistName.trim().length === 0}
              onClick={() => void handleEnrichSelected()}
            >
              <RefreshCw size={13} className={isEnrichingSingle ? "spin" : ""} />
              <span>{isEnrichingSingle ? "Refreshing…" : "Auto-Enrich"}</span>
            </button>
          </div>

          {errorMessage ? (
            <div className="error-banner" role="alert">
              <span>{errorMessage}</span>
            </div>
          ) : null}

          {statusMessage ? (
            <output className="artist-media-status-banner" aria-live="polite">
              <span>{statusMessage}</span>
            </output>
          ) : null}

          {mediaLoading ? (
            <p className="muted-note">Loading artist media…</p>
          ) : selectedMedia ? (
            <AdminArtistMediaOverrideForm
              artistName={selectedArtistName}
              artistSummary={selectedArtistSummary}
              media={selectedMedia}
              isOnline={isOnline}
              onSaved={(updated) => {
                setSelectedMedia(updated);
                onMediaUpdated?.();
              }}
              onStatusMessage={setStatusMessage}
              onErrorMessage={setErrorMessage}
            />
          ) : null}
        </div>
      </div>
    </section>
  );
}
