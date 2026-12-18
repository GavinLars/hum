import {
  type LibraryRoot,
  type LibraryRootKind,
  LibraryRootKindSchema,
  type ScanRun,
} from "@hum/domain";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FolderOpen,
  FolderPlus,
  HardDrive,
  RefreshCw,
  Trash2,
  Upload,
} from "lucide-react";
import { useState } from "react";
import {
  type LibraryRootsController,
  getLatestScanRunForRoot,
  validateLibraryRootDraft,
} from "../hooks/use-library-roots";
import { formatTimestamp } from "./format";

const KIND_LABELS: Readonly<Record<LibraryRootKind, string>> = {
  watched: "Watched (read-only)",
  uploads: "Uploads (app-managed)",
};

export interface LibraryFoldersViewProps {
  readonly controller: LibraryRootsController;
  readonly isOnline: boolean;
}

function formatScanRunRoots(run: ScanRun, rootsById: ReadonlyMap<string, LibraryRoot>): string {
  const labels = run.libraryRootIds.map((id) => rootsById.get(id)?.name ?? id);
  return labels.join(", ");
}

export function LibraryFoldersView({
  controller,
  isOnline,
}: LibraryFoldersViewProps): React.JSX.Element {
  const [nameInput, setNameInput] = useState("");
  const [pathInput, setPathInput] = useState("");
  const [kindInput, setKindInput] = useState<LibraryRootKind>("watched");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const isScanningAny = controller.scanningTarget !== null;
  const isScanningAll = controller.scanningTarget?.scope === "all";

  const rootsById = new Map<string, LibraryRoot>(
    controller.libraryRoots.map((root) => [root.id, root]),
  );

  const watchedCount = controller.libraryRoots.filter((r) => r.kind === "watched").length;
  const uploadsCount = controller.libraryRoots.filter((r) => r.kind === "uploads").length;
  const latestScanRun = controller.scanRuns[0] ?? null;

  const handleAddSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const validation = validateLibraryRootDraft({
      name: nameInput,
      path: pathInput,
      kind: kindInput,
    });
    if (!validation.ok) {
      setValidationError(validation.message);
      return;
    }

    setValidationError(null);
    try {
      await controller.createRoot(validation.value);
      setNameInput("");
      setPathInput("");
      setKindInput("watched");
    } catch {
      // Controller already exposes errorMessage.
    }
  };

  const handleConfirmDelete = async (rootId: string): Promise<void> => {
    try {
      await controller.deleteRoot(rootId);
      setConfirmDeleteId(null);
    } catch {
      // Controller already exposes errorMessage.
    }
  };

  return (
    <div className="panel-scroll">
      <div className="offline-summary-grid">
        <div className="offline-stat-card">
          <div className="offline-stat-label">
            <FolderOpen size={14} />
            <span>Registered Roots</span>
          </div>
          <div className="offline-stat-value">{controller.libraryRoots.length}</div>
          <div className="offline-stat-sub">
            {watchedCount} watched · {uploadsCount} uploads
          </div>
        </div>

        <div className="offline-stat-card">
          <div className="offline-stat-label">
            <Clock size={14} />
            <span>Latest Scan Run</span>
          </div>
          <div className="offline-stat-value">
            {isScanningAny
              ? "Scanning…"
              : latestScanRun
                ? latestScanRun.status === "completed"
                  ? "Completed"
                  : latestScanRun.status === "running"
                    ? "Running"
                    : "Failed"
                : "No scans yet"}
          </div>
          <div className="offline-stat-sub">
            {latestScanRun
              ? `${formatTimestamp(latestScanRun.finishedAt ?? latestScanRun.startedAt)} · +${latestScanRun.addedCount} added, ${latestScanRun.updatedCount} updated, ${latestScanRun.missingCount} missing`
              : "Run a scan to index tracks from your Library Roots."}
          </div>
        </div>

        <div className="offline-stat-card folders-action-card">
          <div className="offline-stat-label">
            <RefreshCw size={14} className={isScanningAny ? "icon-spin" : ""} />
            <span>Library Indexer</span>
          </div>
          <div className="folders-action-buttons">
            <button
              type="button"
              className="btn-primary btn-xs"
              disabled={!isOnline || isScanningAny || controller.libraryRoots.length === 0}
              onClick={() => void controller.scanAll().catch(() => undefined)}
            >
              <RefreshCw size={13} className={isScanningAll ? "icon-spin" : ""} />
              <span>{isScanningAll ? "Scanning All…" : "Scan All"}</span>
            </button>
            <button
              type="button"
              className="btn-secondary btn-xs"
              disabled={!isOnline || controller.isLoading}
              onClick={() => void controller.refresh()}
            >
              Refresh Status
            </button>
          </div>
          <div className="offline-stat-sub">
            Original audio files are read-only and never modified on disk.
          </div>
        </div>
      </div>

      {controller.errorMessage ? (
        <div className="error-banner folders-error-banner" role="alert">
          <span>{controller.errorMessage}</span>
          <button type="button" className="btn-ghost btn-xs" onClick={controller.clearError}>
            Dismiss
          </button>
        </div>
      ) : null}

      <section className="offline-section" aria-label="Registered Library Roots">
        <div className="offline-section-header">
          <h2>Library Roots</h2>
          <span className="track-count-pill">{controller.libraryRoots.length}</span>
        </div>

        {controller.isLoading && controller.libraryRoots.length === 0 ? (
          <div className="offline-empty-box">
            <p className="empty-title">Loading Library Roots…</p>
          </div>
        ) : controller.libraryRoots.length === 0 ? (
          <div className="offline-empty-box">
            <p className="empty-title">No Library Roots registered</p>
            <p className="empty-subtitle">
              Add a watched music folder or uploads directory below to index your audio files.
            </p>
          </div>
        ) : (
          <div className="offline-bundle-list">
            {controller.libraryRoots.map((root) => {
              const isRootScanning =
                isScanningAll ||
                (controller.scanningTarget?.scope === "root" &&
                  controller.scanningTarget.libraryRootId === root.id);
              const isConfirmingDelete = confirmDeleteId === root.id;
              const isDeleting = controller.deletingRootId === root.id;
              const lastRootRun = getLatestScanRunForRoot(controller.scanRuns, root.id);

              return (
                <article key={root.id} className="folders-root-card">
                  <div className="folders-root-row">
                    <div className="folders-root-info">
                      <div className="offline-bundle-title-row">
                        <h3>{root.name}</h3>
                        <span
                          className={`offline-pill ${
                            root.kind === "watched" ? "offline-pill--cached" : "offline-pill--ready"
                          }`}
                        >
                          {root.kind === "watched" ? <HardDrive size={11} /> : <Upload size={11} />}
                          {root.kind}
                        </span>
                      </div>

                      <div className="folders-root-path" title={root.path}>
                        {root.path}
                      </div>

                      <div className="offline-bundle-meta">
                        <span>Added {formatTimestamp(root.createdAt)}</span>
                        {lastRootRun ? (
                          <span>
                            Last scan: +{lastRootRun.addedCount} added, {lastRootRun.updatedCount}{" "}
                            updated, {lastRootRun.missingCount} missing
                            {lastRootRun.errorCount > 0
                              ? `, ${lastRootRun.errorCount} ${lastRootRun.errorCount === 1 ? "error" : "errors"}`
                              : ""}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="offline-bundle-actions">
                      <button
                        type="button"
                        className="btn-secondary btn-xs"
                        disabled={!isOnline || isScanningAny || isDeleting}
                        onClick={() => void controller.scanRoot(root.id).catch(() => undefined)}
                      >
                        <RefreshCw size={13} className={isRootScanning ? "icon-spin" : ""} />
                        <span>{isRootScanning ? "Scanning…" : "Rescan"}</span>
                      </button>
                      <button
                        type="button"
                        className="btn-ghost btn-xs btn-danger-ghost"
                        aria-label={`Remove Library Root ${root.name}`}
                        disabled={!isOnline || isScanningAny || isDeleting}
                        onClick={() =>
                          setConfirmDeleteId((prev) => (prev === root.id ? null : root.id))
                        }
                      >
                        <Trash2 size={13} />
                        <span>Remove</span>
                      </button>
                    </div>
                  </div>

                  {isConfirmingDelete ? (
                    <div
                      className="folders-confirm-bar"
                      role="alertdialog"
                      aria-label={`Confirm removing ${root.name}`}
                    >
                      <div className="folders-confirm-copy">
                        <AlertTriangle size={15} className="folders-confirm-icon" />
                        <span>
                          Remove <strong>{root.name}</strong>? Its indexed Tracks will be removed
                          from SQLite, while your original audio files on disk remain untouched.
                        </span>
                      </div>
                      <div className="folders-confirm-actions">
                        <button
                          type="button"
                          className="btn-ghost btn-xs"
                          disabled={isDeleting}
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="btn-danger btn-xs"
                          disabled={isDeleting}
                          onClick={() => void handleConfirmDelete(root.id)}
                        >
                          {isDeleting ? "Removing…" : "Confirm Remove"}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="offline-section" aria-label="Add Library Root">
        <div className="offline-section-header">
          <h2>Add Library Root</h2>
        </div>

        <form className="folders-add-form" onSubmit={(event) => void handleAddSubmit(event)}>
          <div className="folders-form-grid">
            <label className="folders-field">
              <span className="folders-field-label">Name</span>
              <input
                type="text"
                className="rule-control"
                placeholder="e.g. Desktop Music"
                value={nameInput}
                maxLength={200}
                disabled={!isOnline || controller.isSubmittingRoot}
                onChange={(event) => {
                  setNameInput(event.target.value);
                  if (validationError) {
                    setValidationError(null);
                  }
                }}
              />
            </label>

            <label className="folders-field folders-field--path">
              <span className="folders-field-label">Host Folder Path</span>
              <input
                type="text"
                className="rule-control folders-path-input"
                placeholder="e.g. C:\Users\gavin\Music"
                value={pathInput}
                maxLength={2000}
                disabled={!isOnline || controller.isSubmittingRoot}
                onChange={(event) => {
                  setPathInput(event.target.value);
                  if (validationError) {
                    setValidationError(null);
                  }
                }}
              />
            </label>

            <label className="folders-field">
              <span className="folders-field-label">Kind</span>
              <select
                className="rule-control"
                value={kindInput}
                disabled={!isOnline || controller.isSubmittingRoot}
                onChange={(event) => {
                  const parsed = LibraryRootKindSchema.safeParse(event.target.value);
                  if (parsed.success) {
                    setKindInput(parsed.data);
                  }
                }}
              >
                {LibraryRootKindSchema.options.map((kind) => (
                  <option key={kind} value={kind}>
                    {KIND_LABELS[kind]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {validationError ? (
            <div className="sp-validation-hint" role="alert">
              {validationError}
            </div>
          ) : null}

          <div className="folders-form-footer">
            <span className="folders-form-note">
              Watched folders are indexed read-only; uploads folders store browser-uploaded tracks.
            </span>
            <button
              type="submit"
              className="btn-primary btn-xs"
              disabled={!isOnline || controller.isSubmittingRoot}
            >
              <FolderPlus size={14} />
              <span>{controller.isSubmittingRoot ? "Adding…" : "Add Library Root"}</span>
            </button>
          </div>
        </form>
      </section>

      <section className="offline-section" aria-label="Recent Scan Runs">
        <div className="offline-section-header">
          <h2>Recent Scan Runs</h2>
          <span className="track-count-pill">{controller.scanRuns.length}</span>
        </div>

        {controller.scanRuns.length === 0 ? (
          <div className="offline-empty-box">
            <p className="empty-title">No Scan Runs recorded yet</p>
            <p className="empty-subtitle">
              Trigger Scan All or Rescan on a Library Root above to record scan counts here.
            </p>
          </div>
        ) : (
          <div className="folders-scan-list">
            {controller.scanRuns.map((run) => (
              <article key={run.id} className="folders-scan-card">
                <div className="folders-scan-top">
                  <div className="offline-bundle-title-row">
                    <span
                      className={`offline-pill ${
                        run.status === "completed"
                          ? "offline-pill--ready"
                          : run.status === "failed"
                            ? "offline-pill--error"
                            : "offline-pill--cached"
                      }`}
                    >
                      {run.status === "completed" ? (
                        <CheckCircle2 size={11} />
                      ) : run.status === "failed" ? (
                        <AlertTriangle size={11} />
                      ) : (
                        <RefreshCw size={11} className="icon-spin" />
                      )}
                      {run.status}
                    </span>
                    <span className="folders-scan-roots">{formatScanRunRoots(run, rootsById)}</span>
                  </div>
                  <span className="folders-scan-time">
                    {formatTimestamp(run.finishedAt ?? run.startedAt)}
                  </span>
                </div>

                <div className="folders-scan-counts">
                  <span className="folders-count-chip">
                    <strong>+{run.addedCount}</strong> added
                  </span>
                  <span className="folders-count-chip">
                    <strong>{run.updatedCount}</strong> updated
                  </span>
                  <span className="folders-count-chip">
                    <strong>{run.missingCount}</strong> missing
                  </span>
                  <span
                    className={`folders-count-chip ${
                      run.errorCount > 0 ? "folders-count-chip--error" : ""
                    }`}
                  >
                    <strong>{run.errorCount}</strong> {run.errorCount === 1 ? "error" : "errors"}
                  </span>
                </div>

                {run.errorMessage ? (
                  <div className="folders-scan-error">{run.errorMessage}</div>
                ) : null}
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
