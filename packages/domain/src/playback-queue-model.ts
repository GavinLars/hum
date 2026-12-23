import { z } from "zod";
import type { PlaybackQueue, RepeatMode } from "./entities.js";

export const MAX_QUEUE_HISTORY_ITEMS = 50;

export const PlaybackContextKindSchema = z.enum([
  "album",
  "artist",
  "playlist",
  "smart-playlist",
  "vibe",
  "radio",
  "dj",
  "library",
  "search",
  "offline",
  "recap",
  "queue",
]);
export type PlaybackContextKind = z.infer<typeof PlaybackContextKindSchema>;

export interface PlaybackContextSource {
  readonly kind: PlaybackContextKind;
  readonly label: string;
}

export const PlaybackContextSourceSchema: z.ZodType<PlaybackContextSource> = z.strictObject({
  kind: PlaybackContextKindSchema,
  label: z.string().trim().min(1).max(200),
});

export interface PlaybackQueueState {
  /** Flat materialized PlaybackQueue (`[...history, current, ...manual, ...context]`). */
  readonly queue: PlaybackQueue;
  /** Already-played Track IDs ordered oldest -> most recent (indices `0 .. currentIndex - 1`). */
  readonly historyTrackIds: readonly string[];
  /** Manually queued `Play Next` / `Add to Queue` Track IDs immediately following `currentIndex`. */
  readonly manualTrackIds: readonly string[];
  /** Remaining Track IDs from the active listening context (`Continue Playing From`). */
  readonly contextTrackIds: readonly string[];
  /** Canonical unshuffled order of the current listening context so disabling Shuffle restores cleanly. */
  readonly originalContextTrackIds: readonly string[];
  /** Listening origin displayed in `Continue Playing From <Context>`. */
  readonly contextSource: PlaybackContextSource | null;
}

export type PlaybackQueueUndoReason =
  | "clear-queue"
  | "clear-manual"
  | "replace-queue"
  | "flow-order";

export interface PlaybackQueueUndoSnapshot {
  readonly previousState: PlaybackQueueState;
  readonly reason: PlaybackQueueUndoReason;
  readonly label: string;
}

export interface PlaybackQueueMetrics {
  readonly historyCount: number;
  readonly hasCurrentTrack: boolean;
  readonly manualUpNextCount: number;
  readonly contextUpNextCount: number;
  readonly upNextCount: number;
  readonly upNextDurationSeconds: number;
}

export type RandomSource = () => number;

export interface StartPlaybackQueueOptions {
  readonly contextSource?: PlaybackContextSource | null | undefined;
  /**
   * Explicitly force shuffle on (`true`) or off (`false`).
   * Omit (`undefined`) to honor `previous.queue.shuffled`.
   */
  readonly shuffle?: boolean | undefined;
  /**
   * Preserve manually queued `Next in Queue` items (default: `true`).
   * Pass `false` for explicit destructive queue replacement.
   */
  readonly preserveManualQueue?: boolean | undefined;
  readonly random?: RandomSource | undefined;
}

export interface PlaybackQueuePartsInput {
  readonly historyTrackIds: readonly string[];
  readonly currentTrackId: string | null;
  readonly manualTrackIds: readonly string[];
  readonly contextTrackIds: readonly string[];
  readonly originalContextTrackIds: readonly string[];
  readonly contextSource: PlaybackContextSource | null;
  readonly shuffled: boolean;
  readonly repeatMode: RepeatMode;
}

