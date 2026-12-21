import type { PlaybackQueueUndoReason, PlaybackQueueUndoSnapshot } from "@hum/domain";
import { createPlaybackQueueUndoSnapshot } from "@hum/domain";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PlaybackQueueState } from "./playback-queue";

export const DEFAULT_QUEUE_UNDO_TIMEOUT_MS = 6500;

export interface QueueUndoAction {
  readonly id: number;
  readonly message: string;
  readonly snapshot: PlaybackQueueUndoSnapshot;
  readonly previousTimeSeconds: number;
  readonly wasPlaying: boolean;
}

export interface QueueUndoController {
  readonly undoAction: QueueUndoAction | null;
  recordUndo(params: {
    readonly previousState: PlaybackQueueState;
    readonly reason: PlaybackQueueUndoReason;
    readonly message: string;
    readonly previousTimeSeconds: number;
    readonly wasPlaying: boolean;
  }): void;
  consumeUndo(): QueueUndoAction | null;
  dismissUndo(): void;
}

/**
 * Manages the timed Undo toast state (default 6.5s) for destructive PlaybackQueue
 * mutations (`Clear Queue`, `Clear Next in Queue`, or destructive context replacement).
 */
export function useQueueUndo(
  timeoutMs: number = DEFAULT_QUEUE_UNDO_TIMEOUT_MS,
): QueueUndoController {
  const [undoAction, setUndoAction] = useState<QueueUndoAction | null>(null);
  const undoActionRef = useRef<QueueUndoAction | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nextIdRef = useRef(1);

  const clearTimer = useCallback((): void => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const dismissUndo = useCallback((): void => {
    clearTimer();
    undoActionRef.current = null;
    setUndoAction(null);
  }, [clearTimer]);

  const recordUndo = useCallback(
    (params: {
      readonly previousState: PlaybackQueueState;
      readonly reason: PlaybackQueueUndoReason;
      readonly message: string;
      readonly previousTimeSeconds: number;
      readonly wasPlaying: boolean;
    }): void => {
      clearTimer();
      const id = nextIdRef.current;
      nextIdRef.current += 1;
      const action: QueueUndoAction = {
        id,
        message: params.message,
        snapshot: createPlaybackQueueUndoSnapshot(
          params.previousState,
          params.reason,
          params.message,
        ),
        previousTimeSeconds: params.previousTimeSeconds,
        wasPlaying: params.wasPlaying,
      };
      undoActionRef.current = action;
      setUndoAction(action);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        if (undoActionRef.current?.id === id) {
          undoActionRef.current = null;
          setUndoAction(null);
        }
      }, timeoutMs);
    },
    [clearTimer, timeoutMs],
  );

  const consumeUndo = useCallback((): QueueUndoAction | null => {
    const current = undoActionRef.current;
    if (!current) {
      return null;
    }
    clearTimer();
    undoActionRef.current = null;
    setUndoAction(null);
    return current;
  }, [clearTimer]);

  useEffect(() => {
    return () => {
      clearTimer();
    };
  }, [clearTimer]);

  return {
    undoAction,
    recordUndo,
    consumeUndo,
    dismissUndo,
  };
}
