import type { LibraryRoot, ScanRun } from "@hum/domain";
import { AlertTriangle, CheckCircle2, RefreshCw } from "lucide-react";
import { formatTimestamp } from "./format";

export interface LibraryFoldersScanHistorySectionProps {
  readonly scanRuns: readonly ScanRun[];
  readonly rootsById: ReadonlyMap<string, LibraryRoot>;
}

function formatScanRunRoots(run: ScanRun, rootsById: ReadonlyMap<string, LibraryRoot>): string {
  const labels = run.libraryRootIds.map((id) => rootsById.get(id)?.name ?? id);
  return labels.join(", ");
}

export function LibraryFoldersScanHistorySection({
  scanRuns,
  rootsById,
}: LibraryFoldersScanHistorySectionProps): React.JSX.Element {
  return (
    <section className="offline-section" aria-label="Recent Scan Runs">
      <div className="offline-section-header">
        <h2>Recent Scan Runs</h2>
        <span className="track-count-pill">{scanRuns.length}</span>
      </div>

      {scanRuns.length === 0 ? (
        <div className="offline-empty-box">
          <p className="empty-title">No Scan Runs recorded yet</p>
          <p className="empty-subtitle">
            Trigger Scan All or Rescan on a Library Root above to record scan counts here.
          </p>
        </div>
      ) : (
        <div className="folders-scan-list">
          {scanRuns.map((run) => (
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
  );
}
