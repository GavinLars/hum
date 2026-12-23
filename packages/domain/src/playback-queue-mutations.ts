import {
  type PlaybackContextSource,
  type PlaybackQueueState,
  createEmptyPlaybackQueueState,
  createPlaybackQueueStateFromParts,
  getCurrentTrackId,
} from "./playback-queue-model.js";

/**
 * Adds a Track to the end of `Next in Queue` (before `Continue Playing From <Context>`).
 * Starts playback immediately if the queue is empty.
 */
export function appendTrackToQueue(state: PlaybackQueueState, trackId: string): PlaybackQueueState {
  const currentId = getCurrentTrackId(state.queue);
  if (!currentId) {
    return createPlaybackQueueStateFromParts({
      historyTrackIds: [],
      currentTrackId: trackId,
      manualTrackIds: [],
      contextTrackIds: [],
      originalContextTrackIds: [],
      contextSource: null,
      shuffled: state.queue.shuffled,
      repeatMode: state.queue.repeatMode,
    });
  }

  if (currentId === trackId || state.manualTrackIds.includes(trackId)) {
    return state;
  }

  return createPlaybackQueueStateFromParts({
    historyTrackIds: state.historyTrackIds.filter((id) => id !== trackId),
    currentTrackId: currentId,
    manualTrackIds: [...state.manualTrackIds, trackId],
    contextTrackIds: state.contextTrackIds.filter((id) => id !== trackId),
    originalContextTrackIds: state.originalContextTrackIds,
    contextSource: state.contextSource,
    shuffled: state.queue.shuffled,
    repeatMode: state.queue.repeatMode,
  });
}

/**
 * Inserts (or promotes) a Track at the front of `Next in Queue` so it plays immediately
 * after the current Track. Starts playback immediately if the queue is empty.
 */
export function playTrackNext(state: PlaybackQueueState, trackId: string): PlaybackQueueState {
  const currentId = getCurrentTrackId(state.queue);
  if (!currentId) {
    return createPlaybackQueueStateFromParts({
      historyTrackIds: [],
      currentTrackId: trackId,
      manualTrackIds: [],
      contextTrackIds: [],
      originalContextTrackIds: [],
      contextSource: null,
      shuffled: state.queue.shuffled,
      repeatMode: state.queue.repeatMode,
    });
  }

  if (currentId === trackId) {
    return state;
  }

  const filteredManual = state.manualTrackIds.filter((id) => id !== trackId);
  return createPlaybackQueueStateFromParts({
    historyTrackIds: state.historyTrackIds.filter((id) => id !== trackId),
    currentTrackId: currentId,
    manualTrackIds: [trackId, ...filteredManual],
    contextTrackIds: state.contextTrackIds.filter((id) => id !== trackId),
    originalContextTrackIds: state.originalContextTrackIds,
    contextSource: state.contextSource,
    shuffled: state.queue.shuffled,
    repeatMode: state.queue.repeatMode,
  });
}

export function reorderQueueTrack(
  state: PlaybackQueueState,
  fromIndex: number,
  toIndex: number,
): PlaybackQueueState {
  const { queue } = state;
  const length = queue.trackIds.length;
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    fromIndex >= length ||
    toIndex < 0 ||
    toIndex >= length ||
    fromIndex === toIndex
  ) {
    return state;
  }

  const nextTrackIds = [...queue.trackIds];
  const [moved] = nextTrackIds.splice(fromIndex, 1);
  if (moved === undefined) {
    return state;
  }
  nextTrackIds.splice(toIndex, 0, moved);

  let nextCurrentIndex = queue.currentIndex;
  if (queue.currentIndex >= 0) {
    if (fromIndex === queue.currentIndex) {
      nextCurrentIndex = toIndex;
    } else if (fromIndex < queue.currentIndex && toIndex >= queue.currentIndex) {
      nextCurrentIndex = queue.currentIndex - 1;
    } else if (fromIndex > queue.currentIndex && toIndex <= queue.currentIndex) {
      nextCurrentIndex = queue.currentIndex + 1;
    }
  }

  const nextCurrentId = nextTrackIds[nextCurrentIndex] ?? null;
  if (!nextCurrentId) {
    return createEmptyPlaybackQueueState();
  }

  const nextHistory = nextTrackIds.slice(0, nextCurrentIndex);
  const upNext = nextTrackIds.slice(nextCurrentIndex + 1);

  let nextManualCount: number;
  if (fromIndex === queue.currentIndex) {
    const manualSet = new Set(state.manualTrackIds);
    let contiguous = 0;
    while (contiguous < upNext.length) {
      const candidate = upNext[contiguous];
      if (candidate !== undefined && manualSet.has(candidate)) {
        contiguous += 1;
      } else {
        break;
      }
    }
    nextManualCount = contiguous;
  } else {
    const prevManualStart = queue.currentIndex + 1;
    const prevManualEnd = prevManualStart + state.manualTrackIds.length;
    const wasManual = fromIndex >= prevManualStart && fromIndex < prevManualEnd;
    const baseManualCount = state.manualTrackIds.length - (wasManual ? 1 : 0);
    const landsInManualZone =
      toIndex >= nextCurrentIndex + 1 && toIndex <= nextCurrentIndex + state.manualTrackIds.length;
    nextManualCount = Math.min(upNext.length, baseManualCount + (landsInManualZone ? 1 : 0));
  }

  const nextManual = upNext.slice(0, nextManualCount);
  const nextContext = upNext.slice(nextManualCount);
  const nextOriginalContext = queue.shuffled
    ? state.originalContextTrackIds
    : state.originalContextTrackIds.length > 0
      ? [
          ...state.originalContextTrackIds.filter(
            (id) => !nextContext.includes(id) && !nextManual.includes(id),
          ),
          ...nextContext,
        ]
      : nextContext;

  return createPlaybackQueueStateFromParts({
    historyTrackIds: nextHistory,
    currentTrackId: nextCurrentId,
    manualTrackIds: nextManual,
    contextTrackIds: nextContext,
    originalContextTrackIds: nextOriginalContext,
    contextSource: state.contextSource,
    shuffled: queue.shuffled,
    repeatMode: queue.repeatMode,
  });
}