export function dedupeQueueTrackIds(
  ids: readonly string[],
  exclude?: ReadonlySet<string>,
): string[] {
  const seen = new Set<string>(exclude);
  const result: string[] = [];
  for (const id of ids) {
    if (id.length > 0 && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

export function appendToQueueHistory(
  historyTrackIds: readonly string[],
  trackId: string | null,
): readonly string[] {
  if (!trackId) {
    return historyTrackIds.slice(-MAX_QUEUE_HISTORY_ITEMS);
  }
  const filtered = historyTrackIds.filter((id) => id !== trackId);
  filtered.push(trackId);
  return filtered.slice(-MAX_QUEUE_HISTORY_ITEMS);
}

/**
 * Canonical builder guaranteeing structural invariants between the sectioned queue arrays
 * (`historyTrackIds`, `currentTrackId`, `manualTrackIds`, `contextTrackIds`) and the flat
 * materialized `PlaybackQueue` consumed by the audio engine, pre-warmer, and MediaSession.
 */
export function createPlaybackQueueStateFromParts(
  parts: PlaybackQueuePartsInput,
): PlaybackQueueState {
  if (!parts.currentTrackId) {
    return {
      queue: {
        trackIds: [],
        currentIndex: -1,
        shuffled: parts.shuffled,
        repeatMode: parts.repeatMode,
      },
      historyTrackIds: [],
      manualTrackIds: [],
      contextTrackIds: [],
      originalContextTrackIds: [],
      contextSource: null,
    };
  }

  const reserved = new Set<string>([parts.currentTrackId]);
  const manualTrackIds = dedupeQueueTrackIds(parts.manualTrackIds, reserved);
  for (const id of manualTrackIds) {
    reserved.add(id);
  }

  const contextTrackIds = dedupeQueueTrackIds(parts.contextTrackIds, reserved);
  for (const id of contextTrackIds) {
    reserved.add(id);
  }

  const dedupedHistory = dedupeQueueTrackIds(parts.historyTrackIds, reserved);
  const historyTrackIds = dedupedHistory.slice(-MAX_QUEUE_HISTORY_ITEMS);

  const trackIds = [
    ...historyTrackIds,
    parts.currentTrackId,
    ...manualTrackIds,
    ...contextTrackIds,
  ];
  const currentIndex = historyTrackIds.length;
  const originalContextTrackIds = dedupeQueueTrackIds(parts.originalContextTrackIds);

  return {
    queue: {
      trackIds,
      currentIndex,
      shuffled: parts.shuffled,
      repeatMode: parts.repeatMode,
    },
    historyTrackIds,
    manualTrackIds,
    contextTrackIds,
    originalContextTrackIds,
    contextSource: parts.contextSource,
  };
}

export function createEmptyPlaybackQueueState(): PlaybackQueueState {
  return {
    queue: {
      trackIds: [],
      currentIndex: -1,
      shuffled: false,
      repeatMode: "off",
    },
    historyTrackIds: [],
    manualTrackIds: [],
    contextTrackIds: [],
    originalContextTrackIds: [],
    contextSource: null,
  };
}

export function shuffleArray<T>(items: readonly T[], random: RandomSource = Math.random): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const current = copy[i];
    const target = copy[j];
    if (current !== undefined && target !== undefined) {
      copy[i] = target;
      copy[j] = current;
    }
  }
  return copy;
}

export function getCurrentTrackId(queue: PlaybackQueue): string | null {
  if (queue.currentIndex < 0 || queue.currentIndex >= queue.trackIds.length) {
    return null;
  }
  return queue.trackIds[queue.currentIndex] ?? null;
}

export function getUpcomingQueueTrackIds(queue: PlaybackQueue, count = 2): readonly string[] {
  if (queue.trackIds.length === 0 || queue.currentIndex < 0 || count <= 0) {
    return [];
  }

  const currentId = getCurrentTrackId(queue);
  const upcoming: string[] = [];
  const seen = new Set<string>(currentId ? [currentId] : []);
  const shouldWrap = queue.repeatMode === "all" || queue.repeatMode === "one";

  for (let offset = 1; offset <= queue.trackIds.length && upcoming.length < count; offset += 1) {
    const rawIndex = queue.currentIndex + offset;
    const nextIndex = shouldWrap ? rawIndex % queue.trackIds.length : rawIndex;
    if (nextIndex >= queue.trackIds.length) {
      break;
    }
    const trackId = queue.trackIds[nextIndex];
    if (trackId && !seen.has(trackId)) {
      seen.add(trackId);
      upcoming.push(trackId);
    }
  }

  return upcoming;
}

export function createPlaybackQueueUndoSnapshot(
  previousState: PlaybackQueueState,
  reason: PlaybackQueueUndoReason,
  label: string,
): PlaybackQueueUndoSnapshot {
  return {
    previousState,
    reason,
    label,
  };
}

export function restorePlaybackQueueSnapshot(
  snapshot: PlaybackQueueUndoSnapshot,
): PlaybackQueueState {
  const { previousState } = snapshot;
  return createPlaybackQueueStateFromParts({
    historyTrackIds: previousState.historyTrackIds,
    currentTrackId: getCurrentTrackId(previousState.queue),
    manualTrackIds: previousState.manualTrackIds,
    contextTrackIds: previousState.contextTrackIds,
    originalContextTrackIds: previousState.originalContextTrackIds,
    contextSource: previousState.contextSource,
    shuffled: previousState.queue.shuffled,
    repeatMode: previousState.queue.repeatMode,
  });
}

export function computePlaybackQueueMetrics(
  state: PlaybackQueueState,
  getDurationSeconds: (trackId: string) => number,
): PlaybackQueueMetrics {
  const manualUpNextCount = state.manualTrackIds.length;
  const contextUpNextCount = state.contextTrackIds.length;
  const upNextCount = manualUpNextCount + contextUpNextCount;
  let upNextDurationSeconds = 0;

  for (const id of state.manualTrackIds) {
    const duration = getDurationSeconds(id);
    if (Number.isFinite(duration) && duration > 0) {
      upNextDurationSeconds += duration;
    }
  }
  for (const id of state.contextTrackIds) {
    const duration = getDurationSeconds(id);
    if (Number.isFinite(duration) && duration > 0) {
      upNextDurationSeconds += duration;
    }
  }

  return {
    historyCount: state.historyTrackIds.length,
    hasCurrentTrack: getCurrentTrackId(state.queue) !== null,
    manualUpNextCount,
    contextUpNextCount,
    upNextCount,
    upNextDurationSeconds,
  };
}

/**
 * Returns true when transitioning from `previous` to `next` dropped at least one
 * previously upcoming (`Next in Queue` or `Continue Playing From`) Track.
 */
export function isDestructiveQueueReplacement(
  previous: PlaybackQueueState,
  next: PlaybackQueueState,
): boolean {
  const prevUpNextCount = previous.manualTrackIds.length + previous.contextTrackIds.length;
  if (prevUpNextCount === 0) {
    return false;
  }
  const nextCurrentId = getCurrentTrackId(next.queue);
  const nextRetained = new Set<string>([
    ...(nextCurrentId ? [nextCurrentId] : []),
    ...next.manualTrackIds,
    ...next.contextTrackIds,
  ]);
  for (const id of previous.manualTrackIds) {
    if (!nextRetained.has(id)) {
      return true;
    }
  }
  for (const id of previous.contextTrackIds) {
    if (!nextRetained.has(id)) {
      return true;
    }
  }
  return false;
}
