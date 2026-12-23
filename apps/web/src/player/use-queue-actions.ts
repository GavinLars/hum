import { type PlaybackContextSource, type Track, isTrackHiddenInFamilyMode } from "@hum/domain";
import { type MutableRefObject, useCallback } from "react";
import type { AudioElementLike } from "./audio-events";
import { pruneQueueForFamilyMode } from "./family-mode-queue";
import type { FlushedPlayEvent, ListeningTracker } from "./listening-tracker";
import {
  type PlaybackQueueState,
  appendTrackToQueue,
  clearManualPlaybackQueue,
  clearPlaybackQueue,
  getCurrentTrackId,
  isDestructiveQueueReplacement,
  jumpToQueueIndex,
  playTrackNext as playTrackNextInQueue,
  removeTrackFromQueue,
  reorderQueueTrack,
  restorePlaybackQueueSnapshot,
  startPlaybackQueue,
  startShuffledPlaybackQueue,
  togglePlaybackRepeat,
  togglePlaybackShuffle,
} from "./playback-queue";
import type { QueuePrewarmScheduler } from "./prewarm-scheduler";
import type { QueueUndoController } from "./use-queue-undo";

function buildReplacementUndoMessage(
  previous: PlaybackQueueState,
  next: PlaybackQueueState,
): string {
  const prevLabel = previous.contextSource?.label;
  const keptManual = next.manualTrackIds.length;
  const base = prevLabel ? `Replaced queue from ${prevLabel}` : "Replaced upcoming queue";
  if (keptManual > 0 && previous.manualTrackIds.length > 0) {
    return `${base} · Kept ${keptManual} queued`;
  }
  return base;
}

export interface UseQueueActionsParams {
  readonly queueStateRef: MutableRefObject<PlaybackQueueState>;
  readonly tracksByIdRef: MutableRefObject<ReadonlyMap<string, Track>>;
  readonly loadedTrackIdRef: MutableRefObject<string | null>;
  readonly autoPlayNextLoadRef: MutableRefObject<boolean>;
  readonly pendingResumeTimeRef: MutableRefObject<number | null>;
  readonly consecutiveOfflineSkipsRef: MutableRefObject<number>;
  readonly listeningTrackerRef: MutableRefObject<ListeningTracker | null>;
  readonly isPlayingRef: MutableRefObject<boolean>;
  readonly familyModeRef: MutableRefObject<boolean>;
  readonly prewarmScheduler: QueuePrewarmScheduler;
  readonly undo: QueueUndoController;
  readonly registerContextTracks: (tracks: readonly Track[], primary?: Track) => void;
  readonly commitQueueState: (next: PlaybackQueueState) => void;
  readonly getOrCreateAudio: () => HTMLAudioElement;
  readonly getCurrentAudioTime: () => number;
  readonly startPlayback: (audio: AudioElementLike) => void;
  readonly emitPlayEvent: (event: FlushedPlayEvent | null, keepalive?: boolean) => void;
  readonly setErrorMessage: (message: string | null) => void;
  readonly setStatusNotice: (message: string | null) => void;
  readonly onBeforeManualTrackSwitch?: (() => void) | undefined;
}