export function removeTrackFromQueue(
  state: PlaybackQueueState,
  indexToRemove: number,
): PlaybackQueueState {
  const { queue } = state;
  if (indexToRemove < 0 || indexToRemove >= queue.trackIds.length) {
    return state;
  }

  const removedId = queue.trackIds[indexToRemove];
  if (!removedId) {
    return state;
  }

  const currentId = getCurrentTrackId(queue);
  const nextOriginal = state.originalContextTrackIds.filter((id) => id !== removedId);

  if (indexToRemove < queue.currentIndex) {
    return createPlaybackQueueStateFromParts({
      historyTrackIds: state.historyTrackIds.filter((id) => id !== removedId),
      currentTrackId: currentId,
      manualTrackIds: state.manualTrackIds,
      contextTrackIds: state.contextTrackIds,
      originalContextTrackIds: nextOriginal,
      contextSource: state.contextSource,
      shuffled: queue.shuffled,
      repeatMode: queue.repeatMode,
    });
  }

  if (indexToRemove === queue.currentIndex) {
    const nextFromManual = state.manualTrackIds[0];
    if (nextFromManual !== undefined) {
      return createPlaybackQueueStateFromParts({
        historyTrackIds: state.historyTrackIds,
        currentTrackId: nextFromManual,
        manualTrackIds: state.manualTrackIds.slice(1),
        contextTrackIds: state.contextTrackIds,
        originalContextTrackIds: nextOriginal,
        contextSource: state.contextSource,
        shuffled: queue.shuffled,
        repeatMode: queue.repeatMode,
      });
    }
    const nextFromContext = state.contextTrackIds[0];
    if (nextFromContext !== undefined) {
      return createPlaybackQueueStateFromParts({
        historyTrackIds: state.historyTrackIds,
        currentTrackId: nextFromContext,
        manualTrackIds: [],
        contextTrackIds: state.contextTrackIds.slice(1),
        originalContextTrackIds: nextOriginal,
        contextSource: state.contextSource,
        shuffled: queue.shuffled,
        repeatMode: queue.repeatMode,
      });
    }
    const fallbackHistory = state.historyTrackIds[state.historyTrackIds.length - 1];
    if (fallbackHistory !== undefined) {
      return createPlaybackQueueStateFromParts({
        historyTrackIds: state.historyTrackIds.slice(0, -1),
        currentTrackId: fallbackHistory,
        manualTrackIds: [],
        contextTrackIds: [],
        originalContextTrackIds: nextOriginal,
        contextSource: state.contextSource,
        shuffled: queue.shuffled,
        repeatMode: queue.repeatMode,
      });
    }
    return {
      ...createEmptyPlaybackQueueState(),
      queue: {
        trackIds: [],
        currentIndex: -1,
        shuffled: queue.shuffled,
        repeatMode: queue.repeatMode,
      },
    };
  }

  const manualStart = queue.currentIndex + 1;
  const manualEnd = manualStart + state.manualTrackIds.length;
  if (indexToRemove < manualEnd) {
    return createPlaybackQueueStateFromParts({
      historyTrackIds: state.historyTrackIds,
      currentTrackId: currentId,
      manualTrackIds: state.manualTrackIds.filter((id) => id !== removedId),
      contextTrackIds: state.contextTrackIds,
      originalContextTrackIds: nextOriginal,
      contextSource: state.contextSource,
      shuffled: queue.shuffled,
      repeatMode: queue.repeatMode,
    });
  }

  return createPlaybackQueueStateFromParts({
    historyTrackIds: state.historyTrackIds,
    currentTrackId: currentId,
    manualTrackIds: state.manualTrackIds,
    contextTrackIds: state.contextTrackIds.filter((id) => id !== removedId),
    originalContextTrackIds: nextOriginal,
    contextSource: state.contextSource,
    shuffled: queue.shuffled,
    repeatMode: queue.repeatMode,
  });
}

