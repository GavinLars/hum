import type { PlaybackQueue, RepeatMode } from "@hum/domain";

export interface PlaybackQueueState {
  readonly queue: PlaybackQueue;
  /** Preserves original unshuffled order so disabling shuffle restores context cleanly. */
  readonly originalTrackIds: readonly string[];
}

export type RandomSource = () => number;

export function createEmptyPlaybackQueueState(): PlaybackQueueState {
  return {
    queue: {
      trackIds: [],
      currentIndex: -1,
      shuffled: false,
      repeatMode: "off",
    },
    originalTrackIds: [],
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

export function startPlaybackQueue(
  trackIds: readonly string[],
  startTrackId: string,
  previous: PlaybackQueueState,
  random: RandomSource = Math.random,
): PlaybackQueueState {
  const uniqueIds = Array.from(new Set(trackIds));
  if (uniqueIds.length === 0) {
    return createEmptyPlaybackQueueState();
  }

  const startIndex = uniqueIds.indexOf(startTrackId);
  const resolvedStartId = startIndex >= 0 ? startTrackId : uniqueIds[0];
  if (resolvedStartId === undefined) {
    return createEmptyPlaybackQueueState();
  }

  if (previous.queue.shuffled) {
    const rest = uniqueIds.filter((id) => id !== resolvedStartId);
    const shuffledIds = [resolvedStartId, ...shuffleArray(rest, random)];
    return {
      queue: {
        trackIds: shuffledIds,
        currentIndex: 0,
        shuffled: true,
        repeatMode: previous.queue.repeatMode,
      },
      originalTrackIds: uniqueIds,
    };
  }

  const index = uniqueIds.indexOf(resolvedStartId);
  return {
    queue: {
      trackIds: uniqueIds,
      currentIndex: index >= 0 ? index : 0,
      shuffled: false,
      repeatMode: previous.queue.repeatMode,
    },
    originalTrackIds: uniqueIds,
  };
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

export function advancePlaybackQueue(
  state: PlaybackQueueState,
  reason: "manual" | "ended",
): PlaybackQueueState {
  const { queue } = state;
  if (queue.trackIds.length === 0 || queue.currentIndex < 0) {
    return state;
  }

  if (reason === "ended" && queue.repeatMode === "one") {
    return state;
  }

  const nextIndex = queue.currentIndex + 1;
  if (nextIndex < queue.trackIds.length) {
    return {
      ...state,
      queue: {
        ...queue,
        currentIndex: nextIndex,
      },
    };
  }

  if (queue.repeatMode === "all" || (reason === "manual" && queue.repeatMode === "one")) {
    return {
      ...state,
      queue: {
        ...queue,
        currentIndex: 0,
      },
    };
  }

  return state;
}

export function retreatPlaybackQueue(state: PlaybackQueueState): PlaybackQueueState {
  const { queue } = state;
  if (queue.trackIds.length === 0 || queue.currentIndex < 0) {
    return state;
  }

  const prevIndex = queue.currentIndex - 1;
  if (prevIndex >= 0) {
    return {
      ...state,
      queue: {
        ...queue,
        currentIndex: prevIndex,
      },
    };
  }

  if (queue.repeatMode === "all") {
    return {
      ...state,
      queue: {
        ...queue,
        currentIndex: queue.trackIds.length - 1,
      },
    };
  }

  return state;
}

export function jumpToQueueIndex(state: PlaybackQueueState, index: number): PlaybackQueueState {
  const { queue } = state;
  if (index < 0 || index >= queue.trackIds.length) {
    return state;
  }
  return {
    ...state,
    queue: {
      ...queue,
      currentIndex: index,
    },
  };
}

export function togglePlaybackShuffle(
  state: PlaybackQueueState,
  random: RandomSource = Math.random,
): PlaybackQueueState {
  const { queue, originalTrackIds } = state;
  if (queue.trackIds.length === 0) {
    return {
      ...state,
      queue: {
        ...queue,
        shuffled: !queue.shuffled,
      },
    };
  }

  const currentId = getCurrentTrackId(queue);

  if (!queue.shuffled) {
    const rest = currentId ? queue.trackIds.filter((id) => id !== currentId) : queue.trackIds;
    const shuffledIds = currentId
      ? [currentId, ...shuffleArray(rest, random)]
      : shuffleArray(rest, random);
    return {
      queue: {
        ...queue,
        trackIds: shuffledIds,
        currentIndex: currentId ? 0 : queue.currentIndex,
        shuffled: true,
      },
      originalTrackIds: originalTrackIds.length > 0 ? originalTrackIds : queue.trackIds,
    };
  }

  const restored = originalTrackIds.length > 0 ? originalTrackIds : queue.trackIds;
  const restoredIndex = currentId ? restored.indexOf(currentId) : -1;
  return {
    queue: {
      ...queue,
      trackIds: restored,
      currentIndex: restoredIndex >= 0 ? restoredIndex : restored.length > 0 ? 0 : -1,
      shuffled: false,
    },
    originalTrackIds: restored,
  };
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

export function appendTrackToQueue(state: PlaybackQueueState, trackId: string): PlaybackQueueState {
  if (state.queue.trackIds.includes(trackId)) {
    return state;
  }
  const nextTrackIds = [...state.queue.trackIds, trackId];
  const nextOriginal = [...state.originalTrackIds, trackId];
  return {
    queue: {
      ...state.queue,
      trackIds: nextTrackIds,
      currentIndex: state.queue.currentIndex === -1 ? 0 : state.queue.currentIndex,
    },
    originalTrackIds: nextOriginal,
  };
}

export function reorderQueueTrack(
  state: PlaybackQueueState,
  fromIndex: number,
  toIndex: number,
): PlaybackQueueState {
  const { queue, originalTrackIds } = state;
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

  return {
    queue: {
      ...queue,
      trackIds: nextTrackIds,
      currentIndex: nextCurrentIndex,
    },
    originalTrackIds: queue.shuffled ? originalTrackIds : nextTrackIds,
  };
}

export function playTrackNext(state: PlaybackQueueState, trackId: string): PlaybackQueueState {
  const { queue, originalTrackIds } = state;
  if (queue.trackIds.length === 0 || queue.currentIndex < 0) {
    return {
      queue: {
        ...queue,
        trackIds: [trackId],
        currentIndex: 0,
      },
      originalTrackIds: [trackId],
    };
  }

  const existingIndex = queue.trackIds.indexOf(trackId);
  if (existingIndex === queue.currentIndex) {
    return state;
  }

  if (existingIndex >= 0) {
    const targetIndex =
      existingIndex < queue.currentIndex ? queue.currentIndex : queue.currentIndex + 1;
    return reorderQueueTrack(state, existingIndex, targetIndex);
  }

  const insertIndex = queue.currentIndex + 1;
  const nextTrackIds = [
    ...queue.trackIds.slice(0, insertIndex),
    trackId,
    ...queue.trackIds.slice(insertIndex),
  ];

  let nextOriginal: readonly string[];
  if (queue.shuffled) {
    const currentId = getCurrentTrackId(queue);
    const currentOrigIndex = currentId ? originalTrackIds.indexOf(currentId) : -1;
    const filteredOriginal = originalTrackIds.filter((id) => id !== trackId);
    if (currentOrigIndex >= 0) {
      const origInsertIndex = Math.min(currentOrigIndex + 1, filteredOriginal.length);
      nextOriginal = [
        ...filteredOriginal.slice(0, origInsertIndex),
        trackId,
        ...filteredOriginal.slice(origInsertIndex),
      ];
    } else {
      nextOriginal = [...filteredOriginal, trackId];
    }
  } else {
    nextOriginal = nextTrackIds;
  }

  return {
    queue: {
      ...queue,
      trackIds: nextTrackIds,
      currentIndex: queue.currentIndex,
    },
    originalTrackIds: nextOriginal,
  };
}

export function removeTrackFromQueue(
  state: PlaybackQueueState,
  indexToRemove: number,
): PlaybackQueueState {
  const { queue, originalTrackIds } = state;
  if (indexToRemove < 0 || indexToRemove >= queue.trackIds.length) {
    return state;
  }

  const removedId = queue.trackIds[indexToRemove];
  const nextTrackIds = queue.trackIds.filter((_, idx) => idx !== indexToRemove);
  const nextOriginal = originalTrackIds.filter((id) => id !== removedId);

  if (nextTrackIds.length === 0) {
    return {
      queue: {
        ...queue,
        trackIds: [],
        currentIndex: -1,
      },
      originalTrackIds: [],
    };
  }

  let nextCurrentIndex = queue.currentIndex;
  if (indexToRemove < queue.currentIndex) {
    nextCurrentIndex = queue.currentIndex - 1;
  } else if (indexToRemove === queue.currentIndex) {
    nextCurrentIndex = Math.min(queue.currentIndex, nextTrackIds.length - 1);
  }

  return {
    queue: {
      ...queue,
      trackIds: nextTrackIds,
      currentIndex: nextCurrentIndex,
    },
    originalTrackIds: nextOriginal,
  };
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
  return {
    queue: {
      ...state.queue,
      trackIds: [currentId],
      currentIndex: 0,
    },
    originalTrackIds: [currentId],
  };
}
