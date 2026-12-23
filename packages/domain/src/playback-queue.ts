import type { RepeatMode } from "./entities.js";
import {
  type PlaybackQueueState,
  type RandomSource,
  type StartPlaybackQueueOptions,
  appendToQueueHistory,
  createEmptyPlaybackQueueState,
  createPlaybackQueueStateFromParts,
  dedupeQueueTrackIds,
  getCurrentTrackId,
  shuffleArray,
} from "./playback-queue-model.js";

export {
  MAX_QUEUE_HISTORY_ITEMS,
  type PlaybackContextKind,
  PlaybackContextKindSchema,
  type PlaybackContextSource,
  PlaybackContextSourceSchema,
  type PlaybackQueueMetrics,
  type PlaybackQueuePartsInput,
  type PlaybackQueueState,
  type PlaybackQueueUndoReason,
  type PlaybackQueueUndoSnapshot,
  type RandomSource,
  type StartPlaybackQueueOptions,
  computePlaybackQueueMetrics,
  createEmptyPlaybackQueueState,
  createPlaybackQueueStateFromParts,
  createPlaybackQueueUndoSnapshot,
  getCurrentTrackId,
  getUpcomingQueueTrackIds,
  isDestructiveQueueReplacement,
  restorePlaybackQueueSnapshot,
  shuffleArray,
} from "./playback-queue-model.js";

export {
  appendContextTracksToQueue,
  appendTrackToQueue,
  applyFlowOrderToUpcomingQueue,
  clearManualPlaybackQueue,
  clearPlaybackQueue,
  playTrackNext,
  removeTrackFromQueue,
  reorderQueueTrack,
} from "./playback-queue-mutations.js";

/**
 * Starts playback of `startTrackId` within `trackIds` (Play-in-Context).
 * Queues remaining tracks from that context into `Continue Playing From <Context>`
 * while preserving existing manual `Next in Queue` items by default.
 */
export function startPlaybackQueue(
  trackIds: readonly string[],
  startTrackId: string,
  previous: PlaybackQueueState,
  options?: StartPlaybackQueueOptions,
): PlaybackQueueState {
  const uniqueIds = dedupeQueueTrackIds(trackIds);
  if (uniqueIds.length === 0) {
    return createEmptyPlaybackQueueState();
  }

  const startIndex = uniqueIds.indexOf(startTrackId);
  const resolvedStartId = startIndex >= 0 ? startTrackId : uniqueIds[0];
  if (resolvedStartId === undefined) {
    return createEmptyPlaybackQueueState();
  }

  const resolvedIndex = uniqueIds.indexOf(resolvedStartId);
  const shouldShuffle = options?.shuffle ?? previous.queue.shuffled;
  const preserveManualQueue = options?.preserveManualQueue ?? true;
  const random = options?.random ?? Math.random;
  const contextSource = options?.contextSource ?? null;

  const previousCurrentId = getCurrentTrackId(previous.queue);
  const nextHistory =
    previousCurrentId && previousCurrentId !== resolvedStartId
      ? appendToQueueHistory(previous.historyTrackIds, previousCurrentId)
      : previous.historyTrackIds;

  const preservedManual = preserveManualQueue
    ? previous.manualTrackIds.filter((id) => id !== resolvedStartId)
    : [];

  let nextContext: readonly string[];
  if (shouldShuffle) {
    const remainingPool = uniqueIds.filter((id) => id !== resolvedStartId);
    nextContext = shuffleArray(remainingPool, random);
  } else {
    nextContext = resolvedIndex >= 0 ? uniqueIds.slice(resolvedIndex + 1) : [];
  }

  return createPlaybackQueueStateFromParts({
    historyTrackIds: nextHistory,
    currentTrackId: resolvedStartId,
    manualTrackIds: preservedManual,
    contextTrackIds: nextContext,
    originalContextTrackIds: uniqueIds,
    contextSource,
    shuffled: shouldShuffle,
    repeatMode: previous.queue.repeatMode,
  });
}

/**
 * Starts shuffled playback from a context (Album, Artist, Playlist, SmartPlaylist, Vibe, etc.),
 * activating `queue.shuffled = true` and recording canonical `originalContextTrackIds` so
 * toggling Shuffle off restores remaining unplayed tracks cleanly.
 */
export function startShuffledPlaybackQueue(
  trackIds: readonly string[],
  previous: PlaybackQueueState,
  options?: Omit<StartPlaybackQueueOptions, "shuffle">,
): PlaybackQueueState {
  const uniqueIds = dedupeQueueTrackIds(trackIds);
  if (uniqueIds.length === 0) {
    return createEmptyPlaybackQueueState();
  }
  const random = options?.random ?? Math.random;
  const shuffledOrder = shuffleArray(uniqueIds, random);
  const firstId = shuffledOrder[0];
  if (firstId === undefined) {
    return createEmptyPlaybackQueueState();
  }

  const previousCurrentId = getCurrentTrackId(previous.queue);
  const nextHistory =
    previousCurrentId && previousCurrentId !== firstId
      ? appendToQueueHistory(previous.historyTrackIds, previousCurrentId)
      : previous.historyTrackIds;

  const preserveManualQueue = options?.preserveManualQueue ?? true;
  const preservedManual = preserveManualQueue
    ? previous.manualTrackIds.filter((id) => id !== firstId)
    : [];

  return createPlaybackQueueStateFromParts({
    historyTrackIds: nextHistory,
    currentTrackId: firstId,
    manualTrackIds: preservedManual,
    contextTrackIds: shuffledOrder.slice(1),
    originalContextTrackIds: uniqueIds,
    contextSource: options?.contextSource ?? null,
    shuffled: true,
    repeatMode: previous.queue.repeatMode,
  });
}

