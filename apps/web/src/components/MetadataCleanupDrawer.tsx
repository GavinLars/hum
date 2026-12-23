import type { MetadataCleanupBatch, MetadataCleanupItem, MetadataCleanupPlan } from "@hum/domain";
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  History,
  RefreshCw,
  Sparkles,
  Type,
  Undo2,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";
import { useEscapeLayer, useFocusTrap } from "../hooks/use-overlay-dialog";

type CleanupTabId = "artist_alias" | "title_cleanup" | "year_normalization" | "custom_merge";

export interface MetadataCleanupDrawerProps {
  readonly open: boolean;
  readonly isOnline: boolean;
  readonly apiClient?: HumApiClient | undefined;
  readonly onClose: () => void;
  readonly onMetadataChanged?: (() => void) | undefined;
}

const CLEANUP_TABS: readonly {
  readonly id: CleanupTabId;
  readonly label: string;
}[] = [
  { id: "artist_alias", label: "Artist Aliases" },
  { id: "title_cleanup", label: "Title Clutter" },
  { id: "year_normalization", label: "Release Years" },
  { id: "custom_merge", label: "Custom Artist Merge" },
];

function formatAppliedTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function MetadataCleanupDrawer({
  open,
  isOnline,
  apiClient = defaultApiClient,
  onClose,
  onMetadataChanged,
}: MetadataCleanupDrawerProps): React.JSX.Element | null {
  const [activeTab, setActiveTab] = useState<CleanupTabId>("artist_alias");
  const [plan, setPlan] = useState<MetadataCleanupPlan | null>(null);
  const [history, setHistory] = useState<readonly MetadataCleanupBatch[]>([]);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [isLoading, setIsLoading] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [undoingBatchId, setUndoingBatchId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  // Custom artist merge form state
  const [sourceArtist, setSourceArtist] = useState("");
  const [targetArtist, setTargetArtist] = useState("");

  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEscapeLayer(open, onClose);
  useFocusTrap(dialogRef, open);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshNonce intentionally reloads plan & history after mutations.
  useEffect(() => {
    if (!open || !isOnline) {
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    setIsLoading(true);
    setErrorMessage(null);

    void Promise.all([
      apiClient.getMetadataCleanupPlan(controller.signal),
      apiClient.listMetadataCleanupHistory(20, controller.signal),
    ])
      .then(([nextPlan, nextHistory]) => {
        if (cancelled) {
          return;
        }
        setPlan(nextPlan);
        setHistory(nextHistory);
        // Prune any selected IDs that are no longer in the refreshed plan
        const validIds = new Set<string>([
          ...nextPlan.artistAliases.map((i) => i.id),
          ...nextPlan.titleCleanup.map((i) => i.id),
          ...nextPlan.yearNormalization.map((i) => i.id),
        ]);
        setSelectedIds((prev) => {
          const filtered = new Set<string>();
          for (const id of prev) {
            if (validIds.has(id)) {
              filtered.add(id);
            }
          }
          return filtered;
        });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || cancelled) {
          return;
        }
        setErrorMessage(err instanceof Error ? err.message : "Failed to load cleanup plan");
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
  }, [open, isOnline, apiClient, refreshNonce]);

  const activeItems = useMemo<readonly MetadataCleanupItem[]>(() => {
    if (!plan) {
      return [];
    }
    switch (activeTab) {
      case "artist_alias":
        return plan.artistAliases;
      case "title_cleanup":
        return plan.titleCleanup;
      case "year_normalization":
        return plan.yearNormalization;
      case "custom_merge":
        return [];
    }
  }, [plan, activeTab]);

  const selectedSummary = useMemo(() => {
    if (!plan || selectedIds.size === 0) {
      return { itemCount: 0, trackCount: 0 };
    }
    const allItems = [...plan.artistAliases, ...plan.titleCleanup, ...plan.yearNormalization];
    const uniqueTrackIds = new Set<string>();
    let itemCount = 0;
    for (const item of allItems) {
      if (selectedIds.has(item.id)) {
        itemCount += 1;
        for (const change of item.changes) {
          uniqueTrackIds.add(change.trackId);
        }
      }
    }
    return { itemCount, trackCount: uniqueTrackIds.size };
  }, [plan, selectedIds]);

  const activeTabSelectedCount = useMemo(() => {
    let count = 0;
    for (const item of activeItems) {
      if (selectedIds.has(item.id)) {
        count += 1;
      }
    }
    return count;
  }, [activeItems, selectedIds]);

  const allActiveSelected = activeItems.length > 0 && activeTabSelectedCount === activeItems.length;

  const toggleItem = useCallback((itemId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) {
        next.delete(itemId);
      } else {
        next.add(itemId);
      }
      return next;
    });
  }, []);

  const toggleSelectAllActive = useCallback(() => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allActiveSelected) {
        for (const item of activeItems) {
          next.delete(item.id);
        }
      } else {
        for (const item of activeItems) {
          next.add(item.id);
        }
      }
      return next;
    });
  }, [activeItems, allActiveSelected]);

  const handleApplySelected = useCallback(async () => {
    if (selectedIds.size === 0 || isApplying) {
      return;
    }
    setIsApplying(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await apiClient.applyMetadataCleanup({
        itemIds: [...selectedIds],
      });
      if (res.updatedTrackCount === 0) {
        setStatusMessage("No track metadata needed updating.");
      } else {
        setStatusMessage(
          `Updated ${res.updatedTrackCount.toLocaleString()} ${
            res.updatedTrackCount === 1 ? "track" : "tracks"
          }. You can undo this batch below at any time.`,
        );
        onMetadataChanged?.();
      }
      setSelectedIds(new Set());
      setRefreshNonce((n) => n + 1);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to apply cleanup changes");
    } finally {
      setIsApplying(false);
    }
  }, [apiClient, isApplying, onMetadataChanged, selectedIds]);

  const handleApplyCustomMerge = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const trimmedSource = sourceArtist.trim();
      const trimmedTarget = targetArtist.trim();
      if (trimmedSource.length === 0 || trimmedTarget.length === 0) {
        setErrorMessage("Enter both a source artist name and a target artist name.");
        return;
      }
      if (trimmedSource === trimmedTarget) {
        setErrorMessage("Source artist and target artist must be different.");
        return;
      }
      setIsApplying(true);
      setErrorMessage(null);
      setStatusMessage(null);
      try {
        const res = await apiClient.applyMetadataCleanup({
          customArtistMerge: {
            sourceArtist: trimmedSource,
            targetArtist: trimmedTarget,
          },
        });
        if (res.updatedTrackCount === 0) {
          setStatusMessage(`No tracks matched exact artist "${trimmedSource}".`);
        } else {
          setStatusMessage(
            `Merged "${trimmedSource}" into "${trimmedTarget}" across ${res.updatedTrackCount.toLocaleString()} ${
              res.updatedTrackCount === 1 ? "track" : "tracks"
            }.`,
          );
          setSourceArtist("");
          setTargetArtist("");
          onMetadataChanged?.();
        }
        setRefreshNonce((n) => n + 1);
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to merge artist");
      } finally {
        setIsApplying(false);
      }
    },
    [apiClient, onMetadataChanged, sourceArtist, targetArtist],
  );

  const handleUndoBatch = useCallback(
    async (batchId: string) => {
      if (undoingBatchId !== null) {
        return;
      }
      setUndoingBatchId(batchId);
      setErrorMessage(null);
      setStatusMessage(null);
      try {
        const res = await apiClient.undoMetadataCleanupBatch(batchId);
        setStatusMessage(
          `Restored ${res.restoredTrackCount.toLocaleString()} ${
            res.restoredTrackCount === 1 ? "track" : "tracks"
          } from "${res.summary}".`,
        );
        onMetadataChanged?.();
        setRefreshNonce((n) => n + 1);
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to undo cleanup batch");
      } finally {
        setUndoingBatchId(null);
      }
    },
    [apiClient, onMetadataChanged, undoingBatchId],
  );

  if (!open) {
    return null;
  }

  const tabCount = (id: CleanupTabId): number | null => {
    if (!plan) {
      return null;
    }
    switch (id) {
      case "artist_alias":
        return plan.artistAliases.length;
      case "title_cleanup":
        return plan.titleCleanup.length;
      case "year_normalization":
        return plan.yearNormalization.length;
      case "custom_merge":
        return null;
    }
  };

  return (
    <div className="drawer-backdrop">
      <button
        type="button"
        className="drawer-scrim-button"
        aria-label="Close Metadata Cleanup drawer"
        onClick={onClose}
      />
      <dialog
        ref={dialogRef}
        open
        className="drawer-panel metadata-cleanup-drawer"
        aria-modal="true"
        aria-label="Metadata Cleanup"
      >
        <div className="drawer-header metadata-cleanup-header">
          <div className="metadata-cleanup-header-top">
            <button
              type="button"
              className="btn-secondary btn-xs metadata-cleanup-back-btn"
              onClick={onClose}
              aria-label="Back"
            >
              <ArrowLeft size={14} />
              <span>Back</span>
            </button>
            <div className="metadata-cleanup-header-actions">
              <button
                type="button"
                className="btn-secondary btn-xs"
                disabled={!isOnline || isLoading}
                onClick={() => setRefreshNonce((n) => n + 1)}
              >
                <RefreshCw size={13} />
                <span>Rescan</span>
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={onClose}
                aria-label="Close Metadata Cleanup"
              >
                <X size={18} />
              </button>
            </div>
          </div>

          <div className="metadata-cleanup-heading">
            <h2 className="drawer-title">
              <Sparkles size={17} />
              <span>Metadata Cleanup</span>
            </h2>
            <p className="drawer-subtitle">
              Preview and apply non-destructive fixes to artist names, track titles, and album
              release years. Original audio files on disk are never modified.
            </p>
            {plan ? (
              <div className="metadata-cleanup-summary-pills">
                <span className="cleanup-pill">
                  <Users size={12} />
                  <span>{plan.artistAliases.length} artist aliases</span>
                </span>
                <span className="cleanup-pill">
                  <Type size={12} />
                  <span>{plan.titleCleanup.length} title fixes</span>
                </span>
                <span className="cleanup-pill">
                  <Calendar size={12} />
                  <span>{plan.yearNormalization.length} album years</span>
                </span>
              </div>
            ) : null}
          </div>
        </div>

        <div className="metadata-cleanup-controls">
          <div
            className="segmented-control metadata-cleanup-tabs"
            role="tablist"
            aria-label="Metadata cleanup categories"
          >
            {CLEANUP_TABS.map((tab) => {
              const count = tabCount(tab.id);
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.id}
                  className={`segmented-tab ${activeTab === tab.id ? "segmented-tab--active" : ""}`}
                  onClick={() => setActiveTab(tab.id)}
                >
                  <span>{tab.label}</span>
                  {count !== null ? <span className="cleanup-tab-badge">{count}</span> : null}
                </button>
              );
            })}
          </div>
        </div>

        {errorMessage ? (
          <div className="metadata-cleanup-banner metadata-cleanup-banner--error" role="alert">
            {errorMessage}
          </div>
        ) : null}

        {statusMessage ? (
          <output className="metadata-cleanup-banner metadata-cleanup-banner--ok">
            {statusMessage}
          </output>
        ) : null}

        <div className="metadata-cleanup-body">
          {!isOnline ? (
            <div className="metadata-cleanup-empty">
              Connect to your library server to preview and apply metadata cleanup.
            </div>
          ) : activeTab === "custom_merge" ? (
            <form className="cleanup-custom-form" onSubmit={(e) => void handleApplyCustomMerge(e)}>
              <div className="cleanup-custom-copy">
                <h3>Merge Any Artist Name</h3>
                <p>
                  Replace an exact artist or album artist spelling across all matching tracks in
                  your library. Every merge can be undone in one click.
                </p>
              </div>
              <label className="cleanup-field">
                <span>Source Artist (exact name to replace)</span>
                <input
                  type="text"
                  className="text-input"
                  value={sourceArtist}
                  onChange={(e) => setSourceArtist(e.target.value)}
                  placeholder="e.g. The Black Eyed Peas"
                  disabled={isApplying}
                  required
                />
              </label>
              <label className="cleanup-field">
                <span>Target Artist (canonical name to keep)</span>
                <input
                  type="text"
                  className="text-input"
                  value={targetArtist}
                  onChange={(e) => setTargetArtist(e.target.value)}
                  placeholder="e.g. Black Eyed Peas"
                  disabled={isApplying}
                  required
                />
              </label>
              <div className="cleanup-custom-actions">
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={
                    isApplying ||
                    sourceArtist.trim().length === 0 ||
                    targetArtist.trim().length === 0 ||
                    sourceArtist.trim() === targetArtist.trim()
                  }
                >
                  <Check size={15} />
                  <span>{isApplying ? "Merging…" : "Merge Artist"}</span>
                </button>
              </div>
            </form>
          ) : isLoading && !plan ? (
            <div className="metadata-cleanup-empty">Analyzing your library metadata…</div>
          ) : activeItems.length === 0 ? (
            <div className="metadata-cleanup-empty">
              Your library looks clean in this category — no suggested fixes found.
            </div>
          ) : (
            <>
              <div className="cleanup-selection-bar">
                <label className="cleanup-select-all">
                  <input
                    type="checkbox"
                    checked={allActiveSelected}
                    onChange={toggleSelectAllActive}
                  />
                  <span>
                    {allActiveSelected
                      ? `Deselect all (${activeItems.length})`
                      : `Select all (${activeItems.length})`}
                  </span>
                </label>
                <span className="cleanup-dryrun-counter">
                  {selectedSummary.itemCount > 0
                    ? `${selectedSummary.itemCount} selected · ${selectedSummary.trackCount} ${
                        selectedSummary.trackCount === 1 ? "track" : "tracks"
                      } will update`
                    : "Select items to preview batch count"}
                </span>
              </div>

              <ul className="cleanup-item-list">
                {activeItems.map((item) => {
                  const isChecked = selectedIds.has(item.id);
                  return (
                    <li
                      key={item.id}
                      className={`cleanup-item-row ${isChecked ? "cleanup-item-row--selected" : ""}`}
                    >
                      <label className="cleanup-item-label">
                        <input
                          type="checkbox"
                          className="cleanup-item-checkbox"
                          checked={isChecked}
                          onChange={() => toggleItem(item.id)}
                        />
                        <div className="cleanup-item-content">
                          <div className="cleanup-item-diff">
                            <span className="cleanup-diff-before">{item.beforeLabel}</span>
                            <ArrowRight size={13} className="cleanup-diff-arrow" />
                            <span className="cleanup-diff-after">{item.afterLabel}</span>
                          </div>
                          <div className="cleanup-item-meta">
                            <span>{item.reason}</span>
                            <span className="cleanup-track-badge">
                              {item.affectedTrackCount}{" "}
                              {item.affectedTrackCount === 1 ? "track" : "tracks"}
                            </span>
                          </div>
                        </div>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </>
          )}

          {history.length > 0 ? (
            <section className="cleanup-history-section" aria-label="Recent cleanup batches">
              <div className="cleanup-history-header">
                <History size={14} />
                <h3>Recent Batches (Undo)</h3>
              </div>
              <ul className="cleanup-history-list">
                {history.map((batch) => (
                  <li key={batch.id} className="cleanup-history-row">
                    <div className="cleanup-history-copy">
                      <div className="cleanup-history-summary">{batch.summary}</div>
                      <div className="cleanup-history-meta">
                        {formatAppliedTime(batch.appliedAt)} · {batch.affectedTrackCount}{" "}
                        {batch.affectedTrackCount === 1 ? "track" : "tracks"}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn-secondary btn-xs cleanup-undo-btn"
                      disabled={!isOnline || undoingBatchId !== null}
                      onClick={() => void handleUndoBatch(batch.id)}
                    >
                      <Undo2 size={13} />
                      <span>{undoingBatchId === batch.id ? "Undoing…" : "Undo"}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>

        {activeTab !== "custom_merge" ? (
          <div className="metadata-cleanup-footer">
            <span className="metadata-cleanup-footer-count">
              {selectedSummary.itemCount > 0
                ? `${selectedSummary.itemCount} ${
                    selectedSummary.itemCount === 1 ? "change" : "changes"
                  } (${selectedSummary.trackCount} ${
                    selectedSummary.trackCount === 1 ? "track" : "tracks"
                  })`
                : "No changes selected"}
            </span>
            <button
              type="button"
              className="btn-primary"
              disabled={!isOnline || selectedSummary.itemCount === 0 || isApplying}
              onClick={() => void handleApplySelected()}
            >
              <Check size={15} />
              <span>
                {isApplying ? "Applying…" : `Apply Selected (${selectedSummary.itemCount})`}
              </span>
            </button>
          </div>
        ) : null}
      </dialog>
    </div>
  );
}
