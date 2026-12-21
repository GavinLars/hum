import type {
  ExplicitTrackReviewItem,
  ExternalCleanReleaseLookupResult,
  FamilyModeReviewFilter,
  Track,
} from "@hum/domain";
import {
  ArrowLeft,
  Check,
  ExternalLink,
  Link2,
  Play,
  ScanSearch,
  Search,
  ShieldCheck,
  Sparkles,
  Unlink,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";
import { useDebouncedValue } from "../hooks/use-debounced-value";
import type { FamilyModeController } from "../hooks/use-family-mode";
import { useEscapeLayer, useFocusTrap } from "../hooks/use-overlay-dialog";
import { TrackArtwork } from "./TrackArtwork";
import { formatDuration } from "./format";

export interface FamilyModeReviewDrawerProps {
  readonly open: boolean;
  readonly apiClient?: HumApiClient | undefined;
  readonly isOnline: boolean;
  readonly familyMode: FamilyModeController;
  readonly activeTrackId: string | null;
  readonly onClose: () => void;
  readonly onPlayTrack: (track: Track, contextTracks: readonly Track[]) => void;
}

const FILTER_TABS: readonly { readonly id: FamilyModeReviewFilter; readonly label: string }[] = [
  { id: "all", label: "All Explicit" },
  { id: "needs_clean", label: "Needs Clean" },
  { id: "cleaned", label: "Clean Ready" },
];

function formatRatingSourceLabel(source: Track["contentRatingSource"]): string {
  switch (source) {
    case "tag":
      return "Tag";
    case "lyrics":
      return "Lyrics";
    case "manual":
      return "Manual";
    default:
      return "Detected";
  }
}

export function FamilyModeReviewDrawer({
  open,
  apiClient = defaultApiClient,
  isOnline,
  familyMode,
  activeTrackId,
  onClose,
  onPlayTrack,
}: FamilyModeReviewDrawerProps): React.JSX.Element | null {
  const [filter, setFilter] = useState<FamilyModeReviewFilter>("all");
  const [searchInput, setSearchInput] = useState("");
  const [items, setItems] = useState<readonly ExplicitTrackReviewItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  // Inline manual track-link picker state
  const [pickerTrackId, setPickerTrackId] = useState<string | null>(null);
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerResults, setPickerResults] = useState<readonly Track[]>([]);
  const [pickerLoading, setPickerLoading] = useState(false);

  // On-demand external clean release check state
  const [lookupByTrackId, setLookupByTrackId] = useState<
    Readonly<Record<string, ExternalCleanReleaseLookupResult>>
  >({});
  const [lookingUpTrackId, setLookingUpTrackId] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const debouncedSearch = useDebouncedValue(searchInput, 200);
  const debouncedPickerQuery = useDebouncedValue(pickerQuery, 200);

  useEscapeLayer(open, onClose);
  useFocusTrap(dialogRef, open);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshNonce intentionally reloads review items after mutations.
  useEffect(() => {
    if (!open || !isOnline) {
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    setIsLoading(true);
    setErrorMessage(null);

    void apiClient
      .getFamilyModeReview(
        {
          filter,
          q: debouncedSearch.trim().length > 0 ? debouncedSearch.trim() : undefined,
          limit: 200,
        },
        controller.signal,
      )
      .then((res) => {
        if (cancelled) {
          return;
        }
        setItems(res.items);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || cancelled) {
          return;
        }
        setErrorMessage(err instanceof Error ? err.message : "Failed to load explicit tracks");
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
  }, [apiClient, debouncedSearch, filter, isOnline, open, refreshNonce]);

  useEffect(() => {
    if (!open || !isOnline || pickerTrackId === null) {
      setPickerResults([]);
      return;
    }
    const trimmed = debouncedPickerQuery.trim();
    if (trimmed.length === 0) {
      setPickerResults([]);
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    setPickerLoading(true);

    void apiClient
      .listTracks({ q: trimmed, limit: 12, familyMode: false }, controller.signal)
      .then((page) => {
        if (cancelled) {
          return;
        }
        setPickerResults(
          page.items.filter((t) => t.id !== pickerTrackId && t.contentRating !== "explicit"),
        );
      })
      .catch(() => {
        if (!cancelled) {
          setPickerResults([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setPickerLoading(false);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [apiClient, debouncedPickerQuery, isOnline, open, pickerTrackId]);

  const reloadReview = useCallback((): void => {
    setRefreshNonce((prev) => prev + 1);
  }, []);

  const handleLinkTrack = useCallback(
    async (explicitTrackId: string, linkedTrackId: string): Promise<void> => {
      const updated = await familyMode.linkCleanVariant(explicitTrackId, {
        kind: "linked_track",
        linkedTrackId,
      });
      if (updated) {
        setPickerTrackId(null);
        setPickerQuery("");
        reloadReview();
      }
    },
    [familyMode, reloadReview],
  );

  const handleUnlink = useCallback(
    async (trackId: string): Promise<void> => {
      const updated = await familyMode.unlinkCleanVariant(trackId);
      if (updated) {
        reloadReview();
      }
    },
    [familyMode, reloadReview],
  );

  const handleMarkClean = useCallback(
    async (trackId: string): Promise<void> => {
      const updated = await familyMode.setTrackContentRating(trackId, "clean");
      if (updated) {
        reloadReview();
      }
    },
    [familyMode, reloadReview],
  );

  const handleScanLyrics = useCallback(async (): Promise<void> => {
    const result = await familyMode.scanLyrics();
    if (result) {
      reloadReview();
    }
  }, [familyMode, reloadReview]);

  const handleCheckCleanRelease = useCallback(
    async (trackId: string): Promise<void> => {
      if (!isOnline) {
        return;
      }
      setLookingUpTrackId(trackId);
      try {
        const result = await apiClient.lookupTrackCleanReleases(trackId);
        setLookupByTrackId((prev) => ({ ...prev, [trackId]: result }));
      } catch (err: unknown) {
        setErrorMessage(
          err instanceof Error ? err.message : "Could not check for official clean releases",
        );
      } finally {
        setLookingUpTrackId(null);
      }
    },
    [apiClient, isOnline],
  );

  if (!open) {
    return null;
  }

  const contextTracks = items.map((item) => item.track);

  return (
    <div className="drawer-backdrop">
      <button
        type="button"
        className="drawer-scrim-button"
        aria-label="Close Manage Explicit and Clean Tracks drawer"
        onClick={onClose}
      />
      <dialog
        ref={dialogRef}
        open
        className="drawer-panel family-review-drawer"
        aria-modal="true"
        aria-label="Manage Explicit and Clean Tracks"
      >
        <div className="drawer-header family-review-header">
          <div className="family-review-header-top">
            <button
              type="button"
              className="btn-secondary btn-xs family-review-back-btn"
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
              aria-label="Close Manage Explicit and Clean Tracks"
            >
              <X size={18} />
            </button>
          </div>

          <div className="family-review-heading">
            <div className="family-review-title-row">
              <h2 className="drawer-title">
                <ShieldCheck size={17} />
                <span>Manage Explicit &amp; Clean Tracks</span>
              </h2>
              <label className="settings-switch family-review-toggle">
                <input
                  type="checkbox"
                  checked={familyMode.enabled}
                  disabled={!isOnline || familyMode.isUpdating}
                  onChange={(event) => void familyMode.setEnabled(event.target.checked)}
                />
                <span>{familyMode.enabled ? "Family Mode On" : "Off"}</span>
              </label>
            </div>
            <p className="drawer-subtitle">
              When Family Mode is active, explicit tracks with a clean version swap seamlessly
              during playback and downloads; un-cleaned explicit tracks stay hidden and skipped.
            </p>
            <div className="family-review-summary-row">
              <div className="family-review-pills">
                <span className="family-pill family-pill--explicit">
                  {familyMode.explicitTrackCount.toLocaleString()} explicit
                </span>
                <span className="family-pill family-pill--clean">
                  {familyMode.cleanedTrackCount.toLocaleString()} clean ready
                </span>
                <span className="family-pill family-pill--pending">
                  {familyMode.uncleanedExplicitTrackCount.toLocaleString()} need clean
                </span>
              </div>
              <button
                type="button"
                className="btn-secondary btn-xs"
                disabled={!isOnline || familyMode.isScanningLyrics}
                onClick={() => void handleScanLyrics()}
              >
                <ScanSearch size={13} />
                <span>
                  {familyMode.isScanningLyrics ? "Scanning Lyrics…" : "Scan Lyrics for Explicit"}
                </span>
              </button>
            </div>
            {familyMode.lastScanResult ? (
              <p className="family-review-scan-note">
                Scanned {familyMode.lastScanResult.scannedCount.toLocaleString()} tracks with lyrics
                · Marked {familyMode.lastScanResult.markedExplicitCount.toLocaleString()} explicit ·{" "}
                {familyMode.lastScanResult.markedCleanCount.toLocaleString()} clean
              </p>
            ) : null}
          </div>
        </div>

        <div className="family-review-controls">
          <div className="segmented-control" role="tablist" aria-label="Filter explicit tracks">
            {FILTER_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={filter === tab.id}
                className={`segmented-tab ${filter === tab.id ? "segmented-tab--active" : ""}`}
                onClick={() => setFilter(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="search-box family-review-search-box">
            <Search size={15} className="search-icon" />
            <input
              type="search"
              className="search-input"
              placeholder="Filter explicit tracks…"
              aria-label="Filter explicit tracks"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
            />
            {searchInput.length > 0 ? (
              <button
                type="button"
                className="icon-btn search-clear-btn"
                onClick={() => setSearchInput("")}
                aria-label="Clear explicit tracks filter"
              >
                <X size={14} />
              </button>
            ) : null}
          </div>
        </div>

        <div className="drawer-body family-review-body">
          {!isOnline ? (
            <div className="track-list-empty">
              <p className="empty-title">Offline</p>
              <p className="empty-subtitle">
                Reconnect to manage explicit tracks and clean versions.
              </p>
            </div>
          ) : errorMessage || familyMode.errorMessage ? (
            <div className="error-banner" role="alert">
              <span>{errorMessage ?? familyMode.errorMessage}</span>
            </div>
          ) : isLoading ? (
            <div className="track-list-empty" aria-live="polite">
              <div className="pulse-orb" />
              <p>Loading explicit tracks…</p>
            </div>
          ) : items.length === 0 ? (
            <div className="track-list-empty">
              <p className="empty-title">
                {filter === "needs_clean"
                  ? "Every explicit track has a clean version"
                  : filter === "cleaned"
                    ? "No clean versions linked yet"
                    : "No explicit tracks detected"}
              </p>
              <p className="empty-subtitle">
                {filter === "all"
                  ? "Run Scan Lyrics for Explicit above or mark any track manually from its metadata editor."
                  : "Switch filters above to see other tracks."}
              </p>
            </div>
          ) : (
            <div className="family-review-list">
              {items.map((item) => {
                const { track, cleanVariant, linkedTrack, suggestedCleanTrack } = item;
                const isActive = activeTrackId === track.id;
                const isPickerOpen = pickerTrackId === track.id;
                const lookup = lookupByTrackId[track.id];
                const isLookingUp = lookingUpTrackId === track.id;

                return (
                  <div
                    key={track.id}
                    className={`family-review-card ${isActive ? "family-review-card--active" : ""}`}
                  >
                    <div className="family-review-card-top">
                      <button
                        type="button"
                        className="live-review-play-btn"
                        aria-label={`Play ${track.metadata.title}`}
                        onClick={() => onPlayTrack(track, contextTracks)}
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

                      <div className="family-review-meta">
                        <div className="family-review-track-line">
                          <span className="family-review-title" title={track.metadata.title}>
                            {track.metadata.title}
                          </span>
                          <span className="content-rating-explicit-badge content-rating-explicit-badge--compact">
                            E
                          </span>
                          <span className="family-source-pill">
                            {formatRatingSourceLabel(track.contentRatingSource)}
                          </span>
                        </div>
                        <span className="family-review-sub">
                          {track.metadata.artist ?? "Unknown Artist"}
                          {track.metadata.album ? ` · ${track.metadata.album}` : ""}
                          {` · ${formatDuration(track.durationSeconds)}`}
                        </span>
                      </div>
                    </div>

                    {cleanVariant ? (
                      <div className="family-variant-status-bar">
                        <span className="family-pill family-pill--clean">
                          <Check size={12} />
                          <span>
                            {cleanVariant.kind === "linked_track"
                              ? `Linked: ${linkedTrack?.metadata.title ?? "Clean Track"}`
                              : "Stem-Cleaned Audio Ready"}
                          </span>
                        </span>
                        <button
                          type="button"
                          className="btn-ghost btn-xs"
                          disabled={familyMode.isUpdating}
                          onClick={() => void handleUnlink(track.id)}
                        >
                          <Unlink size={12} />
                          <span>Remove</span>
                        </button>
                      </div>
                    ) : (
                      <div className="family-review-actions">
                        {suggestedCleanTrack ? (
                          <button
                            type="button"
                            className="btn-primary btn-xs"
                            disabled={familyMode.isUpdating}
                            onClick={() => void handleLinkTrack(track.id, suggestedCleanTrack.id)}
                          >
                            <Sparkles size={12} />
                            <span>Pair “{suggestedCleanTrack.metadata.title}”</span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="btn-secondary btn-xs"
                          disabled={familyMode.isUpdating}
                          onClick={() => {
                            if (isPickerOpen) {
                              setPickerTrackId(null);
                              setPickerQuery("");
                            } else {
                              setPickerTrackId(track.id);
                              setPickerQuery(track.metadata.title);
                            }
                          }}
                        >
                          <Link2 size={12} />
                          <span>{isPickerOpen ? "Close Picker" : "Link Owned Track"}</span>
                        </button>
                        <button
                          type="button"
                          className="btn-secondary btn-xs"
                          disabled={isLookingUp}
                          onClick={() => void handleCheckCleanRelease(track.id)}
                        >
                          <Search size={12} />
                          <span>{isLookingUp ? "Checking…" : "Check Official Clean"}</span>
                        </button>
                        <button
                          type="button"
                          className="btn-ghost btn-xs"
                          disabled={familyMode.isUpdating}
                          onClick={() => void handleMarkClean(track.id)}
                        >
                          <Check size={12} />
                          <span>Mark Clean</span>
                        </button>
                      </div>
                    )}

                    {isPickerOpen ? (
                      <div className="family-link-picker">
                        <input
                          type="search"
                          className="text-input family-link-picker-input"
                          placeholder="Search owned library for clean version…"
                          aria-label="Search owned library for clean version"
                          value={pickerQuery}
                          onChange={(event) => setPickerQuery(event.target.value)}
                        />
                        {pickerLoading ? (
                          <p className="family-link-picker-hint">Searching library…</p>
                        ) : pickerResults.length === 0 ? (
                          <p className="family-link-picker-hint">
                            No matching non-explicit tracks found.
                          </p>
                        ) : (
                          <ul className="family-link-picker-results">
                            {pickerResults.map((candidate) => (
                              <li key={candidate.id} className="family-link-picker-item">
                                <div className="family-link-picker-meta">
                                  <span className="family-link-picker-title">
                                    {candidate.metadata.title}
                                  </span>
                                  <span className="family-link-picker-sub">
                                    {candidate.metadata.artist ?? "Unknown Artist"}
                                    {candidate.metadata.album
                                      ? ` · ${candidate.metadata.album}`
                                      : ""}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  className="btn-primary btn-xs"
                                  disabled={familyMode.isUpdating}
                                  onClick={() => void handleLinkTrack(track.id, candidate.id)}
                                >
                                  Link
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    ) : null}

                    {lookup ? (
                      <div className="family-release-lookup">
                        {lookup.found ? (
                          <>
                            <div className="family-release-lookup-head">
                              Official clean release available ({lookup.source})
                            </div>
                            <ul className="family-release-lookup-list">
                              {lookup.candidates.slice(0, 3).map((candidate, idx) => (
                                <li
                                  key={`${candidate.title}-${idx}`}
                                  className="family-release-lookup-item"
                                >
                                  <span>
                                    <strong>{candidate.title}</strong>
                                    {candidate.album ? ` · ${candidate.album}` : ""}
                                    {candidate.releaseYear ? ` (${candidate.releaseYear})` : ""}
                                  </span>
                                  {candidate.storeUrl ? (
                                    <a
                                      href={candidate.storeUrl}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="family-release-link"
                                    >
                                      <span>View</span>
                                      <ExternalLink size={11} />
                                    </a>
                                  ) : null}
                                </li>
                              ))}
                            </ul>
                          </>
                        ) : (
                          <div className="family-release-lookup-empty">
                            No official clean release found online.
                          </div>
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </dialog>
    </div>
  );
}