export function advancePlaybackQueue(
  state: PlaybackQueueState,
  reason: "manual" | "ended",
): PlaybackQueueState {
  const currentId = getCurrentTrackId(state.queue);
  if (!currentId) {
    return state;
  }

  if (reason === "ended" && state.queue.repeatMode === "one") {
    return state;
  }

  const nextManualFirst = state.manualTrackIds[0];
  if (nextManualFirst !== undefined) {
    return createPlaybackQueueStateFromParts({
      historyTrackIds: appendToQueueHistory(state.historyTrackIds, currentId),
      currentTrackId: nextManualFirst,
      manualTrackIds: state.manualTrackIds.slice(1),
      contextTrackIds: state.contextTrackIds,
      originalContextTrackIds: state.originalContextTrackIds,
      contextSource: state.contextSource,
      shuffled: state.queue.shuffled,
      repeatMode: state.queue.repeatMode,
    });
  }

  const nextContextFirst = state.contextTrackIds[0];
  if (nextContextFirst !== undefined) {
    return createPlaybackQueueStateFromParts({
      historyTrackIds: appendToQueueHistory(state.historyTrackIds, currentId),
      currentTrackId: nextContextFirst,
      manualTrackIds: [],
      contextTrackIds: state.contextTrackIds.slice(1),
      originalContextTrackIds: state.originalContextTrackIds,
      contextSource: state.contextSource,
      shuffled: state.queue.shuffled,
      repeatMode: state.queue.repeatMode,
    });
  }

  if (
    state.queue.repeatMode === "all" ||
    (reason === "manual" && state.queue.repeatMode === "one")
  ) {
    const firstHistoryId = state.historyTrackIds[0];
    if (firstHistoryId !== undefined) {
      return createPlaybackQueueStateFromParts({
        historyTrackIds: [],
        currentTrackId: firstHistoryId,
        manualTrackIds: [],
        contextTrackIds: [...state.historyTrackIds.slice(1), currentId],
        originalContextTrackIds: state.originalContextTrackIds,
        contextSource: state.contextSource,
        shuffled: state.queue.shuffled,
        repeatMode: state.queue.repeatMode,
      });
    }
  }

  return state;
}

export function retreatPlaybackQueue(state: PlaybackQueueState): PlaybackQueueState {
  const currentId = getCurrentTrackId(state.queue);
  if (!currentId) {
    return state;
  }

  const prevHistoryId = state.historyTrackIds[state.historyTrackIds.length - 1];
  if (prevHistoryId !== undefined) {
    const remainingHistory = state.historyTrackIds.slice(0, -1);
    const keepInManual = state.manualTrackIds.length > 0;
    return createPlaybackQueueStateFromParts({
      historyTrackIds: remainingHistory,
      currentTrackId: prevHistoryId,
      manualTrackIds: keepInManual ? [currentId, ...state.manualTrackIds] : [],
      contextTrackIds: keepInManual ? state.contextTrackIds : [currentId, ...state.contextTrackIds],
      originalContextTrackIds: state.originalContextTrackIds,
      contextSource: state.contextSource,
      shuffled: state.queue.shuffled,
      repeatMode: state.queue.repeatMode,
    });
  }

  if (state.queue.repeatMode === "all" && state.queue.trackIds.length > 1) {
    const lastId = state.queue.trackIds[state.queue.trackIds.length - 1];
    if (lastId !== undefined && lastId !== currentId) {
      return createPlaybackQueueStateFromParts({
        historyTrackIds: state.queue.trackIds.slice(0, -1),
        currentTrackId: lastId,
        manualTrackIds: [],
        contextTrackIds: [],
        originalContextTrackIds: state.originalContextTrackIds,
        contextSource: state.contextSource,
        shuffled: state.queue.shuffled,
        repeatMode: state.queue.repeatMode,
      });
    }
  }

  return state;
}