/**
 * Removes only manually queued `Next in Queue` items while leaving History,
 * Now Playing, and `Continue Playing From <Context>` intact.
 */
export function clearManualPlaybackQueue(state: PlaybackQueueState): PlaybackQueueState {
  if (state.manualTrackIds.length === 0) {
    return state;
  }
  const currentId = getCurrentTrackId(state.queue);
  return createPlaybackQueueStateFromParts({
    historyTrackIds: state.historyTrackIds,
    currentTrackId: currentId,
    manualTrackIds: [],
    contextTrackIds: state.contextTrackIds,
    originalContextTrackIds: state.originalContextTrackIds,
    contextSource: state.contextSource,
    shuffled: state.queue.shuffled,
    repeatMode: state.queue.repeatMode,
  });
}

/**
 * Appends continuation Track IDs (such as Autoplay recommendations) to the end of
 * `Continue Playing From <Context>` without disturbing History, Now Playing, or
 * manually queued `Next in Queue` items.
 */
export function appendContextTracksToQueue(
  state: PlaybackQueueState,
  trackIds: readonly string[],
  contextSource?: PlaybackContextSource | null,
): PlaybackQueueState {
  const currentId = getCurrentTrackId(state.queue);
  if (!currentId || trackIds.length === 0) {
    return state;
  }

  const existing = new Set<string>([currentId, ...state.manualTrackIds, ...state.contextTrackIds]);
  const freshIds: string[] = [];
  for (const id of trackIds) {
    if (id.length > 0 && !existing.has(id)) {
      existing.add(id);
      freshIds.push(id);
    }
  }
  if (freshIds.length === 0) {
    return state;
  }

  const nextContextTrackIds = [...state.contextTrackIds, ...freshIds];
  const nextOriginalContextTrackIds = [...state.originalContextTrackIds, ...freshIds];
  const resolvedContextSource =
    state.contextTrackIds.length === 0 && contextSource !== undefined
      ? contextSource
      : (state.contextSource ?? contextSource ?? null);

  return createPlaybackQueueStateFromParts({
    historyTrackIds: state.historyTrackIds,
    currentTrackId: currentId,
    manualTrackIds: state.manualTrackIds,
    contextTrackIds: nextContextTrackIds,
    originalContextTrackIds: nextOriginalContextTrackIds,
    contextSource: resolvedContextSource,
    shuffled: state.queue.shuffled,
    repeatMode: state.queue.repeatMode,
  });
}

/**
 * Removes all other tracks from the PlaybackQueue while keeping the currently
 * active track (if any) at index 0 so playback continues uninterrupted.
 */
export function clearPlaybackQueue(state: PlaybackQueueState): PlaybackQueueState {
  const currentId = getCurrentTrackId(state.queue);
  if (!currentId) {
    return createEmptyPlaybackQueueState();
  }
  return createPlaybackQueueStateFromParts({
    historyTrackIds: [],
    currentTrackId: currentId,
    manualTrackIds: [],
    contextTrackIds: [],
    originalContextTrackIds: [currentId],
    contextSource: null,
    shuffled: state.queue.shuffled,
    repeatMode: state.queue.repeatMode,
  });
}

/**
 * Reorders upcoming tracks (`manualTrackIds` + `contextTrackIds`) into the requested
 * `FlowOrder` sequence while keeping `historyTrackIds` and `currentTrackId` anchored.
 */
export function applyFlowOrderToUpcomingQueue(
  state: PlaybackQueueState,
  orderedTrackIds: readonly string[],
): PlaybackQueueState {
  const currentId = getCurrentTrackId(state.queue);
  if (!currentId) {
    return state;
  }

  const upcomingPool = [...state.manualTrackIds, ...state.contextTrackIds];
  if (upcomingPool.length <= 1) {
    return state;
  }

  const upcomingSet = new Set(upcomingPool);
  const seen = new Set<string>();
  const reorderedUpcoming: string[] = [];

  for (const id of orderedTrackIds) {
    if (id !== currentId && upcomingSet.has(id) && !seen.has(id)) {
      seen.add(id);
      reorderedUpcoming.push(id);
    }
  }
  for (const id of upcomingPool) {
    if (!seen.has(id)) {
      seen.add(id);
      reorderedUpcoming.push(id);
    }
  }

  const keepInManual = state.contextTrackIds.length === 0 && state.manualTrackIds.length > 0;
  return createPlaybackQueueStateFromParts({
    historyTrackIds: state.historyTrackIds,
    currentTrackId: currentId,
    manualTrackIds: keepInManual ? reorderedUpcoming : [],
    contextTrackIds: keepInManual ? [] : reorderedUpcoming,
    originalContextTrackIds: keepInManual ? state.originalContextTrackIds : reorderedUpcoming,
    contextSource: state.contextSource,
    shuffled: false,
    repeatMode: state.queue.repeatMode,
  });
}
