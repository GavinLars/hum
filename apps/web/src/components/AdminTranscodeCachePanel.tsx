import type { TranscodePrewarmStatus } from "@hum/domain";
import { HardDrive, Play, RefreshCw, Square } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { defaultApiClient } from "../api/client";

export interface AdminTranscodeCachePanelProps {
  readonly isOnline: boolean;
}

const POLL_INTERVAL_MS = 1500;

function formatCacheBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb.toFixed(1)} KB`;
  }
  const mb = kb / 1024;
  if (mb < 1024) {
    return `${mb.toFixed(1)} MB`;
  }
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

function getStateLabel(status: TranscodePrewarmStatus): string {
  switch (status.state) {
    case "running":
      return "Pre-Warming";
    case "completed":
      return status.remainingTracks === 0 ? "Ready" : "Completed";
    case "cancelled":
      return "Cancelled";
    case "idle":
      return status.totalTracks > 0 && status.remainingTracks === 0 ? "Ready" : "Idle";
  }
}

export function AdminTranscodeCachePanel({
  isOnline,
}: AdminTranscodeCachePanelProps): React.JSX.Element {
  const [status, setStatus] = useState<TranscodePrewarmStatus | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isMutating, setIsMutating] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadStatus = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      if (!isOnline) {
        return;
      }
      setIsLoading(true);
      try {
        const nextStatus = await defaultApiClient.getTranscodeCacheStatus("high", signal);
        if (!signal?.aborted) {
          setStatus(nextStatus);
          setErrorMessage(null);
        }
      } catch (err: unknown) {
        if (!signal?.aborted) {
          setErrorMessage(
            err instanceof Error ? err.message : "Could not load Transcode Cache status.",
          );
        }
      } finally {
        if (!signal?.aborted) {
          setIsLoading(false);
        }
      }
    },
    [isOnline],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadStatus(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadStatus]);

  const isRunning = status?.state === "running";

  useEffect(() => {
    if (!isOnline || !isRunning) {
      return;
    }
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      void defaultApiClient
        .getTranscodeCacheStatus("high", controller.signal)
        .then((nextStatus) => {
          if (!controller.signal.aborted) {
            setStatus(nextStatus);
          }
        })
        .catch(() => {
          // Transient polling errors will retry on the next tick.
        });
    }, POLL_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
      controller.abort();
    };
  }, [isOnline, isRunning]);

  const handleStart = async (): Promise<void> => {
    if (!isOnline || isMutating) {
      return;
    }
    setIsMutating(true);
    setErrorMessage(null);
    try {
      const nextStatus = await defaultApiClient.startTranscodeCachePrewarm({ quality: "high" });
      setStatus(nextStatus);
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : "Could not start Transcode Cache pre-warm.",
      );
    } finally {
      setIsMutating(false);
    }
  };

  const handleCancel = async (): Promise<void> => {
    if (!isOnline || isMutating) {
      return;
    }
    setIsMutating(true);
    setErrorMessage(null);
    try {
      const nextStatus = await defaultApiClient.cancelTranscodeCachePrewarm();
      setStatus(nextStatus);
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : "Could not cancel Transcode Cache pre-warm.",
      );
    } finally {
      setIsMutating(false);
    }
  };

  const progressPercent =
    status && status.totalTracks > 0
      ? Math.min(100, Math.round((status.cachedTracks / status.totalTracks) * 100))
      : status
        ? 100
        : 0;

  return (
    <section className="settings-group" aria-label="Transcode Cache">
      <div className="settings-group-header">
        <div className="settings-group-title">
          <HardDrive size={16} />
          <h2>Transcode Cache</h2>
          {status ? (
            <span
              className={`offline-pill ${
                status.state === "running" || status.remainingTracks === 0
                  ? "offline-pill--ready"
                  : "offline-pill--cached"
              }`}
            >
              {getStateLabel(status)}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className="btn-secondary btn-xs"
          disabled={!isOnline || isLoading}
          onClick={() => void loadStatus()}
        >
          <RefreshCw size={12} className={isLoading ? "spin" : ""} />
          <span>Refresh</span>
        </button>
      </div>

      <div className="settings-card-list">
        <div className="settings-row settings-row--column">
          <div className="settings-row-top-split">
            <div className="settings-row-copy">
              <div className="settings-row-title">Full-Library Stream Cache</div>
              <div className="settings-row-sub">
                Pre-warm high-quality mobile streams across your library so playback starts
                instantly with full scrubbing. Background workers pause automatically during active
                playback.
              </div>
            </div>

            <div className="settings-row-control settings-row-control--wrap">
              {isRunning ? (
                <button
                  type="button"
                  className="btn-secondary btn-xs"
                  disabled={!isOnline || isMutating}
                  onClick={() => void handleCancel()}
                >
                  <Square size={12} />
                  <span>Cancel</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-primary btn-xs"
                  disabled={
                    !isOnline || isMutating || (status !== null && status.remainingTracks === 0)
                  }
                  onClick={() => void handleStart()}
                >
                  <Play size={12} />
                  <span>
                    {status !== null && status.remainingTracks === 0
                      ? "Library Cache Ready"
                      : "Pre-Warm Library Cache"}
                  </span>
                </button>
              )}
            </div>
          </div>

          {status ? (
            <div className="transcode-cache-summary">
              <div className="transcode-cache-metrics">
                <span className="transcode-cache-metric-strong">
                  {status.cachedTracks.toLocaleString()} / {status.totalTracks.toLocaleString()}{" "}
                  tracks cached
                </span>
                <span className="transcode-cache-metric-mono">
                  {formatCacheBytes(status.cacheSizeBytes)} /{" "}
                  {formatCacheBytes(status.maxCacheBytes)}
                </span>
              </div>

              <div className="transcode-cache-progress-track" aria-hidden="true">
                <div
                  className="transcode-cache-progress-fill"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>

              <div className="transcode-cache-footnote">
                <span>
                  {status.remainingTracks === 0
                    ? "All transcode-eligible tracks are cached."
                    : `${status.remainingTracks.toLocaleString()} ${
                        status.remainingTracks === 1 ? "track" : "tracks"
                      } remaining`}
                </span>
                {status.processedInBatch > 0 || status.failedInBatch > 0 ? (
                  <span className="transcode-cache-metric-mono">
                    Batch: {status.processedInBatch.toLocaleString()} warmed
                    {status.failedInBatch > 0
                      ? ` · ${status.failedInBatch.toLocaleString()} failed`
                      : ""}
                  </span>
                ) : null}
              </div>
            </div>
          ) : isLoading ? (
            <div className="settings-row-sub">Loading cache status…</div>
          ) : null}

          {errorMessage ? (
            <div className="error-banner" role="alert">
              <span>{errorMessage}</span>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