export function jumpToQueueIndex(state: PlaybackQueueState, index: number): PlaybackQueueState {
  const { queue } = state;
  if (index < 0 || index >= queue.trackIds.length || index === queue.currentIndex) {
    return state;
  }

  const targetId = queue.trackIds[index];
  const currentId = getCurrentTrackId(queue);
  if (!targetId || !currentId) {
    return state;
  }

  // Clicking a track in History replays it immediately while keeping Up Next intact.
  if (index < queue.currentIndex) {
    const historyWithoutTarget = state.historyTrackIds.filter((id) => id !== targetId);
    return createPlaybackQueueStateFromParts({
      historyTrackIds: appendToQueueHistory(historyWithoutTarget, currentId),
      currentTrackId: targetId,
      manualTrackIds: state.manualTrackIds,
      contextTrackIds: state.contextTrackIds,
      originalContextTrackIds: state.originalContextTrackIds,
      contextSource: state.contextSource,
      shuffled: queue.shuffled,
      repeatMode: queue.repeatMode,
    });
  }

  const manualStart = queue.currentIndex + 1;
  const manualEnd = manualStart + state.manualTrackIds.length;

  // Jumping forward into `Next in Queue`.
  if (index < manualEnd) {
    const offset = index - manualStart;
    const skippedManual = state.manualTrackIds.slice(0, offset);
    return createPlaybackQueueStateFromParts({
      historyTrackIds: [...state.historyTrackIds, currentId, ...skippedManual],
      currentTrackId: targetId,
      manualTrackIds: state.manualTrackIds.slice(offset + 1),
      contextTrackIds: state.contextTrackIds,
      originalContextTrackIds: state.originalContextTrackIds,
      contextSource: state.contextSource,
      shuffled: queue.shuffled,
      repeatMode: queue.repeatMode,
    });
  }

  // Jumping forward into `Continue Playing From <Context>`.
  const contextOffset = index - manualEnd;
  const skippedContext = state.contextTrackIds.slice(0, contextOffset);
  return createPlaybackQueueStateFromParts({
    historyTrackIds: [
      ...state.historyTrackIds,
      currentId,
      ...state.manualTrackIds,
      ...skippedContext,
    ],
    currentTrackId: targetId,
    manualTrackIds: [],
    contextTrackIds: state.contextTrackIds.slice(contextOffset + 1),
    originalContextTrackIds: state.originalContextTrackIds,
    contextSource: state.contextSource,
    shuffled: queue.shuffled,
    repeatMode: queue.repeatMode,
  });
}

export function togglePlaybackShuffle(
  state: PlaybackQueueState,
  random: RandomSource = Math.random,
): PlaybackQueueState {
  const { queue } = state;
  const currentId = getCurrentTrackId(queue);
  if (!currentId) {
    return {
      ...state,
      queue: {
        ...queue,
        shuffled: !queue.shuffled,
      },
    };
  }

  if (!queue.shuffled) {
    const baselineOriginal =
      state.originalContextTrackIds.length > 0
        ? state.originalContextTrackIds
        : [currentId, ...state.contextTrackIds];
    const shuffledContext = shuffleArray(state.contextTrackIds, random);

    return createPlaybackQueueStateFromParts({
      historyTrackIds: state.historyTrackIds,
      currentTrackId: currentId,
      manualTrackIds: state.manualTrackIds,
      contextTrackIds: shuffledContext,
      originalContextTrackIds: baselineOriginal,
      contextSource: state.contextSource,
      shuffled: true,
      repeatMode: queue.repeatMode,
    });
  }

  // Turning Shuffle off restores original context order for remaining unplayed context tracks
  // without disturbing History, Now Playing, or manually queued `Next in Queue` items.
  const remainingSet = new Set(state.contextTrackIds);
  const currentOriginalIndex = state.originalContextTrackIds.indexOf(currentId);
  const restoredFromOriginal: string[] = [];

  if (currentOriginalIndex >= 0) {
    for (let i = currentOriginalIndex + 1; i < state.originalContextTrackIds.length; i += 1) {
      const id = state.originalContextTrackIds[i];
      if (id !== undefined && remainingSet.has(id)) {
        restoredFromOriginal.push(id);
      }
    }
    for (let i = 0; i < currentOriginalIndex; i += 1) {
      const id = state.originalContextTrackIds[i];
      if (id !== undefined && remainingSet.has(id)) {
        restoredFromOriginal.push(id);
      }
    }
  } else {
    for (const id of state.originalContextTrackIds) {
      if (remainingSet.has(id)) {
        restoredFromOriginal.push(id);
      }
    }
  }

  const restoredSet = new Set(restoredFromOriginal);
  const leftoverContext = state.contextTrackIds.filter((id) => !restoredSet.has(id));
  const nextContext = [...restoredFromOriginal, ...leftoverContext];

  return createPlaybackQueueStateFromParts({
    historyTrackIds: state.historyTrackIds,
    currentTrackId: currentId,
    manualTrackIds: state.manualTrackIds,
    contextTrackIds: nextContext,
    originalContextTrackIds: state.originalContextTrackIds,
    contextSource: state.contextSource,
    shuffled: false,
    repeatMode: queue.repeatMode,
  });
}

export function cycleRepeatMode(mode: RepeatMode): RepeatMode {
  switch (mode) {
    case "off":
      return "all";
    case "all":
      return "one";
    case "one":
      return "off";
  }
}

export function togglePlaybackRepeat(state: PlaybackQueueState): PlaybackQueueState {
  return {
    ...state,
    queue: {
      ...state.queue,
      repeatMode: cycleRepeatMode(state.queue.repeatMode),
    },
  };
}