export interface QueueActionHandlers {
  readonly playTrackFromList: (
    track: Track,
    contextTracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
  readonly shuffleTracksFromList: (
    contextTracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
  readonly toggleShuffle: () => void;
  readonly toggleRepeat: () => void;
  readonly jumpToIndex: (index: number) => void;
  readonly enqueueTrack: (track: Track) => void;
  readonly playTrackNext: (track: Track) => void;
  readonly reorderQueue: (fromIndex: number, toIndex: number) => void;
  readonly removeQueueIndex: (index: number) => void;
  readonly clearManualQueue: () => void;
  readonly clearQueue: () => void;
  readonly undoQueueChange: () => void;
}

/**
 * Queue mutation & Play-in-Context action handlers with timed Undo snapshots.
 */
export function useQueueActions(params: UseQueueActionsParams): QueueActionHandlers {
  const {
    queueStateRef,
    tracksByIdRef,
    loadedTrackIdRef,
    autoPlayNextLoadRef,
    pendingResumeTimeRef,
    consecutiveOfflineSkipsRef,
    listeningTrackerRef,
    isPlayingRef,
    familyModeRef,
    prewarmScheduler,
    undo,
    registerContextTracks,
    commitQueueState,
    getOrCreateAudio,
    getCurrentAudioTime,
    startPlayback,
    emitPlayEvent,
    setErrorMessage,
    setStatusNotice,
    onBeforeManualTrackSwitch,
  } = params;
  const { recordUndo, consumeUndo } = undo;

  const applyContextStart = useCallback(
    (nextState: PlaybackQueueState, previousState: PlaybackQueueState): void => {
      const nextTrackId = getCurrentTrackId(nextState.queue);
      if (!nextTrackId) {
        return;
      }
      onBeforeManualTrackSwitch?.();

      if (isDestructiveQueueReplacement(previousState, nextState)) {
        recordUndo({
          previousState,
          reason: "replace-queue",
          message: buildReplacementUndoMessage(previousState, nextState),
          previousTimeSeconds: getCurrentAudioTime(),
          wasPlaying: isPlayingRef.current,
        });
      }

      const audio = getOrCreateAudio();
      if (loadedTrackIdRef.current === nextTrackId) {
        emitPlayEvent(listeningTrackerRef.current?.flush({ completed: false }) ?? null);
        audio.currentTime = 0;
        startPlayback(audio);
        commitQueueState(nextState);
        return;
      }

      autoPlayNextLoadRef.current = true;
      commitQueueState(nextState);
    },
    [
      autoPlayNextLoadRef,
      commitQueueState,
      emitPlayEvent,
      getCurrentAudioTime,
      getOrCreateAudio,
      isPlayingRef,
      listeningTrackerRef,
      loadedTrackIdRef,
      onBeforeManualTrackSwitch,
      recordUndo,
      startPlayback,
    ],
  );

  const playTrackFromList = useCallback(
    (
      track: Track,
      contextTracks: readonly Track[],
      contextSource?: PlaybackContextSource | null,
    ): void => {
      const familyMode = familyModeRef.current;
      const playableContext = familyMode
        ? contextTracks.filter((item) => !isTrackHiddenInFamilyMode(item, true))
        : contextTracks;

      let effectiveTrack = track;
      let skippedTarget = false;
      if (isTrackHiddenInFamilyMode(track, familyMode)) {
        skippedTarget = true;
        const clickedIndex = contextTracks.findIndex((item) => item.id === track.id);
        const nextAfter =
          clickedIndex >= 0
            ? contextTracks
                .slice(clickedIndex + 1)
                .find((item) => !isTrackHiddenInFamilyMode(item, true))
            : undefined;
        const fallback = nextAfter ?? playableContext[0];
        if (!fallback) {
          setStatusNotice("Skipped explicit track — no clean version available in Family Mode");
          return;
        }
        effectiveTrack = fallback;
      }

      consecutiveOfflineSkipsRef.current = 0;
      setErrorMessage(null);
      setStatusNotice(
        skippedTarget ? `Skipped explicit track “${track.metadata.title}” in Family Mode` : null,
      );
      registerContextTracks(playableContext, effectiveTrack);

      const contextIds = playableContext.map((item) => item.id);
      if (!contextIds.includes(effectiveTrack.id)) {
        contextIds.unshift(effectiveTrack.id);
      }

      const previousState = queueStateRef.current;
      const isDjContext = contextSource?.kind === "dj";
      const nextState = startPlaybackQueue(contextIds, effectiveTrack.id, previousState, {
        contextSource: contextSource ?? null,
        ...(isDjContext ? { shuffle: false, preserveManualQueue: false } : {}),
      });
      applyContextStart(nextState, previousState);
    },
    [
      applyContextStart,
      consecutiveOfflineSkipsRef,
      familyModeRef,
      queueStateRef,
      registerContextTracks,
      setErrorMessage,
      setStatusNotice,
    ],
  );

  const shuffleTracksFromList = useCallback(
    (contextTracks: readonly Track[], contextSource?: PlaybackContextSource | null): void => {
      const playableContext = familyModeRef.current
        ? contextTracks.filter((item) => !isTrackHiddenInFamilyMode(item, true))
        : contextTracks;
      if (playableContext.length === 0) {
        if (contextTracks.length > 0 && familyModeRef.current) {
          setStatusNotice("No Family Mode playable tracks in this list");
        }
        return;
      }
      consecutiveOfflineSkipsRef.current = 0;
      setErrorMessage(null);
      setStatusNotice(null);
      registerContextTracks(playableContext);

      const previousState = queueStateRef.current;
      const nextState = startShuffledPlaybackQueue(
        playableContext.map((item) => item.id),
        previousState,
        { contextSource: contextSource ?? null },
      );
      applyContextStart(nextState, previousState);
    },
    [
      applyContextStart,
      consecutiveOfflineSkipsRef,
      familyModeRef,
      queueStateRef,
      registerContextTracks,
      setErrorMessage,
      setStatusNotice,
    ],
  );

  const toggleShuffle = useCallback((): void => {
    commitQueueState(togglePlaybackShuffle(queueStateRef.current));
  }, [commitQueueState, queueStateRef]);

  const toggleRepeat = useCallback((): void => {
    commitQueueState(togglePlaybackRepeat(queueStateRef.current));
  }, [commitQueueState, queueStateRef]);

  const jumpToIndex = useCallback(
    (index: number): void => {
      consecutiveOfflineSkipsRef.current = 0;
      setStatusNotice(null);
      const targetId = queueStateRef.current.queue.trackIds[index];
      if (!targetId) {
        return;
      }
      onBeforeManualTrackSwitch?.();
      if (targetId === loadedTrackIdRef.current) {
        emitPlayEvent(listeningTrackerRef.current?.flush({ completed: false }) ?? null);
        const audio = getOrCreateAudio();
        audio.currentTime = 0;
        startPlayback(audio);
        return;
      }
      autoPlayNextLoadRef.current = true;
      commitQueueState(jumpToQueueIndex(queueStateRef.current, index));
    },
    [
      autoPlayNextLoadRef,
      commitQueueState,
      consecutiveOfflineSkipsRef,
      emitPlayEvent,
      getOrCreateAudio,
      listeningTrackerRef,
      loadedTrackIdRef,
      onBeforeManualTrackSwitch,
      queueStateRef,
      setStatusNotice,
      startPlayback,
    ],
  );

  const enqueueTrack = useCallback(
    (track: Track): void => {
      if (isTrackHiddenInFamilyMode(track, familyModeRef.current)) {
        setStatusNotice(`Skipped explicit track “${track.metadata.title}” in Family Mode`);
        return;
      }
      registerContextTracks([], track);
      const prev = queueStateRef.current;
      if (prev.queue.trackIds.length === 0) {
        autoPlayNextLoadRef.current = true;
      }
      const next = appendTrackToQueue(prev, track.id);
      if (next !== prev) {
        commitQueueState(next);
        setStatusNotice(`Added “${track.metadata.title}” to Queue`);
      }
    },
    [
      autoPlayNextLoadRef,
      commitQueueState,
      familyModeRef,
      queueStateRef,
      registerContextTracks,
      setStatusNotice,
    ],
  );

  const playTrackNext = useCallback(
    (track: Track): void => {
      if (isTrackHiddenInFamilyMode(track, familyModeRef.current)) {
        setStatusNotice(`Skipped explicit track “${track.metadata.title}” in Family Mode`);
        return;
      }
      setErrorMessage(null);
      registerContextTracks([], track);
      const prev = queueStateRef.current;
      if (prev.queue.trackIds.length === 0) {
        autoPlayNextLoadRef.current = true;
      }
      const next = playTrackNextInQueue(prev, track.id);
      if (next !== prev) {
        commitQueueState(next);
        if (prev.queue.trackIds.length > 0) {
          setStatusNotice(`Playing “${track.metadata.title}” next`);
        }
      }
    },
    [
      autoPlayNextLoadRef,
      commitQueueState,
      familyModeRef,
      queueStateRef,
      registerContextTracks,
      setErrorMessage,
      setStatusNotice,
    ],
  );

  const reorderQueue = useCallback(
    (fromIndex: number, toIndex: number): void => {
      commitQueueState(reorderQueueTrack(queueStateRef.current, fromIndex, toIndex));
    },
    [commitQueueState, queueStateRef],
  );

  const removeQueueIndex = useCallback(
    (index: number): void => {
      commitQueueState(removeTrackFromQueue(queueStateRef.current, index));
    },
    [commitQueueState, queueStateRef],
  );

  const clearManualQueue = useCallback((): void => {
    const prev = queueStateRef.current;
    if (prev.manualTrackIds.length === 0) {
      return;
    }
    const count = prev.manualTrackIds.length;
    recordUndo({
      previousState: prev,
      reason: "clear-manual",
      message: `Cleared ${count} queued ${count === 1 ? "track" : "tracks"}`,
      previousTimeSeconds: getCurrentAudioTime(),
      wasPlaying: isPlayingRef.current,
    });
    commitQueueState(clearManualPlaybackQueue(prev));
  }, [commitQueueState, getCurrentAudioTime, isPlayingRef, queueStateRef, recordUndo]);

  const clearQueue = useCallback((): void => {
    const prev = queueStateRef.current;
    const removedCount =
      prev.historyTrackIds.length + prev.manualTrackIds.length + prev.contextTrackIds.length;
    if (removedCount === 0) {
      return;
    }
    prewarmScheduler.cancel();
    onBeforeManualTrackSwitch?.();
    recordUndo({
      previousState: prev,
      reason: "clear-queue",
      message: `Cleared ${removedCount} ${removedCount === 1 ? "track" : "tracks"} from queue`,
      previousTimeSeconds: getCurrentAudioTime(),
      wasPlaying: isPlayingRef.current,
    });
    commitQueueState(clearPlaybackQueue(prev));
  }, [
    commitQueueState,
    getCurrentAudioTime,
    isPlayingRef,
    onBeforeManualTrackSwitch,
    prewarmScheduler,
    queueStateRef,
    recordUndo,
  ]);

  const undoQueueChange = useCallback((): void => {
    const action = consumeUndo();
    if (!action) {
      return;
    }
    const rawRestored = restorePlaybackQueueSnapshot(action.snapshot);
    const restored = familyModeRef.current
      ? pruneQueueForFamilyMode(rawRestored, tracksByIdRef.current).state
      : rawRestored;
    const restoredTrackId = getCurrentTrackId(restored.queue);
    if (restoredTrackId && restoredTrackId !== loadedTrackIdRef.current) {
      onBeforeManualTrackSwitch?.();
      pendingResumeTimeRef.current = action.previousTimeSeconds;
      autoPlayNextLoadRef.current = action.wasPlaying;
    }
    commitQueueState(restored);
    setStatusNotice("Queue restored");
  }, [
    autoPlayNextLoadRef,
    commitQueueState,
    consumeUndo,
    familyModeRef,
    loadedTrackIdRef,
    onBeforeManualTrackSwitch,
    pendingResumeTimeRef,
    setStatusNotice,
    tracksByIdRef,
  ]);

  return {
    playTrackFromList,
    shuffleTracksFromList,
    toggleShuffle,
    toggleRepeat,
    jumpToIndex,
    enqueueTrack,
    playTrackNext,
    reorderQueue,
    removeQueueIndex,
    clearManualQueue,
    clearQueue,
    undoQueueChange,
  };
}
