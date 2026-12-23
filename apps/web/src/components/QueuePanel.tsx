import type { Track } from "@hum/domain";
import {
  ChevronDown,
  ChevronRight,
  CopyPlus,
  History,
  Infinity as InfinityIcon,
  ListMusic,
  Loader2,
  Repeat,
  Shuffle,
  Sparkles,
  Trash2,
} from "lucide-react";
import { type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { computeDragAutoScrollDelta } from "../player/drag-auto-scroll";
import { computeActiveRowScrollTop } from "../player/queue-auto-scroll";
import type { AudioPlayerController } from "../player/use-audio-player";
import { DjChapterBanner } from "./DjChapterBanner";
import { QueueTrackRow } from "./QueueTrackRow";

export interface QueuePanelProps {
  readonly player: AudioPlayerController;
  readonly isOnline?: boolean | undefined;
  readonly onSaveAsPlaylist?: ((tracks: readonly Track[]) => void) | undefined;
  readonly onNavigateToArtist?: ((artistName: string) => void) | undefined;
  readonly onNavigateToAlbum?: ((albumName: string, artist?: string | null) => void) | undefined;
}

interface DragReorderState {
  readonly fromIndex: number;
  readonly overIndex: number;
  readonly pointerId: number;
}

const USER_SCROLL_COOLDOWN_MS = 4000;

function formatRemainingDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return "0m";
  }
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  if (totalMinutes < 60) {
    return `${totalMinutes}m`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

function findDropIndex(listElement: HTMLUListElement | null, clientY: number): number | null {
  if (!listElement) {
    return null;
  }
  const rows = listElement.querySelectorAll<HTMLLIElement>("li[data-queue-index]");
  let bestIndex: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const row of rows) {
    if (row.dataset.queueSection === "history" || row.dataset.queueSection === "current") {
      continue;
    }
    const rawIdx = row.dataset.queueIndex;
    if (rawIdx === undefined) {
      continue;
    }
    const idx = Number.parseInt(rawIdx, 10);
    if (!Number.isInteger(idx)) {
      continue;
    }
    const rect = row.getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    const distance = Math.abs(clientY - midY);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = idx;
    }
  }
  return bestIndex;
}

