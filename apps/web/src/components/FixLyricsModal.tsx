import type { Lyrics, LyricsCandidate, Track } from "@hum/domain";
import { ArrowLeft, Check, Loader2, RefreshCw, Search, Sparkles, X } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { type HumApiClient, defaultApiClient } from "../api/client";

export interface FixLyricsModalProps {
  readonly open: boolean;
  readonly track: Track;
  readonly currentLyrics: Lyrics | null;
  readonly onSaved: (lyrics: Lyrics) => void;
  readonly onClose: () => void;
  readonly apiClient?: HumApiClient | undefined;
}

type FixLyricsTab = "candidates" | "editor";

function formatDurationSeconds(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return "--:--";
  }
  const whole = Math.round(seconds);
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function formatDurationDelta(
  trackDurationSeconds: number,
  candidateDurationSeconds: number | null,
): { readonly label: string; readonly tone: "good" | "warn" | "bad" } | null {
  if (
    !Number.isFinite(trackDurationSeconds) ||
    trackDurationSeconds <= 0 ||
    candidateDurationSeconds === null ||
    !Number.isFinite(candidateDurationSeconds)
  ) {
    return null;
  }
  const diff = Math.round(candidateDurationSeconds - trackDurationSeconds);
  const abs = Math.abs(diff);
  const label = diff === 0 ? "Exact length" : `${diff > 0 ? "+" : ""}${diff}s`;
  const tone = abs <= 4 ? "good" : abs <= 10 ? "warn" : "bad";
  return { label, tone };
}

function getInitialEditorText(lyrics: Lyrics | null): string {
  if (!lyrics || lyrics.status !== "found") {
    return "";
  }
  return lyrics.syncedLrc ?? lyrics.plainLyrics ?? "";
}

