import {
  type FlowOrderMode,
  MAX_FLOW_ORDER_TRACK_IDS,
  type PlaybackContextSource,
  type Track,
  isTrackHiddenInFamilyMode,
} from "@hum/domain";
import { type MutableRefObject, useCallback, useRef, useState } from "react";
import type { HumApiClient } from "../api/client";
import {
  type PlaybackQueueState,
  applyFlowOrderToUpcomingQueue,
  getCurrentTrackId,
} from "./playback-queue";
import type { QueueUndoController } from "./use-queue-undo";

export interface UseFlowOrderParams {
  readonly apiClient: HumApiClient;
  readonly profileIdRef: MutableRefObject<string>;
  readonly isOnline: boolean;
  readonly familyModeRef: MutableRefObject<boolean>;
  readonly queueStateRef: MutableRefObject<PlaybackQueueState>;
  readonly isPlayingRef: MutableRefObject<boolean>;
  readonly getCurrentAudioTime: () => number;
  readonly undo: QueueUndoController;
  readonly commitQueueState: (next: PlaybackQueueState) => void;
  readonly playTrackFromList: (
    track: Track,
    contextTracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
  readonly setStatusNotice: (message: string | null) => void;
  readonly setErrorMessage: (message: string | null) => void;
}

export interface UseFlowOrderResult {
  readonly isFlowOrdering: boolean;
  readonly flowOrderQueue: (mode?: FlowOrderMode) => Promise<void>;
  readonly playTracksInFlowOrder: (
    contextTracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
    mode?: FlowOrderMode,
  ) => Promise<void>;
}

/**
 * Coordinates server-backed `FlowOrder` transition sequencing for both the active
 * `PlaybackQueue` (keeping the current track anchored with 1-click Undo) and
 * Playlist / SmartPlaylist / Vibe headers (`Play in Flow Order`).
 */
export function useFlowOrder(params: UseFlowOrderParams): UseFlowOrderResult {
  const {
    apiClient,
    profileIdRef,
    isOnline,
    familyModeRef,
    queueStateRef,
    isPlayingRef,
    getCurrentAudioTime,
    undo,
    commitQueueState,
    playTrackFromList,
    setStatusNotice,
    setErrorMessage,
  } = params;

  const [isFlowOrdering, setIsFlowOrdering] = useState(false);
  const inFlightRef = useRef(false);
  const { recordUndo } = undo;

  const flowOrderQueue = useCallback(
    async (mode: FlowOrderMode = "smooth"): Promise<void> => {
      if (inFlightRef.current) {
        return;
      }
      if (!isOnline) {
        setStatusNotice("Smart Flow requires a server connection");
        return;
      }
      const snapshot = queueStateRef.current;
      const currentId = getCurrentTrackId(snapshot.queue);
      if (!currentId) {
        return;
      }
      const upcoming = [...snapshot.manualTrackIds, ...snapshot.contextTrackIds];
      if (upcoming.length < 2) {
        setStatusNotice("Queue needs at least 2 upcoming tracks for Smart Flow");
        return;
      }

      const candidateIds = [currentId, ...upcoming].slice(0, MAX_FLOW_ORDER_TRACK_IDS);
      const requestProfileId = profileIdRef.current;
      inFlightRef.current = true;
      setIsFlowOrdering(true);
      setErrorMessage(null);
      try {
        const result = await apiClient.computeFlowOrder({
          trackIds: candidateIds,
          anchorTrackId: currentId,
          mode,
        });
        if (profileIdRef.current !== requestProfileId) {
          return;
        }
        const latest = queueStateRef.current;
        if (getCurrentTrackId(latest.queue) !== currentId) {
          return;
        }
        const nextState = applyFlowOrderToUpcomingQueue(latest, result.trackIds);
        recordUndo({
          previousState: latest,
          reason: "flow-order",
          message: "Reordered queue with Smart Flow",
          previousTimeSeconds: getCurrentAudioTime(),
          wasPlaying: isPlayingRef.current,
        });
        commitQueueState(nextState);
        const pct = Math.round(result.summary.averageScore * 100);
        setStatusNotice(`Smart Flow applied · ${pct}% transition match`);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Could not compute Smart Flow";
        setErrorMessage(message);
      } finally {
        inFlightRef.current = false;
        setIsFlowOrdering(false);
      }
    },
    [
      apiClient,
      commitQueueState,
      getCurrentAudioTime,
      isOnline,
      isPlayingRef,
      profileIdRef,
      queueStateRef,
      recordUndo,
      setErrorMessage,
      setStatusNotice,
    ],
  );

  const playTracksInFlowOrder = useCallback(
    async (
      contextTracks: readonly Track[],
      contextSource?: PlaybackContextSource | null,
      mode: FlowOrderMode = "smooth",
    ): Promise<void> => {
      if (inFlightRef.current) {
        return;
      }
      const playable = familyModeRef.current
        ? contextTracks.filter((track) => !isTrackHiddenInFamilyMode(track, true))
        : contextTracks;
      if (playable.length === 0) {
        setStatusNotice("No playable tracks in this list");
        return;
      }
      if (playable.length === 1 || !isOnline) {
        const first = playable[0];
        if (first) {
          playTrackFromList(first, playable, contextSource);
        }
        return;
      }

      const trackById = new Map<string, Track>();
      const uniqueIds: string[] = [];
      for (const track of playable) {
        if (!trackById.has(track.id)) {
          trackById.set(track.id, track);
          uniqueIds.push(track.id);
        }
      }
      const boundedIds = uniqueIds.slice(0, MAX_FLOW_ORDER_TRACK_IDS);
      const requestProfileId = profileIdRef.current;

      inFlightRef.current = true;
      setIsFlowOrdering(true);
      setErrorMessage(null);
      try {
        const result = await apiClient.computeFlowOrder({
          trackIds: boundedIds,
          mode,
        });
        if (profileIdRef.current !== requestProfileId) {
          return;
        }
        const ordered: Track[] = [];
        const seen = new Set<string>();
        const activeFamilyMode = familyModeRef.current;
        for (const id of result.trackIds) {
          const track = trackById.get(id);
          if (track && !seen.has(id) && !isTrackHiddenInFamilyMode(track, activeFamilyMode)) {
            seen.add(id);
            ordered.push(track);
          }
        }
        for (const track of playable) {
          if (!seen.has(track.id) && !isTrackHiddenInFamilyMode(track, activeFamilyMode)) {
            seen.add(track.id);
            ordered.push(track);
          }
        }
        const first = ordered[0];
        if (first) {
          playTrackFromList(first, ordered, contextSource);
          const pct = Math.round(result.summary.averageScore * 100);
          setStatusNotice(`Playing in Flow Order · ${pct}% transition match`);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : "Could not compute Smart Flow";
        setErrorMessage(message);
      } finally {
        inFlightRef.current = false;
        setIsFlowOrdering(false);
      }
    },
    [
      apiClient,
      familyModeRef,
      isOnline,
      playTrackFromList,
      profileIdRef,
      setErrorMessage,
      setStatusNotice,
    ],
  );

  return {
    isFlowOrdering,
    flowOrderQueue,
    playTracksInFlowOrder,
  };
}
