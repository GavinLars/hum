import type { Track } from "@hum/domain";
import { type MutableRefObject, useCallback, useEffect, useRef } from "react";
import type { PlaybackQueueState } from "./playback-queue";
import { writePlaybackSession } from "./playback-session-storage";

const SESSION_TIME_PERSIST_INTERVAL_MS = 4000;

export interface UsePlaybackSessionSyncParams {
  readonly profileId: string;
  readonly isSessionOwnerSynced: boolean;
  readonly queueState: PlaybackQueueState;
  readonly tracksById: ReadonlyMap<string, Track>;
  readonly queueStateRef: MutableRefObject<PlaybackQueueState>;
  readonly tracksByIdRef: MutableRefObject<ReadonlyMap<string, Track>>;
  readonly lastKnownTimeRef: MutableRefObject<number>;
  readonly currentTime: number;
  readonly isPlaying: boolean;
  readonly getCurrentAudioTime: () => number;
}

/**
 * Persists PlaybackQueue state and playback position to profile-namespaced localStorage on queue
 * mutations, throttled during playback, immediately on pause, and on `pagehide` / tab hide.
 */
export function usePlaybackSessionSync(
  params: UsePlaybackSessionSyncParams,
): (explicitTime?: number) => void {
  const {
    profileId,
    isSessionOwnerSynced,
    queueState,
    tracksById,
    queueStateRef,
    tracksByIdRef,
    lastKnownTimeRef,
    currentTime,
    isPlaying,
    getCurrentAudioTime,
  } = params;
  const lastTimePersistAtRef = useRef<number>(0);
  const profileIdRef = useRef(profileId);
  profileIdRef.current = profileId;
  const isSessionOwnerSyncedRef = useRef(isSessionOwnerSynced);
  isSessionOwnerSyncedRef.current = isSessionOwnerSynced;

  const persistSessionNow = useCallback(
    (explicitTime?: number): void => {
      if (!isSessionOwnerSyncedRef.current) {
        return;
      }
      const time = explicitTime ?? lastKnownTimeRef.current;
      writePlaybackSession(
        queueStateRef.current,
        tracksByIdRef.current,
        time,
        undefined,
        profileIdRef.current,
      );
      lastTimePersistAtRef.current = Date.now();
    },
    [lastKnownTimeRef, queueStateRef, tracksByIdRef],
  );

  useEffect(() => {
    if (!isSessionOwnerSynced || queueState.queue.trackIds.length === 0) {
      return;
    }
    writePlaybackSession(queueState, tracksById, lastKnownTimeRef.current, undefined, profileId);
    lastTimePersistAtRef.current = Date.now();
  }, [isSessionOwnerSynced, lastKnownTimeRef, profileId, queueState, tracksById]);

  useEffect(() => {
    if (!isSessionOwnerSynced || queueStateRef.current.queue.trackIds.length === 0) {
      return;
    }
    if (!isPlaying) {
      persistSessionNow(currentTime);
      return;
    }
    const now = Date.now();
    if (now - lastTimePersistAtRef.current >= SESSION_TIME_PERSIST_INTERVAL_MS) {
      persistSessionNow(currentTime);
    }
  }, [currentTime, isPlaying, isSessionOwnerSynced, persistSessionNow, queueStateRef]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const flushOnHide = (): void => {
      if (isSessionOwnerSyncedRef.current && queueStateRef.current.queue.trackIds.length > 0) {
        persistSessionNow(getCurrentAudioTime());
      }
    };
    const handleVisibilityChange = (): void => {
      if (document.visibilityState === "hidden") {
        flushOnHide();
      }
    };
    window.addEventListener("pagehide", flushOnHide);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", flushOnHide);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [getCurrentAudioTime, persistSessionNow, queueStateRef]);

  return persistSessionNow;
}
