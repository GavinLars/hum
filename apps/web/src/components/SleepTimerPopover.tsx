import { Check, Moon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useEscapeLayer } from "../hooks/use-overlay-dialog";
import {
  SLEEP_TIMER_PRESETS,
  type SleepTimerController,
  type SleepTimerPreset,
} from "../player/use-sleep-timer";

export interface SleepTimerPopoverProps {
  readonly sleepTimer: SleepTimerController;
  readonly disabled?: boolean | undefined;
  readonly placement?: "up" | "down" | undefined;
  readonly compact?: boolean | undefined;
}

function getPresetLabel(preset: SleepTimerPreset): string {
  if (preset === "off") {
    return "Off";
  }
  if (preset === "end_of_track") {
    return "End of current track";
  }
  return `${preset} min`;
}

export function SleepTimerPopover({
  sleepTimer,
  disabled = false,
  placement = "up",
  compact = false,
}: SleepTimerPopoverProps): React.JSX.Element {
  const { state, setPreset } = sleepTimer;
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const isActive = state.mode !== "off";

  useEscapeLayer(open, () => setOpen(false));

  useEffect(() => {
    if (!open) {
      return;
    }
    const handlePointerDown = (event: MouseEvent): void => {
      const target = event.target;
      if (
        target instanceof Node &&
        containerRef.current &&
        !containerRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
    };
  }, [open]);

  const ariaLabel = isActive ? `Sleep Timer active: ${state.label ?? "On"}` : "Sleep Timer";

  return (
    <div ref={containerRef} className="sleep-timer-anchor">
      <button
        type="button"
        className={`sleep-timer-trigger ${isActive ? "sleep-timer-trigger--active" : ""} ${compact ? "sleep-timer-trigger--compact" : ""}`}
        onClick={() => setOpen((prev) => !prev)}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        title={isActive ? `Sleep Timer (${state.label})` : "Sleep Timer"}
      >
        <Moon size={compact ? 17 : 15} />
        {isActive && state.label ? (
          <span className="sleep-timer-pill" aria-hidden="true">
            {state.label}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          className={`sleep-timer-popover sleep-timer-popover--${placement}`}
          role="menu"
          aria-label="Sleep Timer options"
        >
          <div className="sleep-timer-popover-header">
            <span className="sleep-timer-popover-title">Sleep Timer</span>
            {isActive && state.label ? (
              <span className="sleep-timer-popover-badge">
                {state.mode === "end_of_track" ? "End of track" : `${state.label} left`}
              </span>
            ) : null}
          </div>
          {SLEEP_TIMER_PRESETS.map((preset) => {
            const selected = state.preset === preset;
            return (
              <button
                key={String(preset)}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                className={`sleep-timer-option ${selected ? "sleep-timer-option--selected" : ""}`}
                onClick={() => {
                  setPreset(preset);
                  setOpen(false);
                }}
              >
                <span>{getPresetLabel(preset)}</span>
                {selected ? <Check size={14} aria-hidden="true" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
