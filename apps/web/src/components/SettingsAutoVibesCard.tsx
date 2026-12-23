import {
  type AutoTagVibesResult,
  type AutoTagVibesStatus,
  BUILT_IN_VIBES,
  type VibeId,
} from "@hum/domain";
import { Sparkles } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { defaultApiClient } from "../api/client";
import { VibeIconGlyph } from "./VibeIconGlyph";

export interface SettingsAutoVibesCardProps {
  readonly isOnline: boolean;
  readonly onLibraryChanged?: (() => void) | undefined;
}

function formatAutoTagSummary(result: AutoTagVibesResult): string {
  if (result.updatedTrackCount === 0) {
    return `Checked ${result.evaluatedTrackCount.toLocaleString()} ${
      result.evaluatedTrackCount === 1 ? "track" : "tracks"
    } — all Vibes are already up to date.`;
  }
  const parts: string[] = [
    `Updated ${result.updatedTrackCount.toLocaleString()} ${
      result.updatedTrackCount === 1 ? "track" : "tracks"
    }`,
  ];
  if (result.addedAssignmentCount > 0) {
    parts.push(
      `+${result.addedAssignmentCount.toLocaleString()} Vibe ${
        result.addedAssignmentCount === 1 ? "tag" : "tags"
      }`,
    );
  }
  if (result.removedAssignmentCount > 0) {
    parts.push(`-${result.removedAssignmentCount.toLocaleString()} refreshed`);
  }
  return parts.join(" · ");
}

export function SettingsAutoVibesCard({
  isOnline,
  onLibraryChanged,
}: SettingsAutoVibesCardProps): React.JSX.Element {
  const [status, setStatus] = useState<AutoTagVibesStatus | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [lastResult, setLastResult] = useState<AutoTagVibesResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!isOnline) {
      return;
    }
    const controller = new AbortController();
    setIsLoading(true);
    setErrorMessage(null);
    void defaultApiClient
      .getAutoTagVibesStatus(controller.signal)
      .then((nextStatus) => {
        if (!controller.signal.aborted) {
          setStatus(nextStatus);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setErrorMessage(
          err instanceof Error ? err.message : "Could not load Vibe coverage status.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [isOnline]);

  const handleAutoTagNow = useCallback(async (): Promise<void> => {
    if (!isOnline || isRunning) {
      return;
    }
    setIsRunning(true);
    setErrorMessage(null);
    try {
      const result = await defaultApiClient.autoTagVibes({ onlyUntagged: false });
      setStatus(result.status);
      setLastResult(result);
      if (result.updatedTrackCount > 0) {
        onLibraryChanged?.();
      }
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Could not auto-tag library Vibes.");
    } finally {
      setIsRunning(false);
    }
  }, [isOnline, isRunning, onLibraryChanged]);

  const countByVibe = new Map<VibeId, { readonly total: number; readonly auto: number }>();
  if (status) {
    for (const stat of status.perVibe) {
      countByVibe.set(stat.vibeId, { total: stat.totalCount, auto: stat.autoCount });
    }
  }

  return (
    <div className="settings-row settings-row--column">
      <div className="settings-row-top-split">
        <div className="settings-row-copy">
          <div className="settings-row-title-line">
            <Sparkles size={15} className="settings-inline-icon" />
            <span className="settings-row-title">Auto-Tag Library Vibes</span>
            {status ? (
              <span
                className={`offline-pill ${
                  status.taggedTrackCount > 0 ? "offline-pill--ready" : "offline-pill--cached"
                }`}
              >
                {status.taggedTrackCount.toLocaleString()} / {status.totalTracks.toLocaleString()}{" "}
                tagged
              </span>
            ) : null}
          </div>
          <div className="settings-row-sub">
            Automatically classify tracks across all 7 Vibes using audio features and genres. Manual
            Vibe additions and removals are always preserved.
          </div>
        </div>

        <div className="settings-row-control">
          <button
            type="button"
            className="btn-secondary btn-xs"
            disabled={!isOnline || isRunning}
            onClick={() => void handleAutoTagNow()}
          >
            <Sparkles size={13} />
            <span>{isRunning ? "Auto-Tagging..." : "Auto-Tag Now"}</span>
          </button>
        </div>
      </div>

      {status ? (
        <div className="settings-auto-vibes-grid" aria-label="Vibe coverage breakdown">
          {BUILT_IN_VIBES.map((vibe) => {
            const counts = countByVibe.get(vibe.id);
            const total = counts?.total ?? 0;
            return (
              <div
                key={vibe.id}
                className={`settings-auto-vibes-chip ${
                  total === 0 ? "settings-auto-vibes-chip--empty" : ""
                }`}
              >
                <VibeIconGlyph icon={vibe.icon} size={12} />
                <span className="settings-auto-vibes-label">{vibe.label}</span>
                <span className="settings-auto-vibes-count">{total.toLocaleString()}</span>
              </div>
            );
          })}
        </div>
      ) : isLoading ? (
        <div className="settings-row-sub">Loading Vibe coverage…</div>
      ) : null}

      {lastResult ? (
        <output className="settings-auto-vibes-result">{formatAutoTagSummary(lastResult)}</output>
      ) : null}

      {errorMessage ? (
        <div className="settings-auto-vibes-error" role="alert">
          {errorMessage}
        </div>
      ) : null}
    </div>
  );
}
