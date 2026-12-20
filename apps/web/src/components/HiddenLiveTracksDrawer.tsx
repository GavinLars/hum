import type { Track } from "@hum/domain";
import { ArrowLeft, Heart, MicOff, Play, Search, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";
import { useDebouncedValue } from "../hooks/use-debounced-value";
import { TrackArtwork } from "./TrackArtwork";
import { formatDuration } from "./format";

const PAGE_LIMIT = 50;

export interface HiddenLiveTracksDrawerProps {
  readonly open: boolean;
  readonly apiClient?: HumApiClient | undefined;
  readonly isOnline: boolean;
  readonly hideLiveRecordings: boolean;
  readonly likedLiveTrackCount: number;
  readonly activeTrackId: string | null;
  readonly onClose: () => void;
  readonly onLikeAndKeep: (track: Track) => void;
  readonly onPlayTrack: (track: Track, contextTracks: readonly Track[]) => void;
}

export function HiddenLiveTracksDrawer({
  open,
  apiClient = defaultApiClient,
  isOnline,
  hideLiveRecordings,
  likedLiveTrackCount,
  activeTrackId,
  onClose,
  onLikeAndKeep,
  onPlayTrack,
}: HiddenLiveTracksDrawerProps): React.JSX.Element | null {
  const [searchInput, setSearchInput] = useState("");
  const [tracks, setTracks] = useState<readonly Track[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const debouncedQuery = useDebouncedValue(searchInput, 200);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose, open]);

  useEffect(() => {
    if (!open || !isOnline) {
      return;
    }
    const controller = new AbortController();
    let cancelled = false;

    setIsLoading(true);
    setErrorMessage(null);

    void apiClient
      .listTracks(
        {
          onlyHiddenLive: true,
          q: debouncedQuery.trim().length > 0 ? debouncedQuery.trim() : undefined,
          limit: PAGE_LIMIT,
          sortBy: "artist",
          sortDirection: "asc",
        },
        controller.signal,
      )
      .then((page) => {
        if (cancelled) {
          return;
        }
        setTracks(page.items);
        setTotalCount(page.totalCount);
        setNextCursor(page.nextCursor);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || cancelled) {
          return;
        }
        setErrorMessage(err instanceof Error ? err.message : "Failed to load hidden live tracks");
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [apiClient, debouncedQuery, isOnline, open]);

  const handleLoadMore = useCallback(async (): Promise<void> => {
    if (!nextCursor || isLoadingMore || !isOnline) {
      return;
    }
    setIsLoadingMore(true);
    try {
      const page = await apiClient.listTracks({
        onlyHiddenLive: true,
        q: debouncedQuery.trim().length > 0 ? debouncedQuery.trim() : undefined,
        limit: PAGE_LIMIT,
        cursor: nextCursor,
        sortBy: "artist",
        sortDirection: "asc",
      });
      setTracks((prev) => [...prev, ...page.items]);
      setTotalCount(page.totalCount);
      setNextCursor(page.nextCursor);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to load more live tracks");
    } finally {
      setIsLoadingMore(false);
    }
  }, [apiClient, debouncedQuery, isLoadingMore, isOnline, nextCursor]);

  const handleKeepTrack = useCallback(
    (track: Track): void => {
      onLikeAndKeep(track);
      setTracks((prev) => prev.filter((item) => item.id !== track.id));
      setTotalCount((prev) => Math.max(0, prev - 1));
    },
    [onLikeAndKeep],
  );

  if (!open) {
    return null;
  }

  return (
    <div className="drawer-backdrop">
      <button
        type="button"
        className="drawer-scrim-button"
        aria-label="Close Review Hidden Live Tracks drawer"
        onClick={onClose}
      />
      <dialog
        open
        className="drawer-panel live-review-drawer"
        aria-modal="true"
        aria-label="Review Hidden Live Tracks"
      >
        <div className="drawer-header live-review-header">
          <div className="live-review-header-top">
            <button
              type="button"
              className="btn-secondary btn-xs live-review-back-btn"
              onClick={onClose}
              aria-label="Back"
            >
              <ArrowLeft size={14} />
              <span>Back</span>
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              aria-label="Close Review Hidden Live Tracks"
            >
              <X size={18} />
            </button>
          </div>
          <div className="live-review-heading">
            <h2 className="drawer-title">
              <MicOff size={16} />
              <span>Review Hidden Live Tracks</span>
            </h2>
            <p className="drawer-subtitle">
              {hideLiveRecordings
                ? "These live recordings are hidden across Library, Albums, Artists, Smart Playlists, and Vibes. Tap Like (Keep) on any exception to keep it visible."
                : "Hide Live Recordings is currently off. Tap Like (Keep) on any live track you always want visible when you turn the filter on."}
            </p>
            <div className="live-review-pills">
              <span className="track-count-pill">
                {totalCount.toLocaleString()} {totalCount === 1 ? "live track" : "live tracks"}
              </span>
              {likedLiveTrackCount > 0 ? (
                <span className="live-kept-pill">
                  <Heart size={11} fill="currentColor" />
                  <span>{likedLiveTrackCount.toLocaleString()} liked kept</span>
                </span>
              ) : null}
            </div>
          </div>
        </div>

        <div className="live-review-search-wrap">
          <div className="search-box live-review-search-box">
            <Search size={15} className="search-icon" />
            <input
              type="search"
              className="search-input"
              placeholder="Filter hidden live tracks…"
              aria-label="Filter hidden live tracks"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
            />
            {searchInput.length > 0 ? (
              <button
                type="button"
                className="icon-btn search-clear-btn"
                onClick={() => setSearchInput("")}
                aria-label="Clear live tracks filter"
              >
                <X size={14} />
              </button>
            ) : null}
          </div>
        </div>

        <div className="drawer-body live-review-body">
          {!isOnline ? (
            <div className="track-list-empty">
              <p className="empty-title">Offline</p>
              <p className="empty-subtitle">Reconnect to review hidden live tracks.</p>
            </div>
          ) : errorMessage ? (
            <div className="error-banner" role="alert">
              <span>{errorMessage}</span>
            </div>
          ) : isLoading ? (
            <div className="track-list-empty" aria-live="polite">
              <div className="pulse-orb" />
              <p>Loading live recordings…</p>
            </div>
          ) : tracks.length === 0 ? (
            <div className="track-list-empty">
              <p className="empty-title">
                {debouncedQuery.trim().length > 0
                  ? "No hidden live tracks match your search"
                  : "No hidden live tracks"}
              </p>
              <p className="empty-subtitle">
                {debouncedQuery.trim().length > 0
                  ? "Try clearing the filter above."
                  : "All detected live recordings are already liked or none were found."}
              </p>
            </div>
          ) : (
            <div className="live-review-list">
              {tracks.map((track) => {
                const isActive = activeTrackId === track.id;
                return (
                  <div
                    key={track.id}
                    className={`live-review-row ${isActive ? "live-review-row--active" : ""}`}
                  >
                    <button
                      type="button"
                      className="live-review-play-btn"
                      aria-label={`Play ${track.metadata.title}`}
                      onClick={() => onPlayTrack(track, tracks)}
                    >
                      <TrackArtwork
                        artworkHash={track.artworkHash}
                        title={track.metadata.title}
                        variant="row"
                      />
                      <span className="live-review-play-overlay" aria-hidden="true">
                        <Play size={13} fill="currentColor" />
                      </span>
                    </button>

                    <div className="live-review-meta">
                      <span className="live-review-title" title={track.metadata.title}>
                        {track.metadata.title}
                      </span>
                      <span className="live-review-sub">
                        {track.metadata.artist ?? "Unknown Artist"}
                        {track.metadata.album ? ` · ${track.metadata.album}` : ""}
                        {` · ${formatDuration(track.durationSeconds)}`}
                      </span>
                    </div>

                    <button
                      type="button"
                      className="btn-secondary btn-xs live-keep-btn"
                      aria-label={`Like and keep ${track.metadata.title}`}
                      onClick={() => handleKeepTrack(track)}
                    >
                      <Heart size={13} />
                      <span>Like (Keep)</span>
                    </button>
                  </div>
                );
              })}

              {nextCursor ? (
                <div className="browse-load-more">
                  <button
                    type="button"
                    className="btn-secondary btn-xs"
                    disabled={isLoadingMore}
                    onClick={() => void handleLoadMore()}
                  >
                    {isLoadingMore ? "Loading more…" : "Load more live tracks"}
                  </button>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </dialog>
    </div>
  );
}
