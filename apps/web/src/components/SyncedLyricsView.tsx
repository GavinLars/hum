import {
  type Lyrics,
  type LyricsSource,
  type SyncedLyricLine,
  type Track,
  computeLyricWordProgress,
  findActiveLyricLineIndex,
  synthesizeLineWordTimings,
} from "@hum/domain";
import { Loader2, MessageSquareQuote, SlidersHorizontal, WifiOff } from "lucide-react";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type TrackLyricsState, notifyTrackLyricsUpdated } from "../hooks/use-track-lyrics";
import {
  LYRICS_SYNC_OFFSET_STEP_MS,
  MAX_LYRICS_SYNC_OFFSET_MS,
  MIN_LYRICS_SYNC_OFFSET_MS,
  clampLyricsSyncOffsetMs,
  formatLyricsSyncOffset,
  readTrackLyricsSyncOffsetMs,
  writeTrackLyricsSyncOffsetMs,
} from "../player/lyrics-sync-offset";
import { FixLyricsModal } from "./FixLyricsModal";

type WordProgressStyle = CSSProperties & { "--word-progress": string };

const MANUAL_SCROLL_HOLD_MS = 3500;

export interface SyncedLyricsViewProps {
  readonly state: TrackLyricsState;
  readonly currentTime: number;
  readonly getCurrentAudioTime?: (() => number) | undefined;
  readonly isPlaying: boolean;
  readonly onSeekTo: (seconds: number) => void;
  readonly variant: "mobile" | "desktop";
  readonly track?: Track | null | undefined;
  readonly canFixLyrics?: boolean | undefined;
}

