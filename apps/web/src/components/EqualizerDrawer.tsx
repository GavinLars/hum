import {
  EQ_BAND_DEFINITIONS,
  EQ_MAX_DB,
  EQ_MIN_DB,
  type EqBandKey,
  type EqSettings,
  FLAT_EQ_SETTINGS,
  type ListeningProfile,
  type Track,
  isFlatEq,
} from "@hum/domain";
import {
  AudioLines,
  Car,
  Ear,
  Headphones,
  Minus,
  Monitor,
  Plus,
  RotateCcw,
  Sliders,
  Smartphone,
  Speaker,
  Trash2,
  X,
} from "lucide-react";
import { type CSSProperties, type FormEvent, useEffect, useRef, useState } from "react";
import type { EqualizerController } from "../hooks/use-equalizer";
import { useEscapeLayer, useFocusTrap } from "../hooks/use-overlay-dialog";
import { EqualizerAutoSection } from "./EqualizerAutoSection";

type EditTarget = "profile" | "track";
type SliderStyle = CSSProperties & { "--progress": string };

export interface EqualizerDrawerProps {
  readonly open: boolean;
  readonly eq: EqualizerController;
  readonly currentTrack: Track | null;
  readonly isAuthenticated: boolean;
  readonly isAdmin?: boolean | undefined;
  readonly isOnline: boolean;
  readonly onClose: () => void;
}

function formatDb(value: number): string {
  const normalized = Object.is(value, -0) || Math.abs(value) < 0.05 ? 0 : value;
  const fixed = normalized.toFixed(1);
  return normalized > 0 ? `+${fixed} dB` : `${fixed} dB`;
}

function getSliderProgress(value: number): string {
  const pct = ((value - EQ_MIN_DB) / (EQ_MAX_DB - EQ_MIN_DB)) * 100;
  return `${Math.max(0, Math.min(100, pct))}%`;
}

function renderProfileIcon(profile: ListeningProfile): React.JSX.Element {
  switch (profile.id) {
    case "builtin-flat":
      return <Minus size={14} />;
    case "builtin-car":
      return <Car size={14} />;
    case "builtin-headphones":
      return <Headphones size={14} />;
    case "builtin-airpods":
      return <Ear size={14} />;
    case "builtin-phone-speaker":
      return <Smartphone size={14} />;
    case "builtin-bluetooth-speaker":
      return <Speaker size={14} />;
    case "builtin-desktop":
      return <Monitor size={14} />;
    default:
      return <Sliders size={14} />;
  }
}

