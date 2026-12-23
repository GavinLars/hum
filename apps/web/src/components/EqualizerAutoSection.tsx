import { LOUDNESS_TARGET_LUFS, type Track } from "@hum/domain";
import { Loader2, Sparkles, Volume2, Wand2 } from "lucide-react";
import type { EqualizerController } from "../hooks/use-equalizer";

export interface EqualizerAutoSectionProps {
  readonly eq: EqualizerController;
  readonly currentTrack: Track | null;
  readonly canSyncToServer: boolean;
  readonly isAdmin?: boolean | undefined;
  readonly hasManualTrackOverride: boolean;
}

function formatSignedDb(value: number): string {
  const normalized = Object.is(value, -0) ? 0 : value;
  const fixed = Number.isInteger(normalized) ? `${normalized}` : normalized.toFixed(1);
  return normalized > 0 ? `+${fixed} dB` : `${fixed} dB`;
}

function formatLufs(value: number): string {
  const normalized = Object.is(value, -0) ? 0 : value;
  return `${normalized.toFixed(1)} LUFS`;
}

export function EqualizerAutoSection({
  eq,
  currentTrack,
  canSyncToServer,
  isAdmin = false,
  hasManualTrackOverride,
}: EqualizerAutoSectionProps): React.JSX.Element {
  const analysis = eq.currentTrackAnalysis;
  const batchStatus = eq.libraryAnalysisStatus;
  const isAutoEqActiveForTrack =
    eq.enabled &&
    currentTrack !== null &&
    eq.autoEqEnabled &&
    !hasManualTrackOverride &&
    analysis !== null;
  const isBatchRunning = batchStatus?.state === "running";

  const totalTracks = batchStatus?.totalTracks ?? 0;
  const analyzedTracks = batchStatus?.analyzedTracks ?? 0;
  const unanalyzedTracks = batchStatus?.unanalyzedTracks ?? 0;
  const progressPct = totalTracks > 0 ? Math.min(100, (analyzedTracks / totalTracks) * 100) : 0;

  return (
    <section className="drawer-section" aria-label="Smart Audio">
      <div className="eq-section-head">
        <div className="drawer-section-label">Smart Audio (Saved Per Device)</div>
        {eq.isAnalyzingCurrentTrack ? (
          <span className="eq-auto-status-pill">
            <Loader2 size={11} className="eq-spin" />
            <span>Analyzing…</span>
          </span>
        ) : isAutoEqActiveForTrack ? (
          <span className="eq-auto-badge" title="Automatic per-track EQ curve active">
            <Sparkles size={11} />
            <span>Auto</span>
          </span>
        ) : null}
      </div>

      <div className={`eq-smart-toggles ${eq.enabled ? "" : "eq-smart-toggles--disabled"}`}>
        <div className="eq-smart-toggle-row">
          <div className="eq-smart-toggle-info">
            <div className="eq-smart-toggle-title">
              <Sparkles size={14} className="eq-smart-toggle-icon" />
              <span>Auto-EQ (Per-Track)</span>
            </div>
            <p className="eq-smart-toggle-desc">
              {hasManualTrackOverride && eq.autoEqEnabled
                ? "Overridden by manual Track Fine-Tune for this track."
                : analysis
                  ? "Subtle ±3.5 dB spectral balance layered with your output mode."
                  : "Automatically balances tone per track as you listen."}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={eq.autoEqEnabled}
            aria-label="Toggle Auto-EQ (Per-Track)"
            disabled={!eq.enabled}
            className={`eq-mini-switch ${eq.autoEqEnabled && eq.enabled ? "eq-mini-switch--on" : ""}`}
            onClick={() => eq.setAutoEqEnabled(!eq.autoEqEnabled)}
          >
            <span className="eq-power-switch-track" aria-hidden="true">
              <span className="eq-power-switch-thumb" />
            </span>
          </button>
        </div>

        <div className="eq-smart-toggle-row">
          <div className="eq-smart-toggle-info">
            <div className="eq-smart-toggle-title">
              <Volume2 size={14} className="eq-smart-toggle-icon" />
              <span>Loudness Normalization</span>
            </div>
            <p className="eq-smart-toggle-desc">
              {analysis
                ? `Measured ${formatLufs(analysis.integratedLufs)} · ${formatSignedDb(analysis.recommendedPreampDb)} toward ${LOUDNESS_TARGET_LUFS} LUFS.`
                : `Targets ${LOUDNESS_TARGET_LUFS} LUFS (±6 dB max) for consistent volume.`}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={eq.loudnessNormalizationEnabled}
            aria-label="Toggle Loudness Normalization"
            disabled={!eq.enabled}
            className={`eq-mini-switch ${eq.loudnessNormalizationEnabled && eq.enabled ? "eq-mini-switch--on" : ""}`}
            onClick={() => eq.setLoudnessNormalizationEnabled(!eq.loudnessNormalizationEnabled)}
          >
            <span className="eq-power-switch-track" aria-hidden="true">
              <span className="eq-power-switch-thumb" />
            </span>
          </button>
        </div>
      </div>

      {canSyncToServer && isAdmin ? (
        <div className="eq-batch-card">
          <div className="eq-batch-row">
            <div className="eq-batch-meta">
              <span className="eq-batch-title">Library Audio Analysis</span>
              <output className="eq-batch-progress-text">
                {batchStatus === null
                  ? "Loading analysis status…"
                  : totalTracks === 0
                    ? "No tracks in library yet."
                    : isBatchRunning
                      ? `Analyzing ${analyzedTracks} / ${totalTracks} tracks…`
                      : unanalyzedTracks === 0
                        ? `All ${totalTracks} tracks analyzed`
                        : `${analyzedTracks} / ${totalTracks} tracks analyzed (${unanalyzedTracks} remaining)`}
              </output>
            </div>
            <button
              type="button"
              className="btn-secondary eq-batch-trigger-btn"
              disabled={
                isBatchRunning ||
                eq.isStartingLibraryAnalysis ||
                (batchStatus !== null && unanalyzedTracks === 0)
              }
              onClick={() => {
                void eq.startLibraryAnalysis();
              }}
            >
              {isBatchRunning || eq.isStartingLibraryAnalysis ? (
                <>
                  <Loader2 size={13} className="eq-spin" />
                  <span>Analyzing…</span>
                </>
              ) : (
                <>
                  <Wand2 size={13} />
                  <span>Analyze Unanalyzed Tracks</span>
                </>
              )}
            </button>
          </div>

          {totalTracks > 0 ? (
            <div className="eq-batch-bar" aria-hidden="true">
              <div className="eq-batch-bar-fill" style={{ width: `${progressPct}%` }} />
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