function formatSourceLabel(source: LyricsSource): string {
  switch (source) {
    case "sidecar":
      return "Sidecar .lrc";
    case "lrclib":
      return "LRCLIB";
    case "embedded":
      return "Embedded";
    case "manual":
      return "Custom";
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

interface SyncedLyricsLinesProps {
  readonly trackId: string;
  readonly lines: readonly SyncedLyricLine[];
  readonly currentTime: number;
  readonly getCurrentAudioTime?: (() => number) | undefined;
  readonly isPlaying: boolean;
  readonly onSeekTo: (seconds: number) => void;
  readonly footerLabel: string;
  readonly onOpenFixLyrics?: (() => void) | undefined;
}

function SyncedLyricsLines({
  trackId,
  lines,
  currentTime,
  getCurrentAudioTime,
  isPlaying,
  onSeekTo,
  footerLabel,
  onOpenFixLyrics,
}: SyncedLyricsLinesProps): React.JSX.Element {
  const [displayTimeMs, setDisplayTimeMs] = useState<number>(() => {
    const initialSeconds = getCurrentAudioTime ? getCurrentAudioTime() : currentTime;
    return Math.round((Number.isFinite(initialSeconds) ? initialSeconds : currentTime) * 1000);
  });
  const [syncOffsetMs, setSyncOffsetMs] = useState<number>(() =>
    readTrackLyricsSyncOffsetMs(trackId),
  );
  const getCurrentAudioTimeRef = useRef(getCurrentAudioTime);
  getCurrentAudioTimeRef.current = getCurrentAudioTime;
  const anchorRef = useRef<{ readonly baseTimeMs: number; readonly perfNow: number }>({
    baseTimeMs: Math.round(currentTime * 1000),
    perfNow: typeof performance !== "undefined" ? performance.now() : 0,
  });
  const lineRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const manualScrollUntilRef = useRef<number>(0);
  const lastScrolledIndexRef = useRef<number>(-1);

  // Synthesize proportional word timings for line-synced tracks while preserving native enhanced timings.
  const effectiveLineWords = useMemo(
    () =>
      lines.map((line, index) =>
        synthesizeLineWordTimings(line, lines[index + 1]?.startTimeMs ?? null),
      ),
    [lines],
  );

  // Anchor display clock to the player's authoritative currentTime updates (e.g., paused seeks).
  useEffect(() => {
    const liveSeconds = getCurrentAudioTimeRef.current
      ? getCurrentAudioTimeRef.current()
      : currentTime;
    const nextBaseMs = Math.round(
      (Number.isFinite(liveSeconds) ? liveSeconds : currentTime) * 1000,
    );
    anchorRef.current = {
      baseTimeMs: nextBaseMs,
      perfNow: typeof performance !== "undefined" ? performance.now() : 0,
    };
    setDisplayTimeMs(nextBaseMs);
  }, [currentTime]);

  // Smooth 60fps clock polling directly from audio.currentTime while playing (with interpolation fallback).
  useEffect(() => {
    if (!isPlaying || lines.length === 0 || prefersReducedMotion()) {
      return;
    }
    let rafId = 0;
    const tick = (now: number): void => {
      const liveGetter = getCurrentAudioTimeRef.current;
      if (liveGetter) {
        const liveSeconds = liveGetter();
        if (Number.isFinite(liveSeconds)) {
          setDisplayTimeMs(Math.round(liveSeconds * 1000));
        }
      } else {
        const elapsed = Math.max(0, now - anchorRef.current.perfNow);
        // Cap extrapolation to 400ms between timeupdate ticks to avoid overshoot on stall.
        setDisplayTimeMs(anchorRef.current.baseTimeMs + Math.min(elapsed, 400));
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [isPlaying, lines.length]);

  const effectiveTimeMs = Math.max(0, displayTimeMs + syncOffsetMs);
  const activeLineIndex = findActiveLyricLineIndex(lines, effectiveTimeMs);

  const handleAdjustOffset = useCallback(
    (deltaMs: number): void => {
      const next = clampLyricsSyncOffsetMs(syncOffsetMs + deltaMs);
      setSyncOffsetMs(next);
      writeTrackLyricsSyncOffsetMs(trackId, next);
    },
    [syncOffsetMs, trackId],
  );

  const handleResetOffset = useCallback((): void => {
    setSyncOffsetMs(0);
    writeTrackLyricsSyncOffsetMs(trackId, 0);
  }, [trackId]);

  const markManualScroll = useCallback((): void => {
    manualScrollUntilRef.current = Date.now() + MANUAL_SCROLL_HOLD_MS;
  }, []);

  useEffect(() => {
    if (activeLineIndex < 0 || activeLineIndex === lastScrolledIndexRef.current) {
      return;
    }
    if (Date.now() < manualScrollUntilRef.current) {
      return;
    }
    const activeButton = lineRefs.current[activeLineIndex];
    if (activeButton && typeof activeButton.scrollIntoView === "function") {
      activeButton.scrollIntoView({
        behavior: prefersReducedMotion() ? "auto" : "smooth",
        block: "center",
      });
      lastScrolledIndexRef.current = activeLineIndex;
    }
  }, [activeLineIndex]);

  const handleLineClick = useCallback(
    (line: SyncedLyricLine, index: number): void => {
      manualScrollUntilRef.current = 0;
      lastScrolledIndexRef.current = -1;
      const targetSeconds = line.startTimeMs / 1000;
      setDisplayTimeMs(line.startTimeMs);
      onSeekTo(targetSeconds);
      const btn = lineRefs.current[index];
      if (btn && typeof btn.scrollIntoView === "function") {
        btn.scrollIntoView({
          behavior: prefersReducedMotion() ? "auto" : "smooth",
          block: "center",
        });
        lastScrolledIndexRef.current = index;
      }
    },
    [onSeekTo],
  );

  return (
    <>
      <div
        className="lyrics-scroll"
        onWheel={markManualScroll}
        onTouchStart={markManualScroll}
        aria-label="Synced lyrics"
      >
        <div className="lyrics-lines">
          {lines.map((line, index) => {
            const isActive = index === activeLineIndex;
            const isPast = activeLineIndex >= 0 && index < activeLineIndex;
            const lineStateClass = isActive
              ? "lyrics-line--active"
              : isPast
                ? "lyrics-line--past"
                : "lyrics-line--upcoming";

            const lineWords = effectiveLineWords[index];

            return (
              <button
                key={`${line.startTimeMs}-${index}`}
                ref={(el) => {
                  lineRefs.current[index] = el;
                }}
                type="button"
                className={`lyrics-line ${lineStateClass}`}
                aria-current={isActive ? "true" : undefined}
                onClick={() => handleLineClick(line, index)}
              >
                {lineWords && lineWords.length > 0 ? (
                  <span className="lyrics-line-words">
                    {lineWords.map((word, wordIndex) => {
                      const progress = isActive
                        ? computeLyricWordProgress(word, effectiveTimeMs)
                        : isPast
                          ? 1
                          : 0;
                      const pct = Math.round(progress * 1000) / 10;
                      const wordStyle: WordProgressStyle = { "--word-progress": `${pct}%` };
                      const isWordLive = isActive && progress > 0 && progress < 1;
                      return (
                        <span
                          key={`${word.startTimeMs}-${wordIndex}`}
                          className={`lyrics-word ${isWordLive ? "lyrics-word--live" : ""} ${progress >= 1 ? "lyrics-word--sung" : ""}`}
                          style={isActive ? wordStyle : undefined}
                        >
                          {word.text}
                        </span>
                      );
                    })}
                  </span>
                ) : (
                  line.text
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="lyrics-source-footer lyrics-source-footer--pinned">
        <span className="lyrics-source-label">{footerLabel}</span>
        <div className="lyrics-footer-actions">
          <fieldset className="lyrics-offset-control" aria-label="Lyrics sync offset">
            <button
              type="button"
              className="lyrics-offset-btn"
              onClick={() => handleAdjustOffset(-LYRICS_SYNC_OFFSET_STEP_MS)}
              disabled={syncOffsetMs <= MIN_LYRICS_SYNC_OFFSET_MS}
              aria-label="Delay lyrics by 0.25 seconds"
              title="Delay lyrics (-0.25s)"
            >
              -0.25s
            </button>
            <button
              type="button"
              className={`lyrics-offset-value ${syncOffsetMs !== 0 ? "lyrics-offset-value--active" : ""}`}
              onClick={handleResetOffset}
              disabled={syncOffsetMs === 0}
              aria-label={
                syncOffsetMs === 0
                  ? "Lyrics sync offset 0.0s"
                  : `Reset lyrics sync offset from ${formatLyricsSyncOffset(syncOffsetMs)} to 0.0s`
              }
              title={syncOffsetMs === 0 ? "Sync offset" : "Click to reset sync offset to 0.0s"}
            >
              {syncOffsetMs === 0 ? "0.0s" : `Reset (${formatLyricsSyncOffset(syncOffsetMs)})`}
            </button>
            <button
              type="button"
              className="lyrics-offset-btn"
              onClick={() => handleAdjustOffset(LYRICS_SYNC_OFFSET_STEP_MS)}
              disabled={syncOffsetMs >= MAX_LYRICS_SYNC_OFFSET_MS}
              aria-label="Advance lyrics by 0.25 seconds"
              title="Advance lyrics (+0.25s)"
            >
              +0.25s
            </button>
          </fieldset>
          {onOpenFixLyrics ? (
            <button type="button" className="lyrics-fix-btn" onClick={onOpenFixLyrics}>
              <SlidersHorizontal size={12} />
              <span>Fix Lyrics</span>
            </button>
          ) : null}
        </div>
      </div>
    </>
  );
}

export function SyncedLyricsView({
  state,
  currentTime,
  getCurrentAudioTime,
  isPlaying,
  onSeekTo,
  variant,
  track = null,
  canFixLyrics = false,
}: SyncedLyricsViewProps): React.JSX.Element {
  const [fixOpen, setFixOpen] = useState<boolean>(false);
  const containerClass = `lyrics-view lyrics-view--${variant}`;
  const showFixAction = canFixLyrics && track !== null;

  const openFixModal = useCallback((): void => {
    setFixOpen(true);
  }, []);

  const closeFixModal = useCallback((): void => {
    setFixOpen(false);
  }, []);

  const handleLyricsSaved = useCallback(
    (saved: Lyrics): void => {
      if (track) {
        notifyTrackLyricsUpdated(track.id, saved);
      }
    },
    [track],
  );

  const currentLyrics = state.status === "ready" ? state.lyrics : null;
  const fixModal =
    showFixAction && track ? (
      <FixLyricsModal
        open={fixOpen}
        track={track}
        currentLyrics={currentLyrics}
        onSaved={handleLyricsSaved}
        onClose={closeFixModal}
      />
    ) : null;

  if (state.status === "loading" || state.status === "idle") {
    return (
      <div className={containerClass}>
        <div className="lyrics-status-state">
          <Loader2 size={24} className="spin" />
          <p className="lyrics-status-title">Finding lyrics…</p>
        </div>
      </div>
    );
  }

  if (state.status === "offline-unavailable") {
    return (
      <div className={containerClass}>
        <div className="lyrics-status-state">
          <WifiOff size={24} />
          <p className="lyrics-status-title">Lyrics unavailable offline</p>
          <p className="lyrics-status-subtitle">
            Download this playlist as an Offline Bundle while online to cache synced lyrics.
          </p>
        </div>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className={containerClass}>
        <div className="lyrics-status-state">
          <MessageSquareQuote size={24} />
          <p className="lyrics-status-title">Could not load lyrics</p>
          <p className="lyrics-status-subtitle">{state.message}</p>
        </div>
      </div>
    );
  }

  const { lyrics, fromOfflineCache } = state;
  if (lyrics.status === "not_found") {
    return (
      <div className={containerClass}>
        <div className="lyrics-status-state">
          <MessageSquareQuote size={26} />
          <p className="lyrics-status-title">No lyrics available</p>
          <p className="lyrics-status-subtitle">
            No sidecar .lrc file or LRCLIB entry was found for this track.
          </p>
          {showFixAction ? (
            <button
              type="button"
              className="lyrics-fix-btn lyrics-fix-btn--empty"
              onClick={openFixModal}
            >
              <SlidersHorizontal size={13} />
              <span>Fix Lyrics</span>
            </button>
          ) : null}
        </div>
        {fixModal}
      </div>
    );
  }

  const footerParts = [formatSourceLabel(lyrics.source)];
  if (lyrics.hasWordTimings) {
    footerParts.push("Word-synced");
  } else if (lyrics.syncedLines.length > 0) {
    footerParts.push("Synced · Tap any line to seek");
  } else {
    footerParts.push("Unsynced");
  }
  if (fromOfflineCache) {
    footerParts.push("Offline cached");
  }
  const footerLabel = footerParts.join(" · ");

  if (lyrics.syncedLines.length > 0) {
    return (
      <div className={containerClass}>
        <SyncedLyricsLines
          key={`${lyrics.trackId}-${lyrics.fetchedAt}`}
          trackId={lyrics.trackId}
          lines={lyrics.syncedLines}
          currentTime={currentTime}
          getCurrentAudioTime={getCurrentAudioTime}
          isPlaying={isPlaying}
          onSeekTo={onSeekTo}
          footerLabel={footerLabel}
          onOpenFixLyrics={showFixAction ? openFixModal : undefined}
        />
        {fixModal}
      </div>
    );
  }

  return (
    <div className={containerClass}>
      <div className="lyrics-scroll lyrics-scroll--plain" aria-label="Plain lyrics">
        <div className="lyrics-plain-body">
          <div className="lyrics-plain-text">{lyrics.plainLyrics ?? ""}</div>
        </div>
      </div>
      <div className="lyrics-source-footer lyrics-source-footer--pinned">
        <span className="lyrics-source-label">{footerLabel}</span>
        {showFixAction ? (
          <button type="button" className="lyrics-fix-btn" onClick={openFixModal}>
            <SlidersHorizontal size={12} />
            <span>Fix Lyrics</span>
          </button>
        ) : null}
      </div>
      {fixModal}
    </div>
  );
}