export function FixLyricsModal({
  open,
  track,
  currentLyrics,
  onSaved,
  onClose,
  apiClient = defaultApiClient,
}: FixLyricsModalProps): React.JSX.Element | null {
  const [activeTab, setActiveTab] = useState<FixLyricsTab>("candidates");
  const [queryInput, setQueryInput] = useState<string>("");
  const [candidates, setCandidates] = useState<readonly LyricsCandidate[]>([]);
  const [loadingCandidates, setLoadingCandidates] = useState<boolean>(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [refetching, setRefetching] = useState<boolean>(false);
  const [editorText, setEditorText] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadCandidates = useCallback(
    async (searchQuery?: string, signal?: AbortSignal): Promise<void> => {
      setLoadingCandidates(true);
      setErrorMessage(null);
      try {
        const results = await apiClient.getTrackLyricsCandidates(track.id, searchQuery, signal);
        if (!signal?.aborted) {
          setCandidates(results);
        }
      } catch (err: unknown) {
        if (!signal?.aborted) {
          setErrorMessage(err instanceof Error ? err.message : "Failed to search LRCLIB");
        }
      } finally {
        if (!signal?.aborted) {
          setLoadingCandidates(false);
        }
      }
    },
    [apiClient, track.id],
  );

  useEffect(() => {
    if (!open) {
      return;
    }
    const defaultQuery = [track.metadata.title, track.metadata.artist ?? ""]
      .filter((part) => part.trim().length > 0)
      .join(" ");
    setQueryInput(defaultQuery);
    setEditorText(getInitialEditorText(currentLyrics));
    setErrorMessage(null);
    setActiveTab("candidates");

    const controller = new AbortController();
    void loadCandidates(undefined, controller.signal);
    return () => {
      controller.abort();
    };
  }, [currentLyrics, loadCandidates, open, track.metadata.artist, track.metadata.title]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose, open]);

  if (!open) {
    return null;
  }

  const handleSearchSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void loadCandidates(queryInput.trim() || undefined);
  };

  const handleSelectCandidate = async (candidate: LyricsCandidate): Promise<void> => {
    setSavingId(candidate.id);
    setErrorMessage(null);
    try {
      const saved = await apiClient.saveTrackLyrics(track.id, {
        syncedLrc: candidate.syncedLrc,
        plainLyrics: candidate.plainLyrics,
        source: "manual",
      });
      onSaved(saved);
      onClose();
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to save selected lyrics");
    } finally {
      setSavingId(null);
    }
  };

  const handleAutoRefetch = async (): Promise<void> => {
    setRefetching(true);
    setErrorMessage(null);
    try {
      const refreshed = await apiClient.getTrackLyrics(track.id, undefined, { refresh: true });
      onSaved(refreshed);
      onClose();
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to re-fetch lyrics");
    } finally {
      setRefetching(false);
    }
  };

  const handleSaveEditor = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const trimmed = editorText.trim();
    if (trimmed.length === 0) {
      setErrorMessage("Paste or enter LRC or plain lyrics before saving.");
      return;
    }
    setSavingId("editor");
    setErrorMessage(null);
    try {
      const saved = await apiClient.saveTrackLyrics(track.id, {
        syncedLrc: trimmed,
        plainLyrics: null,
        source: "manual",
      });
      onSaved(saved);
      onClose();
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to save lyrics");
    } finally {
      setSavingId(null);
    }
  };

  const busy = savingId !== null || refetching;

  const modalContent = (
    <dialog
      open
      className="fix-lyrics-backdrop"
      aria-modal="true"
      aria-label="Fix Lyrics"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) {
          onClose();
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="fix-lyrics-modal">
        <header className="fix-lyrics-header">
          <button
            type="button"
            className="btn-secondary fix-lyrics-mobile-back"
            onClick={onClose}
            disabled={busy}
          >
            <ArrowLeft size={16} />
            <span>Back</span>
          </button>
          <div className="fix-lyrics-title-group">
            <h3 className="fix-lyrics-title">Fix Lyrics</h3>
            <p className="fix-lyrics-subtitle">
              {track.metadata.title}
              {track.metadata.artist ? ` · ${track.metadata.artist}` : ""}
              {track.durationSeconds > 0
                ? ` · ${formatDurationSeconds(track.durationSeconds)}`
                : ""}
            </p>
          </div>
          <button
            type="button"
            className="icon-btn fix-lyrics-close-desktop"
            onClick={onClose}
            disabled={busy}
            aria-label="Close Fix Lyrics"
          >
            <X size={18} />
          </button>
        </header>

        <div className="fix-lyrics-tabs" role="tablist" aria-label="Fix Lyrics mode">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "candidates"}
            className={`fix-lyrics-tab ${activeTab === "candidates" ? "fix-lyrics-tab--active" : ""}`}
            onClick={() => setActiveTab("candidates")}
          >
            <Sparkles size={14} />
            <span>Search Matches</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "editor"}
            className={`fix-lyrics-tab ${activeTab === "editor" ? "fix-lyrics-tab--active" : ""}`}
            onClick={() => setActiveTab("editor")}
          >
            <span>Edit / Paste LRC</span>
          </button>
        </div>

        {errorMessage ? (
          <div className="fix-lyrics-error" role="alert">
            {errorMessage}
          </div>
        ) : null}

        {activeTab === "candidates" ? (
          <div className="fix-lyrics-body">
            <form className="fix-lyrics-search-row" onSubmit={handleSearchSubmit}>
              <div className="fix-lyrics-search-field">
                <Search size={15} className="fix-lyrics-search-icon" />
                <input
                  type="search"
                  className="fix-lyrics-input"
                  value={queryInput}
                  onChange={(event) => setQueryInput(event.target.value)}
                  placeholder="Search title, artist, or album on LRCLIB…"
                  aria-label="Search LRCLIB lyrics"
                />
              </div>
              <button
                type="submit"
                className="btn-primary fix-lyrics-search-btn"
                disabled={loadingCandidates || busy}
              >
                {loadingCandidates ? <Loader2 size={14} className="spin" /> : "Search"}
              </button>
              <button
                type="button"
                className="btn-secondary fix-lyrics-refetch-btn"
                onClick={() => void handleAutoRefetch()}
                disabled={busy}
                title="Re-run automatic sidecar and LRCLIB matching"
              >
                <RefreshCw size={14} className={refetching ? "spin" : undefined} />
                <span>Re-fetch</span>
              </button>
            </form>

            <div className="fix-lyrics-candidates">
              {loadingCandidates ? (
                <div className="fix-lyrics-empty">
                  <Loader2 size={20} className="spin" />
                  <span>Searching LRCLIB matches…</span>
                </div>
              ) : candidates.length === 0 ? (
                <div className="fix-lyrics-empty">
                  <span>
                    No LRCLIB matches found for this query. Try editing the search or paste lyrics
                    manually.
                  </span>
                </div>
              ) : (
                candidates.map((candidate) => {
                  const delta = formatDurationDelta(
                    track.durationSeconds,
                    candidate.durationSeconds,
                  );
                  const isSavingThis = savingId === candidate.id;
                  return (
                    <div key={candidate.id} className="fix-lyrics-candidate-card">
                      <div className="fix-lyrics-candidate-main">
                        <div className="fix-lyrics-candidate-top">
                          <span className="fix-lyrics-candidate-title">{candidate.trackName}</span>
                          <span
                            className={`fix-lyrics-badge ${candidate.hasSyncedLyrics ? "fix-lyrics-badge--synced" : "fix-lyrics-badge--plain"}`}
                          >
                            {candidate.hasSyncedLyrics ? "Synced" : "Plain"}
                          </span>
                          {delta ? (
                            <span
                              className={`fix-lyrics-badge fix-lyrics-badge--delta-${delta.tone}`}
                            >
                              {formatDurationSeconds(candidate.durationSeconds)} ({delta.label})
                            </span>
                          ) : candidate.durationSeconds !== null ? (
                            <span className="fix-lyrics-badge fix-lyrics-badge--plain">
                              {formatDurationSeconds(candidate.durationSeconds)}
                            </span>
                          ) : null}
                        </div>
                        <div className="fix-lyrics-candidate-meta">
                          {candidate.artistName}
                          {candidate.albumName ? ` · ${candidate.albumName}` : ""}
                        </div>
                        {candidate.preview ? (
                          <div className="fix-lyrics-candidate-preview">{candidate.preview}</div>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        className="btn-secondary fix-lyrics-use-btn"
                        disabled={busy}
                        onClick={() => void handleSelectCandidate(candidate)}
                      >
                        {isSavingThis ? (
                          <Loader2 size={14} className="spin" />
                        ) : (
                          <>
                            <Check size={14} />
                            <span>Use</span>
                          </>
                        )}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        ) : (
          <form className="fix-lyrics-body fix-lyrics-editor-form" onSubmit={handleSaveEditor}>
            <p className="fix-lyrics-editor-hint">
              Paste time-synced <code>.lrc</code> lines (e.g. <code>[00:12.50] Line text</code>) or
              plain lyrics. Saved lyrics are marked custom and will not be overwritten
              automatically.
            </p>
            <textarea
              className="fix-lyrics-textarea"
              value={editorText}
              onChange={(event) => setEditorText(event.target.value)}
              placeholder="[00:10.00] First synced line&#10;[00:15.25] Second synced line"
              aria-label="LRC or plain lyrics text"
              rows={12}
            />
            <div className="fix-lyrics-editor-actions">
              <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
                Cancel
              </button>
              <button
                type="submit"
                className="btn-primary"
                disabled={busy || editorText.trim().length === 0}
              >
                {savingId === "editor" ? <Loader2 size={14} className="spin" /> : "Save Lyrics"}
              </button>
            </div>
          </form>
        )}
      </div>
    </dialog>
  );

  if (typeof document !== "undefined" && document.body) {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
}
