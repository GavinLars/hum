import {
  type StreamAudioVariant,
  type Track,
  hasTrackCleanVariant,
  isTrackHiddenInFamilyMode,
  resolveTrackAudioVariant,
} from "@hum/domain";
import {
  type PlaybackQueueState,
  createPlaybackQueueStateFromParts,
  getCurrentTrackId,
} from "./playback-queue";

export interface FamilyModePruneResult {
  readonly state: PlaybackQueueState;
  readonly changed: boolean;
  readonly currentWasHidden: boolean;
}

/**
 * Resolves the active `StreamAudioVariant` and query options for streaming/prewarming a Track.
 * Passes explicit `variant: "original"` whenever a Track has a CleanVariant and FamilyMode is off
 * so toggling FamilyMode off never races against an in-flight `PATCH /api/settings` write.
 */
export function resolveStreamVariantForPlayer(
  track: Pick<Track, "contentRating" | "cleanVariantKind"> | undefined,
  familyMode: boolean,
): {
  readonly variant: StreamAudioVariant;
  readonly streamOptions: { readonly variant: StreamAudioVariant } | undefined;
} {
  if (!track) {
    return { variant: "original", streamOptions: undefined };
  }
  const variant = resolveTrackAudioVariant(track, familyMode);
  if (variant === "clean") {
    return { variant: "clean", streamOptions: { variant: "clean" } };
  }
  if (hasTrackCleanVariant(track)) {
    return { variant: "original", streamOptions: { variant: "original" } };
  }
  return { variant: "original", streamOptions: undefined };
}

/**
 * Pure helper that strips un-cleaned explicit tracks from a `PlaybackQueueState` when FamilyMode
 * is active, keeping iOS WebKit synchronous `ended` handoffs guaranteed to land on playable tracks.
 */
export function pruneQueueForFamilyMode(
  prev: PlaybackQueueState,
  tracksById: ReadonlyMap<string, Track>,
): FamilyModePruneResult {
  const isPlayableId = (trackId: string): boolean => {
    const track = tracksById.get(trackId);
    return !track || !isTrackHiddenInFamilyMode(track, true);
  };

  const prevCurrentId = getCurrentTrackId(prev.queue);
  const nextHistory = prev.historyTrackIds.filter(isPlayableId);
  const nextManual = prev.manualTrackIds.filter(isPlayableId);
  const nextContext = prev.contextTrackIds.filter(isPlayableId);
  const nextOriginalContext = prev.originalContextTrackIds.filter(isPlayableId);
  const currentHidden = prevCurrentId !== null && !isPlayableId(prevCurrentId);

  if (
    !currentHidden &&
    nextHistory.length === prev.historyTrackIds.length &&
    nextManual.length === prev.manualTrackIds.length &&
    nextContext.length === prev.contextTrackIds.length &&
    nextOriginalContext.length === prev.originalContextTrackIds.length
  ) {
    return { state: prev, changed: false, currentWasHidden: false };
  }

  let nextCurrentId = prevCurrentId;
  if (currentHidden) {
    if (nextManual.length > 0) {
      nextCurrentId = nextManual.shift() ?? null;
    } else if (nextContext.length > 0) {
      nextCurrentId = nextContext.shift() ?? null;
    } else {
      nextCurrentId = null;
    }
  }

  const pruned = createPlaybackQueueStateFromParts({
    historyTrackIds: nextHistory,
    currentTrackId: nextCurrentId,
    manualTrackIds: nextManual,
    contextTrackIds: nextContext,
    originalContextTrackIds: nextOriginalContext,
    shuffled: prev.queue.shuffled,
    repeatMode: prev.queue.repeatMode,
    contextSource: prev.contextSource,
  });

  return {
    state: pruned,
    changed: true,
    currentWasHidden: currentHidden,
  };
}
