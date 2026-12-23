import type { Track } from "@hum/domain";
import { type MutableRefObject, useCallback, useEffect, useRef, useState } from "react";
import type { FlushedPlayEvent, ListeningTracker } from "./listening-tracker";
import {
  type PlaybackQueueState,
  createEmptyPlaybackQueueState,
  getCurrentTrackId,
} from "./playback-queue";
import {
  type PersistedPlaybackSession,
  clearPlaybackSession,
  readPlaybackSession,
} from "./playback-session-storage";
import { usePlaybackSessionSync } from "./use-playback-session-sync";

export interface InitialProfilePlaybackSession {
  readonly session: PersistedPlaybackSession | null;
  readonly queueState: PlaybackQueueState;
  readonly tracksById: ReadonlyMap<string, Track>;
  readonly currentTime: number;
  readonly duration: number;
  readonly pendingResumeTime: number | null;
}

export function buildTracksMapFromSession(
  session: PersistedPlaybackSession | null,
): ReadonlyMap<string, Track> {
  const map = new Map<string, Track>();
  if (session) {
    for (const track of session.tracks) {
      map.set(track.id, track);
    }
  }
  return map;
}

export function readInitialProfilePlaybackSession(
  profileId: string,
): InitialProfilePlaybackSession {
  const session = readPlaybackSession(undefined, profileId);
  const queueState = session ? session.queueState : createEmptyPlaybackQueueState();
  const tracksById = buildTracksMapFromSession(session);
  const currentId = getCurrentTrackId(queueState.queue);
  const currentTrack = currentId ? tracksById.get(currentId) : undefined;
  const currentTime = session?.currentTime ?? 0;

  return {
    session,
    queueState,
    tracksById,
    currentTime,
    duration: currentTrack?.durationSeconds ?? 0,
    pendingResumeTime: currentTime > 0 ? currentTime : null,
  };
}

export interface UseProfilePlaybackSessionParams {
  readonly profileId: string;
  readonly queueState: PlaybackQueueState;
  readonly tracksById: ReadonlyMap<string, Track>;
  readonly queueStateRef: MutableRefObject<PlaybackQueueState>;
  readonly tracksByIdRef: MutableRefObject<ReadonlyMap<string, Track>>;
  readonly lastKnownTimeRef: MutableRefObject<number>;
  readonly pendingResumeTimeRef: MutableRefObject<number | null>;
  readonly listeningTrackerRef: MutableRefObject<ListeningTracker | null>;
  readonly currentTime: number;
  readonly isPlaying: boolean;
  readonly getCurrentAudioTime: () => number;
  readonly commitQueueState: (next: PlaybackQueueState) => void;
  readonly setTracksById: (next: ReadonlyMap<string, Track>) => void;
  readonly setCurrentTime: (seconds: number) => void;
  readonly setDuration: (seconds: number) => void;
  readonly stopAudioTransport: () => void;
  readonly emitPlayEvent: (event: FlushedPlayEvent | null, keepalive?: boolean) => void;
}

export interface ProfilePlaybackSessionController {
  readonly persistSessionNow: (explicitTime?: number) => void;
  readonly prepareForProfileSwitch: () => void;
  readonly clearCurrentProfileSession: () => void;
}

/**
 * Coordinates profile-scoped playback session persistence, pre-switch flushing,
 * and clean queue/transport swapping whenever the active Profile changes.
 */
export function useProfilePlaybackSession(
  params: UseProfilePlaybackSessionParams,
): ProfilePlaybackSessionController {
  const {
    profileId,
    queueState,
    tracksById,
    queueStateRef,
    tracksByIdRef,
    lastKnownTimeRef,
    pendingResumeTimeRef,
    listeningTrackerRef,
    currentTime,
    isPlaying,
    getCurrentAudioTime,
    commitQueueState,
    setTracksById,
    setCurrentTime,
    setDuration,
    stopAudioTransport,
    emitPlayEvent,
  } = params;

  const profileIdRef = useRef(profileId);
  profileIdRef.current = profileId;
  const [queueProfileId, setQueueProfileId] = useState(profileId);

  const persistSessionNow = usePlaybackSessionSync({
    profileId,
    isSessionOwnerSynced: queueProfileId === profileId,
    queueState,
    tracksById,
    queueStateRef,
    tracksByIdRef,
    lastKnownTimeRef,
    currentTime,
    isPlaying,
    getCurrentAudioTime,
  });

  const prepareForProfileSwitch = useCallback((): void => {
    persistSessionNow(getCurrentAudioTime());
    emitPlayEvent(
      listeningTrackerRef.current?.flush({ completed: false, resetTrack: false }) ?? null,
    );
  }, [emitPlayEvent, getCurrentAudioTime, listeningTrackerRef, persistSessionNow]);

  const clearCurrentProfileSession = useCallback((): void => {
    clearPlaybackSession(undefined, profileIdRef.current);
  }, []);

  // Swap playback session cleanly whenever the active Profile changes without overwriting the old Profile's session.
  useEffect(() => {
    if (queueProfileId === profileId) {
      return;
    }
    listeningTrackerRef.current?.flush({ completed: false, resetTrack: true });
    stopAudioTransport();
    const next = readInitialProfilePlaybackSession(profileId);

    tracksByIdRef.current = next.tracksById;
    setTracksById(next.tracksById);
    lastKnownTimeRef.current = next.currentTime;
    pendingResumeTimeRef.current = next.pendingResumeTime;
    setCurrentTime(next.currentTime);
    setDuration(next.duration);
    commitQueueState(next.queueState);
    setQueueProfileId(profileId);
  }, [
    commitQueueState,
    lastKnownTimeRef,
    listeningTrackerRef,
    pendingResumeTimeRef,
    profileId,
    queueProfileId,
    setCurrentTime,
    setDuration,
    setTracksById,
    stopAudioTransport,
    tracksByIdRef,
  ]);

  return {
    persistSessionNow,
    prepareForProfileSwitch,
    clearCurrentProfileSession,
  };
}
