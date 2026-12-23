import { BUILT_IN_VIBES, type Track, type VibeId, getTrackVibeIds } from "@hum/domain";
import { Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useEscapeLayer } from "../hooks/use-overlay-dialog";
import { VibeIconGlyph } from "./VibeIconGlyph";
import { PLAYLIST_COVER_PRESETS } from "./playlist-cover-presets";

export interface VibePickerProps {
  readonly track: Track;
  readonly variant: "pills" | "popover";
  readonly disabled?: boolean | undefined;
  readonly onToggleVibe: (track: Track, vibeId: VibeId) => Promise<void>;
}

/**
 * Fast multi-select Vibe picker allowing a Track to belong to multiple Vibes
 * simultaneously by toggling canonical Vibe Tags.
 */
export function VibePicker({
  track,
  variant,
  disabled = false,
  onToggleVibe,
}: VibePickerProps): React.JSX.Element {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [pendingVibeIds, setPendingVibeIds] = useState<readonly VibeId[]>([]);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const activeVibeIds = getTrackVibeIds(track.tags);
  const autoVibeIds = track.autoVibeIds ?? [];

  useEscapeLayer(variant === "popover" && popoverOpen, () => setPopoverOpen(false));

  useEffect(() => {
    if (variant !== "popover" || !popoverOpen) {
      return;
    }
    const handlePointerDown = (event: MouseEvent): void => {
      const target = event.target;
      if (
        target instanceof Node &&
        containerRef.current &&
        !containerRef.current.contains(target)
      ) {
        setPopoverOpen(false);
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
    };
  }, [popoverOpen, variant]);

  const handleToggle = (vibeId: VibeId): void => {
    if (disabled || pendingVibeIds.includes(vibeId)) {
      return;
    }
    setPendingVibeIds((prev) => [...prev, vibeId]);
    void onToggleVibe(track, vibeId).finally(() => {
      setPendingVibeIds((prev) => prev.filter((id) => id !== vibeId));
    });
  };

  const pills = (
    <fieldset className="vibe-pill-list" aria-label={`Vibes for ${track.metadata.title}`}>
      {BUILT_IN_VIBES.map((vibe) => {
        const isActive = activeVibeIds.includes(vibe.id);
        const isAuto = isActive && autoVibeIds.includes(vibe.id);
        const isPending = pendingVibeIds.includes(vibe.id);
        const preset = PLAYLIST_COVER_PRESETS[vibe.coverPreset];
        return (
          <button
            key={vibe.id}
            type="button"
            className={`vibe-pill ${isActive ? "vibe-pill--active" : ""}`}
            style={
              isActive
                ? {
                    background: preset.background,
                    borderColor: preset.accent,
                  }
                : undefined
            }
            aria-pressed={isActive}
            title={isAuto ? "Auto-assigned — click to remove permanently" : undefined}
            disabled={disabled || isPending}
            onClick={() => handleToggle(vibe.id)}
          >
            <VibeIconGlyph icon={vibe.icon} size={12} />
            <span>{vibe.label}</span>
            {isAuto ? <span className="vibe-pill-auto-badge">Auto</span> : null}
          </button>
        );
      })}
    </fieldset>
  );

  if (variant === "pills") {
    return pills;
  }

  return (
    <div ref={containerRef} className="vibe-popover-anchor">
      <button
        type="button"
        className={`icon-btn vibe-trigger-btn ${activeVibeIds.length > 0 || popoverOpen ? "icon-btn--accent" : ""}`}
        aria-label={`Assign Vibes (${activeVibeIds.length} active)`}
        aria-expanded={popoverOpen}
        aria-haspopup="dialog"
        title={
          activeVibeIds.length > 0
            ? `Vibes: ${activeVibeIds.join(", ")}`
            : "Assign Vibes to current track"
        }
        disabled={disabled}
        onClick={() => setPopoverOpen((prev) => !prev)}
      >
        <Sparkles size={15} />
        {activeVibeIds.length > 0 ? (
          <span className="vibe-trigger-count">{activeVibeIds.length}</span>
        ) : null}
      </button>

      {popoverOpen ? (
        <dialog
          open
          className="vibe-popover"
          aria-label={`Assign Vibes for ${track.metadata.title}`}
        >
          <div className="vibe-popover-header">
            <span className="vibe-popover-title">Vibes</span>
            <span className="vibe-popover-hint">Multi-select</span>
          </div>
          {pills}
        </dialog>
      ) : null}
    </div>
  );
}
