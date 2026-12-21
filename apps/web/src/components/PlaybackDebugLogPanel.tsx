import { Bug, Check, ChevronDown, ChevronRight, Copy, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  PLAYBACK_LOG_CAPACITY,
  type PlaybackDebugLog,
  defaultPlaybackDebugLog,
  formatPlaybackDebugLog,
} from "../player/playback-log";

export interface PlaybackDebugLogPanelProps {
  readonly playbackLog?: PlaybackDebugLog | undefined;
  readonly embedded?: boolean | undefined;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea copy fallback for restricted iOS contexts.
    }
  }
  if (typeof document === "undefined") {
    return false;
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  } finally {
    document.body.removeChild(textarea);
  }
  return copied;
}

export function PlaybackDebugLogPanel({
  playbackLog = defaultPlaybackDebugLog,
  embedded = false,
}: PlaybackDebugLogPanelProps): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const entries = useSyncExternalStore(
    playbackLog.subscribe,
    playbackLog.getEntries,
    playbackLog.getEntries,
  );

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const handleCopy = async (): Promise<void> => {
    const ok = await copyTextToClipboard(playbackLog.formatForCopy());
    setCopyStatus(ok ? "copied" : "failed");
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null;
      setCopyStatus("idle");
    }, 2000);
  };

  const section = (
    <section className="offline-section playback-debug-section" aria-label="Playback Debug Log">
      <div className="playback-debug-header">
        <button
          type="button"
          className="playback-debug-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          <Bug size={14} />
          <span>Playback Debug Log</span>
          <span className="track-count-pill">
            {entries.length}/{PLAYBACK_LOG_CAPACITY}
          </span>
        </button>

        {expanded ? (
          <div className="playback-debug-actions">
            <button
              type="button"
              className="btn-secondary btn-xs"
              onClick={() => void handleCopy()}
            >
              {copyStatus === "copied" ? <Check size={12} /> : <Copy size={12} />}
              <span>
                {copyStatus === "copied"
                  ? "Copied"
                  : copyStatus === "failed"
                    ? "Copy Failed"
                    : "Copy Log"}
              </span>
            </button>
            <button
              type="button"
              className="btn-ghost btn-xs"
              disabled={entries.length === 0}
              onClick={() => playbackLog.clear()}
              aria-label="Clear Playback Debug Log"
            >
              <Trash2 size={12} />
              <span>Clear</span>
            </button>
          </div>
        ) : null}
      </div>

      {expanded ? (
        <div className="playback-debug-body">
          <pre className="playback-debug-pre">{formatPlaybackDebugLog(entries)}</pre>
        </div>
      ) : null}
    </section>
  );

  if (embedded) {
    return section;
  }

  return (
    <details className="offline-diagnostics-disclosure">
      <summary className="offline-diagnostics-summary">
        <ChevronRight size={14} className="offline-diagnostics-chevron" />
        <span>Diagnostics</span>
      </summary>
      {section}
    </details>
  );
}