export function QueuePanel({
  player,
  isOnline = true,
  onSaveAsPlaylist,
  onNavigateToArtist,
  onNavigateToAlbum,
}: QueuePanelProps): React.JSX.Element {
  const {
    queuedTracks,
    historyTracks,
    currentTrack,
    manualQueueTracks,
    contextQueueTracks,
    contextSource,
    queueMetrics,
    queue,
    isPlaying,
  } = player;
  const listRef = useRef<HTMLUListElement | null>(null);
  const activeRowRef = useRef<HTMLLIElement | null>(null);
  const pointerYRef = useRef<number | null>(null);
  const userScrollingUntilRef = useRef<number>(0);
  const isProgrammaticScrollRef = useRef<boolean>(false);
  const [dragState, setDragState] = useState<DragReorderState | null>(null);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const isDraggingActive = dragState !== null;
  const currentTrackId = currentTrack?.id ?? null;
  const hasQueuedTracks = queuedTracks.length > 0;

  // Save current + upcoming tracks (excluding already-played History).
  const saveableQueueTracks = useMemo(() => {
    const list: Track[] = [];
    if (currentTrack) {
      list.push(currentTrack);
    }
    list.push(...manualQueueTracks, ...contextQueueTracks);
    return list.length > 0 ? list : queuedTracks;
  }, [contextQueueTracks, currentTrack, manualQueueTracks, queuedTracks]);

  // Track active manual scrolling so auto-scroll never fights the user.
  useEffect(() => {
    if (!hasQueuedTracks) {
      return;
    }
    const listEl = listRef.current;
    if (!listEl) {
      return;
    }
    const markUserScroll = (): void => {
      userScrollingUntilRef.current = Date.now() + USER_SCROLL_COOLDOWN_MS;
    };
    const handleScroll = (): void => {
      if (isProgrammaticScrollRef.current) {
        return;
      }
      markUserScroll();
    };
    listEl.addEventListener("wheel", markUserScroll, { passive: true });
    listEl.addEventListener("touchmove", markUserScroll, { passive: true });
    listEl.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      listEl.removeEventListener("wheel", markUserScroll);
      listEl.removeEventListener("touchmove", markUserScroll);
      listEl.removeEventListener("scroll", handleScroll);
    };
  }, [hasQueuedTracks]);

  // Keep the active Now Playing row scrolled into view when advancing tracks.
  useEffect(() => {
    if (!currentTrackId || isDraggingActive) {
      return;
    }
    if (Date.now() < userScrollingUntilRef.current) {
      return;
    }
    const listEl = listRef.current;
    const rowEl = activeRowRef.current;
    if (!listEl || !rowEl) {
      return;
    }
    const containerRect = listEl.getBoundingClientRect();
    const rowRect = rowEl.getBoundingClientRect();
    const targetTop = computeActiveRowScrollTop({
      containerScrollTop: listEl.scrollTop,
      containerTop: containerRect.top,
      containerHeight: containerRect.height,
      rowTop: rowRect.top,
      rowHeight: rowRect.height,
      paddingPx: 14,
    });
    if (targetTop === null) {
      return;
    }
    isProgrammaticScrollRef.current = true;
    if (typeof listEl.scrollTo === "function") {
      listEl.scrollTo({ top: targetTop, behavior: "smooth" });
    } else {
      listEl.scrollTop = targetTop;
    }
    const timer = window.setTimeout(() => {
      isProgrammaticScrollRef.current = false;
    }, 380);
    return () => {
      window.clearTimeout(timer);
      isProgrammaticScrollRef.current = false;
    };
  }, [currentTrackId, isDraggingActive]);

  useEffect(() => {
    if (!isDraggingActive) {
      return;
    }

    let rafId: number | null = null;
    let lastTimestamp: number | null = null;

    const step = (timestamp: number): void => {
      const listEl = listRef.current;
      const clientY = pointerYRef.current;
      if (listEl && clientY !== null) {
        const deltaMs =
          lastTimestamp === null ? 16.67 : Math.min(64, Math.max(1, timestamp - lastTimestamp));
        const rect = listEl.getBoundingClientRect();
        const delta = computeDragAutoScrollDelta(clientY, rect.top, rect.bottom, deltaMs);
        if (delta !== 0) {
          const prevScrollTop = listEl.scrollTop;
          listEl.scrollTop = prevScrollTop + delta;
          if (listEl.scrollTop !== prevScrollTop) {
            const targetIndex = findDropIndex(listEl, clientY);
            if (targetIndex !== null) {
              setDragState((prev) =>
                prev && prev.overIndex !== targetIndex ? { ...prev, overIndex: targetIndex } : prev,
              );
            }
          }
        }
      }
      lastTimestamp = timestamp;
      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [isDraggingActive]);

  if (queuedTracks.length === 0) {
    return (
      <div className="track-list-empty">
        <p className="empty-title">Playback Queue is empty</p>
        <p className="empty-subtitle">Play a track from your library to build a queue.</p>
      </div>
    );
  }

  const handleDragStart = (event: PointerEvent<HTMLButtonElement>, index: number): void => {
    if (event.button !== 0 && event.pointerType === "mouse") {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic events in tests without active pointers.
    }
    pointerYRef.current = event.clientY;
    setDragState({ fromIndex: index, overIndex: index, pointerId: event.pointerId });
  };

  const handleDragMove = (event: PointerEvent<HTMLButtonElement>): void => {
    if (!dragState || event.pointerId !== dragState.pointerId) {
      return;
    }
    event.stopPropagation();
    pointerYRef.current = event.clientY;
    const targetIndex = findDropIndex(listRef.current, event.clientY);
    if (targetIndex !== null && targetIndex !== dragState.overIndex) {
      setDragState((prev) => (prev ? { ...prev, overIndex: targetIndex } : null));
    }
  };

  const finishDrag = (event: PointerEvent<HTMLButtonElement>, commit: boolean): void => {
    if (!dragState || event.pointerId !== dragState.pointerId) {
      return;
    }
    event.stopPropagation();
    pointerYRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore release errors if pointer capture was already dropped.
    }
    const { fromIndex, overIndex } = dragState;
    setDragState(null);
    if (commit && fromIndex !== overIndex) {
      player.reorderQueue(fromIndex, overIndex);
    }
  };

  const hasOtherTracksToClear =
    historyTracks.length + manualQueueTracks.length + contextQueueTracks.length > 0;
  const manualStartIndex = queue.currentIndex + 1;
  const contextStartIndex = manualStartIndex + manualQueueTracks.length;
  const contextDurationSeconds = contextQueueTracks.reduce(
    (sum, track) => sum + (Number.isFinite(track.durationSeconds) ? track.durationSeconds : 0),
    0,
  );
  const contextHeading = contextSource
    ? `Continue Playing From ${contextSource.label}`
    : "Continue Playing";

  const upNextSummaryText =
    queueMetrics.upNextCount > 0
      ? `${queueMetrics.upNextCount} up next · ${formatRemainingDuration(queueMetrics.upNextDurationSeconds)}`
      : "No tracks up next";

  return (
    <div className="queue-panel">
      <div className="queue-panel-bar">
        <div className="queue-summary-group">
          <span className="queue-summary">{upNextSummaryText}</span>
          <div className="queue-mode-pills">
            <span
              className={`queue-mode-pill ${queue.shuffled ? "queue-mode-pill--active" : ""}`}
              title={queue.shuffled ? "Shuffle is active" : "Playing in order"}
            >
              <Shuffle size={11} />
              <span>{queue.shuffled ? "Shuffled" : "In order"}</span>
            </span>
            <span
              className={`queue-mode-pill ${queue.repeatMode !== "off" ? "queue-mode-pill--active" : ""}`}
            >
              <Repeat size={11} />
              <span>Repeat: {queue.repeatMode}</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={player.autoplayEnabled}
              className={`queue-mode-pill queue-autoplay-toggle ${player.autoplayEnabled ? "queue-mode-pill--active" : ""}`}
              title={
                player.autoplayEnabled
                  ? "Autoplay on — similar tracks from your library queue automatically"
                  : "Autoplay off — playback stops at the end of the queue"
              }
              onClick={player.toggleAutoplay}
            >
              <InfinityIcon size={12} />
              <span>Autoplay: {player.autoplayEnabled ? "On" : "Off"}</span>
            </button>
          </div>
        </div>

        <div className="queue-panel-actions">
          <button
            type="button"
            className="btn-secondary btn-xs queue-action-btn"
            disabled={!isOnline || queueMetrics.upNextCount < 2 || player.isFlowOrdering}
            title="Order upcoming tracks for smooth harmonic, tempo, and energy transitions"
            onClick={() => void player.flowOrderQueue("smooth")}
          >
            {player.isFlowOrdering ? (
              <Loader2 size={14} className="spin" />
            ) : (
              <Sparkles size={14} />
            )}
            <span>Smart Flow</span>
          </button>
          {onSaveAsPlaylist ? (
            <button
              type="button"
              className="btn-secondary btn-xs queue-action-btn"
              disabled={!isOnline || saveableQueueTracks.length === 0}
              onClick={() => onSaveAsPlaylist(saveableQueueTracks)}
            >
              <CopyPlus size={14} />
              <span>Save as Playlist</span>
            </button>
          ) : null}
          <button
            type="button"
            className="btn-ghost btn-xs queue-action-btn"
            disabled={!hasOtherTracksToClear}
            title="Clear queue while keeping the active track playing"
            onClick={player.clearQueue}
          >
            <Trash2 size={14} />
            <span>Clear Queue</span>
          </button>
        </div>
      </div>

      <DjChapterBanner dj={player.dj} isOnline={isOnline} variant="queue" />

      <ul
        ref={listRef}
        className={`queue-list ${isDraggingActive ? "queue-list--dragging" : ""}`}
        aria-label="Playback Queue"
      >
        {historyTracks.length > 0 ? (
          <li className="queue-section-item">
            <button
              type="button"
              className="queue-history-toggle"
              aria-expanded={historyExpanded}
              onClick={() => setHistoryExpanded((prev) => !prev)}
            >
              {historyExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <History size={13} />
              <span className="queue-section-title">History</span>
              <span className="queue-section-count">{historyTracks.length}</span>
            </button>
          </li>
        ) : null}

        {historyExpanded
          ? historyTracks.map((track, idx) => (
              <QueueTrackRow
                key={`history-${track.id}`}
                track={track}
                queueIndex={idx}
                displayPosition={idx + 1}
                totalLength={queuedTracks.length}
                section="history"
                isPlaying={false}
                canMoveToNext
                isDragging={false}
                isDropBefore={false}
                isDropAfter={false}
                onActivate={() => player.jumpToIndex(idx)}
                onDragStart={handleDragStart}
                onDragMove={handleDragMove}
                onFinishDrag={finishDrag}
                onKeyboardReorder={player.reorderQueue}
                onPlayNext={player.playTrackNext}
                onRemove={player.removeQueueIndex}
                isOnline={isOnline}
                onNavigateToArtist={onNavigateToArtist}
                onNavigateToAlbum={onNavigateToAlbum}
              />
            ))
          : null}

        {currentTrack ? (
          <>
            <li className="queue-section-item">
              <div className="queue-section-header">
                <span className="queue-section-title">Now Playing</span>
              </div>
            </li>
            <QueueTrackRow
              key={`current-${currentTrack.id}`}
              rowRef={activeRowRef}
              track={currentTrack}
              queueIndex={queue.currentIndex}
              displayPosition={1}
              totalLength={queuedTracks.length}
              section="current"
              isPlaying={isPlaying}
              canMoveToNext={false}
              isDragging={false}
              isDropBefore={false}
              isDropAfter={false}
              onActivate={player.togglePlayPause}
              onDragStart={handleDragStart}
              onDragMove={handleDragMove}
              onFinishDrag={finishDrag}
              onKeyboardReorder={player.reorderQueue}
              onPlayNext={player.playTrackNext}
              onRemove={player.removeQueueIndex}
              isOnline={isOnline}
              onNavigateToArtist={onNavigateToArtist}
              onNavigateToAlbum={onNavigateToAlbum}
            />
          </>
        ) : null}

        {manualQueueTracks.length > 0 ? (
          <>
            <li className="queue-section-item">
              <div className="queue-section-header">
                <div className="queue-section-title-group">
                  <ListMusic size={13} className="queue-section-accent-icon" />
                  <span className="queue-section-title">Next in Queue</span>
                  <span className="queue-section-count">{manualQueueTracks.length}</span>
                </div>
                <button
                  type="button"
                  className="btn-ghost btn-xs queue-section-clear-btn"
                  onClick={player.clearManualQueue}
                >
                  Clear
                </button>
              </div>
            </li>
            {manualQueueTracks.map((track, idx) => {
              const queueIndex = manualStartIndex + idx;
              const isDragging = dragState !== null && dragState.fromIndex === queueIndex;
              const isDropBefore =
                dragState !== null &&
                dragState.overIndex === queueIndex &&
                dragState.fromIndex > queueIndex;
              const isDropAfter =
                dragState !== null &&
                dragState.overIndex === queueIndex &&
                dragState.fromIndex < queueIndex;
              return (
                <QueueTrackRow
                  key={`manual-${track.id}`}
                  track={track}
                  queueIndex={queueIndex}
                  displayPosition={idx + 1}
                  totalLength={queuedTracks.length}
                  section="manual"
                  isPlaying={false}
                  canMoveToNext={idx > 0}
                  isDragging={isDragging}
                  isDropBefore={isDropBefore}
                  isDropAfter={isDropAfter}
                  onActivate={() => player.jumpToIndex(queueIndex)}
                  onDragStart={handleDragStart}
                  onDragMove={handleDragMove}
                  onFinishDrag={finishDrag}
                  onKeyboardReorder={player.reorderQueue}
                  onPlayNext={player.playTrackNext}
                  onRemove={player.removeQueueIndex}
                  isOnline={isOnline}
                  onNavigateToArtist={onNavigateToArtist}
                  onNavigateToAlbum={onNavigateToAlbum}
                />
              );
            })}
          </>
        ) : null}

        {contextQueueTracks.length > 0 ? (
          <>
            <li className="queue-section-item">
              <div className="queue-section-header">
                <div className="queue-section-title-group">
                  <span className="queue-section-title queue-section-title--context">
                    {contextHeading}
                  </span>
                  <span className="queue-section-count">{contextQueueTracks.length}</span>
                </div>
                <span className="queue-section-duration">
                  {formatRemainingDuration(contextDurationSeconds)}
                </span>
              </div>
            </li>
            {contextQueueTracks.map((track, idx) => {
              const queueIndex = contextStartIndex + idx;
              const isDragging = dragState !== null && dragState.fromIndex === queueIndex;
              const isDropBefore =
                dragState !== null &&
                dragState.overIndex === queueIndex &&
                dragState.fromIndex > queueIndex;
              const isDropAfter =
                dragState !== null &&
                dragState.overIndex === queueIndex &&
                dragState.fromIndex < queueIndex;
              return (
                <QueueTrackRow
                  key={`context-${track.id}`}
                  track={track}
                  queueIndex={queueIndex}
                  displayPosition={idx + 1}
                  totalLength={queuedTracks.length}
                  section="context"
                  isPlaying={false}
                  canMoveToNext
                  isDragging={isDragging}
                  isDropBefore={isDropBefore}
                  isDropAfter={isDropAfter}
                  onActivate={() => player.jumpToIndex(queueIndex)}
                  onDragStart={handleDragStart}
                  onDragMove={handleDragMove}
                  onFinishDrag={finishDrag}
                  onKeyboardReorder={player.reorderQueue}
                  onPlayNext={player.playTrackNext}
                  onRemove={player.removeQueueIndex}
                  isOnline={isOnline}
                  onNavigateToArtist={onNavigateToArtist}
                  onNavigateToAlbum={onNavigateToAlbum}
                />
              );
            })}
          </>
        ) : null}

        {manualQueueTracks.length === 0 && contextQueueTracks.length === 0 ? (
          <li className="queue-upnext-empty">
            <span>
              {player.isLoadingAutoplay
                ? "Finding similar tracks from your library…"
                : player.autoplayEnabled && isOnline
                  ? "Autoplay is on · Similar tracks will queue automatically."
                  : "End of queue · Turn on Autoplay or use Play Next to keep listening."}
            </span>
          </li>
        ) : null}
      </ul>
    </div>
  );
}