function buildCurvePath(settings: EqSettings, width: number, height: number): string {
  const padX = 16;
  const padY = 12;
  const usableW = width - padX * 2;
  const usableH = height - padY * 2;
  const points = EQ_BAND_DEFINITIONS.map((def, idx) => {
    const x = padX + (usableW / (EQ_BAND_DEFINITIONS.length - 1)) * idx;
    const gain = settings.bands[def.key];
    const ratio = (EQ_MAX_DB - gain) / (EQ_MAX_DB - EQ_MIN_DB);
    const y = padY + ratio * usableH;
    return { x, y };
  });

  const first = points[0];
  if (!first) {
    return "";
  }
  let d = `M ${first.x.toFixed(1)} ${first.y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i];
    const p1 = points[i + 1];
    if (!p0 || !p1) {
      continue;
    }
    const midX = (p0.x + p1.x) / 2;
    d += ` C ${midX.toFixed(1)} ${p0.y.toFixed(1)}, ${midX.toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

export function EqualizerDrawer({
  open,
  eq,
  currentTrack,
  isAuthenticated,
  isAdmin = false,
  isOnline,
  onClose,
}: EqualizerDrawerProps): React.JSX.Element | null {
  const [editTarget, setEditTarget] = useState<EditTarget>("profile");
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newProfileName, setNewProfileName] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const flushPendingSaves = eq.flushPendingSaves;
  const refreshLibraryAnalysisStatus = eq.refreshLibraryAnalysisStatus;
  const canSyncToServer = isAuthenticated && isOnline;

  // Refresh library audio analysis status when opening the drawer online (admin only).
  useEffect(() => {
    if (!open || !canSyncToServer || !isAdmin) {
      return;
    }
    void refreshLibraryAnalysisStatus();
  }, [canSyncToServer, isAdmin, open, refreshLibraryAnalysisStatus]);

  // Fall back to Output Profile mode if no track is loaded.
  useEffect(() => {
    if (!currentTrack && editTarget === "track") {
      setEditTarget("profile");
    }
  }, [currentTrack, editTarget]);

  useEscapeLayer(open, () => {
    flushPendingSaves();
    onClose();
  });
  useFocusTrap(dialogRef, open);

  if (!open) {
    return null;
  }

  const hasManualTrackOverride = eq.currentTrackOverride !== null;
  const isAutoEqApplied =
    currentTrack !== null &&
    !hasManualTrackOverride &&
    eq.autoEqEnabled &&
    eq.currentTrackAnalysis !== null;
  const isLoudnessApplied =
    currentTrack !== null && eq.loudnessNormalizationEnabled && eq.currentTrackAnalysis !== null;

  const activeTrackOverrideSettings: EqSettings = eq.currentTrackOverride
    ? {
        bands: eq.currentTrackOverride.bands,
        preampDb: eq.currentTrackOverride.preampDb,
      }
    : isAutoEqApplied && eq.currentTrackAnalysis
      ? {
          bands: eq.currentTrackAnalysis.autoEqBands,
          preampDb: 0,
        }
      : FLAT_EQ_SETTINGS;

  const activeProfileSettings: EqSettings = {
    bands: eq.activeProfile.bands,
    preampDb: eq.activeProfile.preampDb,
  };

  const editedSettings: EqSettings =
    editTarget === "track" && currentTrack ? activeTrackOverrideSettings : activeProfileSettings;

  const hasTrackOverride =
    eq.currentTrackOverride !== null && !isFlatEq(activeTrackOverrideSettings);

  const activeLayerParts: string[] = [eq.activeProfile.name];
  if (hasManualTrackOverride) {
    activeLayerParts.push("Track Fine-Tune");
  } else if (isAutoEqApplied) {
    activeLayerParts.push("Auto-EQ");
  }
  if (isLoudnessApplied) {
    activeLayerParts.push("Loudness");
  }

  const handleClose = (): void => {
    eq.flushPendingSaves();
    onClose();
  };

  const handleBandChange = (bandKey: EqBandKey, nextValue: number): void => {
    const nextSettings: EqSettings = {
      bands: {
        ...editedSettings.bands,
        [bandKey]: nextValue,
      },
      preampDb: editedSettings.preampDb,
    };
    if (editTarget === "track" && currentTrack) {
      eq.updateCurrentTrackOverride(nextSettings);
    } else {
      eq.updateActiveProfileEq(nextSettings);
    }
  };

  const handlePreampChange = (nextValue: number): void => {
    const nextSettings: EqSettings = {
      bands: editedSettings.bands,
      preampDb: nextValue,
    };
    if (editTarget === "track" && currentTrack) {
      eq.updateCurrentTrackOverride(nextSettings);
    } else {
      eq.updateActiveProfileEq(nextSettings);
    }
  };

  const handleCreateProfile = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setCreateError(null);
    const trimmed = newProfileName.trim();
    if (trimmed.length === 0) {
      setCreateError("Profile name is required.");
      return;
    }
    setIsCreating(true);
    try {
      await eq.createCustomProfile(trimmed, activeProfileSettings);
      setNewProfileName("");
      setShowCreateForm(false);
    } catch (err: unknown) {
      setCreateError(err instanceof Error ? err.message : "Failed to create profile");
    } finally {
      setIsCreating(false);
    }
  };

  const curveWidth = 340;
  const curveHeight = 76;
  const profileCurvePath = buildCurvePath(activeProfileSettings, curveWidth, curveHeight);
  const effectiveCurvePath = buildCurvePath(eq.effectiveEq, curveWidth, curveHeight);
  const preampSliderStyle: SliderStyle = {
    "--progress": getSliderProgress(editedSettings.preampDb),
  };

  return (
    <div className="drawer-backdrop eq-drawer-backdrop">
      <button
        type="button"
        className="drawer-scrim"
        aria-label="Close Equalizer drawer"
        onClick={handleClose}
      />
      <dialog
        ref={dialogRef}
        open
        aria-modal="true"
        className="drawer-panel eq-drawer-panel"
        aria-label="EQ & Output Mode"
      >
        <div className="drawer-header eq-drawer-header">
          <div className="eq-header-title-group">
            <div className="eq-title-row">
              <AudioLines size={18} className="eq-title-icon" />
              <h2 className="drawer-title">EQ &amp; Output Mode</h2>
            </div>
            <p className="drawer-subtitle">
              {eq.enabled ? `Active · ${activeLayerParts.join(" + ")}` : "EQ Off · Direct playback"}
            </p>
          </div>
          <div className="eq-header-actions">
            <button
              type="button"
              role="switch"
              aria-checked={eq.enabled}
              aria-label="Toggle Equalizer"
              className={`eq-power-switch ${eq.enabled ? "eq-power-switch--on" : ""}`}
              onClick={() => eq.setEnabled(!eq.enabled)}
            >
              <span className="eq-power-switch-track" aria-hidden="true">
                <span className="eq-power-switch-thumb" />
              </span>
              <span className="eq-power-switch-label">{eq.enabled ? "EQ On" : "EQ Off"}</span>
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={handleClose}
              aria-label="Close Equalizer drawer"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div
          className={`drawer-body eq-drawer-body ${eq.enabled ? "" : "eq-drawer-body--bypassed"}`}
        >
          <div className={`eq-bypass-banner ${eq.enabled ? "eq-bypass-banner--active" : ""}`}>
            <span>
              {eq.enabled
                ? `Live EQ active · ${activeLayerParts.join(" + ")}.`
                : "EQ is off. Audio plays directly with no processing."}
            </span>
          </div>

          {eq.errorMessage ? (
            <div className="eq-error-banner" role="alert">
              <span>{eq.errorMessage}</span>
              <button
                type="button"
                className="icon-btn"
                aria-label="Dismiss equalizer error"
                onClick={eq.clearError}
              >
                <X size={14} />
              </button>
            </div>
          ) : null}

          <EqualizerAutoSection
            eq={eq}
            currentTrack={currentTrack}
            canSyncToServer={canSyncToServer}
            isAdmin={isAdmin}
            hasManualTrackOverride={hasManualTrackOverride}
          />

          <section className="drawer-section" aria-label="Output Mode">
            <div className="eq-section-head">
              <div className="drawer-section-label">Output Mode (Saved Per Device)</div>
              {canSyncToServer ? (
                <button
                  type="button"
                  className="btn-ghost eq-add-profile-btn"
                  onClick={() => {
                    setCreateError(null);
                    setShowCreateForm((prev) => !prev);
                  }}
                >
                  <Plus size={14} />
                  <span>Custom</span>
                </button>
              ) : null}
            </div>

            <div className="eq-profile-grid">
              {eq.profiles.map((profile) => {
                const isSelected = profile.id === eq.activeProfile.id;
                return (
                  <div
                    key={profile.id}
                    className={`eq-profile-chip-wrap ${isSelected ? "eq-profile-chip-wrap--active" : ""}`}
                  >
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      className={`eq-profile-chip ${isSelected ? "eq-profile-chip--active" : ""}`}
                      onClick={() => eq.selectProfile(profile.id)}
                    >
                      {renderProfileIcon(profile)}
                      <span className="eq-profile-chip-name">{profile.name}</span>
                    </button>
                    {!profile.isBuiltIn && canSyncToServer ? (
                      <button
                        type="button"
                        className="eq-profile-delete-btn"
                        aria-label={`Delete custom profile ${profile.name}`}
                        title={`Delete ${profile.name}`}
                        onClick={() => {
                          void eq.deleteCustomProfile(profile.id).catch(() => undefined);
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {showCreateForm ? (
              <form
                className="eq-create-profile-form"
                onSubmit={(event) => void handleCreateProfile(event)}
              >
                <input
                  type="text"
                  className="text-input"
                  placeholder="New profile name (e.g. AirPods Pro)"
                  aria-label="Custom profile name"
                  value={newProfileName}
                  maxLength={100}
                  onChange={(event) => setNewProfileName(event.target.value)}
                />
                <button type="submit" className="btn-primary" disabled={isCreating}>
                  Save
                </button>
              </form>
            ) : null}
            {createError ? <p className="field-error">{createError}</p> : null}
          </section>

          <section className="drawer-section" aria-label="Equalizer Target">
            <div className="eq-target-tabs" role="tablist" aria-label="Equalizer editing target">
              <button
                type="button"
                role="tab"
                aria-selected={editTarget === "profile"}
                className={`eq-target-tab ${editTarget === "profile" ? "eq-target-tab--active" : ""}`}
                title={`Output Profile (${eq.activeProfile.name})`}
                onClick={() => setEditTarget("profile")}
              >
                <span className="eq-target-tab-label">
                  Output Profile ({eq.activeProfile.name})
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={editTarget === "track"}
                disabled={!currentTrack}
                className={`eq-target-tab ${editTarget === "track" ? "eq-target-tab--active" : ""}`}
                onClick={() => setEditTarget("track")}
              >
                <span>Track Fine-Tune</span>
                {hasManualTrackOverride ? (
                  <span className="eq-override-dot" title="Manual per-track EQ override active" />
                ) : isAutoEqApplied ? (
                  <span className="eq-auto-tab-badge">Auto</span>
                ) : null}
              </button>
            </div>

            <div className="eq-target-caption">
              {editTarget === "track" && currentTrack ? (
                <span>
                  {hasManualTrackOverride ? (
                    <>
                      Manual override layered on <strong>{eq.activeProfile.name}</strong> for{" "}
                      <strong>{currentTrack.metadata.title}</strong> (clamped to ±12 dB).
                    </>
                  ) : isAutoEqApplied ? (
                    <>
                      Showing computed <strong>Auto-EQ</strong> curve for{" "}
                      <strong>{currentTrack.metadata.title}</strong> — move any slider to customize.
                    </>
                  ) : (
                    <>
                      Layered on top of <strong>{eq.activeProfile.name}</strong> for{" "}
                      <strong>{currentTrack.metadata.title}</strong> (clamped to ±12 dB).
                    </>
                  )}
                </span>
              ) : (
                <span>
                  Editing <strong>{eq.activeProfile.name}</strong> profile curve.
                  {!canSyncToServer ? " (Offline preview — reconnect to sync)" : ""}
                </span>
              )}
            </div>

            <div className="eq-curve-card" aria-hidden="true">
              <svg
                viewBox={`0 0 ${curveWidth} ${curveHeight}`}
                className="eq-curve-svg"
                preserveAspectRatio="none"
              >
                <title>Equalizer frequency response curve</title>
                <line
                  x1="12"
                  y1={curveHeight / 2}
                  x2={curveWidth - 12}
                  y2={curveHeight / 2}
                  className="eq-curve-zero"
                />
                <path d={profileCurvePath} className="eq-curve-profile" />
                <path
                  d={effectiveCurvePath}
                  className={`eq-curve-effective ${eq.enabled ? "" : "eq-curve-effective--bypassed"}`}
                />
              </svg>
              <div className="eq-curve-axis">
                {EQ_BAND_DEFINITIONS.map((def) => (
                  <span key={def.key}>{def.shortLabel}</span>
                ))}
              </div>
            </div>
          </section>

          <section className="drawer-section" aria-label="5-Band Equalizer Sliders">
            <div className="eq-bands-list">
              {EQ_BAND_DEFINITIONS.map((def) => {
                const editedValue = editedSettings.bands[def.key];
                const effectiveValue = eq.effectiveEq.bands[def.key];
                const sliderStyle: SliderStyle = {
                  "--progress": getSliderProgress(editedValue),
                };
                const showCombined = editTarget === "track" || hasTrackOverride || isAutoEqApplied;

                return (
                  <label key={def.key} className="eq-band-row">
                    <div className="eq-band-meta">
                      <span className="eq-band-label">{def.label}</span>
                      <span className="eq-band-value">{formatDb(editedValue)}</span>
                      {showCombined ? (
                        <span className="eq-band-effective">Total {formatDb(effectiveValue)}</span>
                      ) : null}
                    </div>
                    <input
                      type="range"
                      className="seek-slider eq-band-slider"
                      min={EQ_MIN_DB}
                      max={EQ_MAX_DB}
                      step={editTarget === "track" ? 0.1 : 0.5}
                      value={editedValue}
                      disabled={!eq.enabled}
                      style={sliderStyle}
                      aria-label={`${editTarget === "track" ? "Track" : eq.activeProfile.name} ${def.label} gain in dB`}
                      onChange={(event) => handleBandChange(def.key, Number(event.target.value))}
                    />
                  </label>
                );
              })}

              <label className="eq-band-row eq-band-row--preamp">
                <div className="eq-band-meta">
                  <span className="eq-band-label">Preamp</span>
                  <span className="eq-band-value">{formatDb(editedSettings.preampDb)}</span>
                  {editTarget === "track" || hasTrackOverride || isLoudnessApplied ? (
                    <span className="eq-band-effective">
                      Total {formatDb(eq.effectiveEq.preampDb)}
                    </span>
                  ) : null}
                </div>
                <input
                  type="range"
                  className="seek-slider eq-band-slider"
                  min={EQ_MIN_DB}
                  max={EQ_MAX_DB}
                  step={0.5}
                  value={editedSettings.preampDb}
                  disabled={!eq.enabled}
                  style={preampSliderStyle}
                  aria-label={`${editTarget === "track" ? "Track" : eq.activeProfile.name} Preamp gain in dB`}
                  onChange={(event) => handlePreampChange(Number(event.target.value))}
                />
              </label>
            </div>
          </section>

          <div className="eq-drawer-footer">
            <button
              type="button"
              className="btn-secondary"
              disabled={editTarget === "track" && !hasTrackOverride && !eq.currentTrackOverride}
              onClick={() => {
                if (editTarget === "track" && currentTrack) {
                  void eq.resetCurrentTrackOverride();
                } else {
                  void eq.resetActiveProfileToDefault();
                }
              }}
            >
              <RotateCcw size={14} />
              <span>
                {editTarget === "track"
                  ? eq.autoEqEnabled && hasManualTrackOverride
                    ? "Back to Auto"
                    : "Reset Track Fine-Tune"
                  : eq.activeProfile.isBuiltIn
                    ? `Reset ${eq.activeProfile.name}`
                    : "Flatten Profile"}
              </span>
            </button>
            <span className="eq-save-status">
              {eq.isSaving ? "Saving…" : canSyncToServer ? "Saved" : "Local only"}
            </span>
          </div>
        </div>
      </dialog>
    </div>
  );
}
