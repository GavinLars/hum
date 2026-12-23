import type { PlaybackQueueMetrics, Track } from "@hum/domain";
import { useMemo } from "react";
import {
  type PlaybackQueueState,
  computePlaybackQueueMetrics,
  getCurrentTrackId,
} from "./playback-queue";

function resolveTracksByIds(
  ids: readonly string[],
  tracksById: ReadonlyMap<string, Track>,
): readonly Track[] {
  const list: Track[] = [];
  for (const id of ids) {
    const track = tracksById.get(id);
    if (track) {
      list.push(track);
    }
  }
  return list;
}

export interface DerivedQueueTracks {
  readonly currentTrackId: string | null;
  readonly currentTrack: Track | null;
  readonly queuedTracks: readonly Track[];
  readonly historyTracks: readonly Track[];
  readonly manualQueueTracks: readonly Track[];
  readonly contextQueueTracks: readonly Track[];
  readonly queueMetrics: PlaybackQueueMetrics;
}

export function useDerivedQueueTracks(
  queueState: PlaybackQueueState,
  tracksById: ReadonlyMap<string, Track>,
): DerivedQueueTracks {
  const currentTrackId = getCurrentTrackId(queueState.queue);
  const currentTrack = currentTrackId ? (tracksById.get(currentTrackId) ?? null) : null;

  const queuedTracks = useMemo(
    () => resolveTracksByIds(queueState.queue.trackIds, tracksById),
    [queueState.queue.trackIds, tracksById],
  );
  const historyTracks = useMemo(
    () => resolveTracksByIds(queueState.historyTrackIds, tracksById),
    [queueState.historyTrackIds, tracksById],
  );
  const manualQueueTracks = useMemo(
    () => resolveTracksByIds(queueState.manualTrackIds, tracksById),
    [queueState.manualTrackIds, tracksById],
  );
  const contextQueueTracks = useMemo(
    () => resolveTracksByIds(queueState.contextTrackIds, tracksById),
    [queueState.contextTrackIds, tracksById],
  );
  const queueMetrics = useMemo(
    () => computePlaybackQueueMetrics(queueState, (id) => tracksById.get(id)?.durationSeconds ?? 0),
    [queueState, tracksById],
  );

  return {
    currentTrackId,
    currentTrack,
    queuedTracks,
    historyTracks,
    manualQueueTracks,
    contextQueueTracks,
    queueMetrics,
  };
}
