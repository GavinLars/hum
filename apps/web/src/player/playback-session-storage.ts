import {
  DEFAULT_PROFILE_ID,
  PlaybackContextSourceSchema,
  RepeatModeSchema,
  type Track,
  TrackSchema,
  createPlaybackQueueStateFromParts,
} from "@hum/domain";
import { z } from "zod";
import type { KeyValueStorageLike } from "./eq-storage";
import type { PlaybackQueueState } from "./playback-queue";

export const PLAYBACK_SESSION_STORAGE_KEY = "hum:playback:session-v1";
const MAX_PERSISTED_QUEUE_TRACKS = 200;

export function getPlaybackSessionStorageKey(profileId: string = DEFAULT_PROFILE_ID): string {
  const normalized = profileId.trim();
  const safeId = normalized.length > 0 ? normalized : DEFAULT_PROFILE_ID;
  return `${PLAYBACK_SESSION_STORAGE_KEY}:${safeId}`;
}

export interface PersistedPlaybackSession {
  readonly queueState: PlaybackQueueState;
  readonly currentTime: number;
  readonly tracks: readonly Track[];
}

const StoredPlaybackSessionSchema = z.strictObject({
  trackIds: z.array(z.string().min(1)).max(MAX_PERSISTED_QUEUE_TRACKS),
  originalTrackIds: z.array(z.string().min(1)).max(MAX_PERSISTED_QUEUE_TRACKS),
  originalContextTrackIds: z.array(z.string().min(1)).max(MAX_PERSISTED_QUEUE_TRACKS).optional(),
  manualUpNextCount: z.number().int().min(0).max(MAX_PERSISTED_QUEUE_TRACKS).optional(),
  contextSource: PlaybackContextSourceSchema.nullable().optional(),
  currentIndex: z.number().int().min(-1),
  shuffled: z.boolean(),
  repeatMode: RepeatModeSchema,
  currentTime: z.number().finite().min(0),
  tracks: z.array(TrackSchema).max(MAX_PERSISTED_QUEUE_TRACKS),
});

interface RemovableStorageLike extends KeyValueStorageLike {
  removeItem(key: string): void;
}

function resolveStorage(explicit?: RemovableStorageLike | null): RemovableStorageLike | null {
  if (explicit !== undefined) {
    return explicit;
  }
  if (typeof globalThis.localStorage === "undefined") {
    return null;
  }
  return globalThis.localStorage;
}

function sliceWindowAroundCurrent(
  trackIds: readonly string[],
  currentIndex: number,
  maxItems: number,
): { readonly trackIds: readonly string[]; readonly currentIndex: number } {
  if (trackIds.length <= maxItems) {
    return { trackIds, currentIndex };
  }
  const safeCurrent = Math.max(0, Math.min(currentIndex, trackIds.length - 1));
  const half = Math.floor(maxItems / 2);
  let start = Math.max(0, safeCurrent - half);
  if (start + maxItems > trackIds.length) {
    start = Math.max(0, trackIds.length - maxItems);
  }
  const sliced = trackIds.slice(start, start + maxItems);
  return {
    trackIds: sliced,
    currentIndex: currentIndex >= 0 ? safeCurrent - start : -1,
  };
}

export function readPlaybackSession(
  storage?: RemovableStorageLike | null,
  profileId: string = DEFAULT_PROFILE_ID,
): PersistedPlaybackSession | null {
  const target = resolveStorage(storage);
  if (!target) {
    return null;
  }
  try {
    const namespacedKey = getPlaybackSessionStorageKey(profileId);
    const raw =
      target.getItem(namespacedKey) ??
      (profileId === DEFAULT_PROFILE_ID ? target.getItem(PLAYBACK_SESSION_STORAGE_KEY) : null);
    if (!raw) {
      return null;
    }
    const parsedJson: unknown = JSON.parse(raw);
    const parsed = StoredPlaybackSessionSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return null;
    }

    const {
      trackIds,
      originalTrackIds,
      originalContextTrackIds,
      manualUpNextCount,
      contextSource,
      currentIndex,
      shuffled,
      repeatMode,
      currentTime,
      tracks,
    } = parsed.data;
    if (trackIds.length === 0) {
      return null;
    }

    const tracksById = new Map<string, Track>();
    for (const track of tracks) {
      tracksById.set(track.id, track);
    }

    const validTrackIds = trackIds.filter((id) => tracksById.has(id));
    if (validTrackIds.length === 0) {
      return null;
    }

    const targetCurrentId =
      currentIndex >= 0 && currentIndex < trackIds.length ? (trackIds[currentIndex] ?? null) : null;
    const resolvedIndex = targetCurrentId ? validTrackIds.indexOf(targetCurrentId) : 0;
    const safeIndex = resolvedIndex >= 0 ? resolvedIndex : 0;
    const activeTrackId = validTrackIds[safeIndex] ?? null;
    const activeTrack = activeTrackId ? tracksById.get(activeTrackId) : undefined;
    const maxTime =
      activeTrack && activeTrack.durationSeconds > 0 ? activeTrack.durationSeconds : currentTime;
    const clampedTime = Math.max(0, Math.min(currentTime, maxTime));

    const historyTrackIds = validTrackIds.slice(0, safeIndex);
    const upNextIds = validTrackIds.slice(safeIndex + 1);
    const safeManualCount = Math.min(manualUpNextCount ?? 0, upNextIds.length);
    const manualTrackIds = upNextIds.slice(0, safeManualCount);
    const contextTrackIds = upNextIds.slice(safeManualCount);

    const rawOriginal = originalContextTrackIds ?? originalTrackIds;
    const validOriginalIds = rawOriginal.filter((id) => tracksById.has(id));

    const queueState = createPlaybackQueueStateFromParts({
      historyTrackIds,
      currentTrackId: activeTrackId,
      manualTrackIds,
      contextTrackIds,
      originalContextTrackIds: validOriginalIds.length > 0 ? validOriginalIds : validTrackIds,
      contextSource: contextSource ?? null,
      shuffled,
      repeatMode,
    });

    return {
      queueState,
      currentTime: clampedTime,
      tracks: queueState.queue.trackIds
        .map((id) => tracksById.get(id))
        .filter((item): item is Track => item !== undefined),
    };
  } catch {
    return null;
  }
}

export function writePlaybackSession(
  queueState: PlaybackQueueState,
  tracksById: ReadonlyMap<string, Track>,
  currentTime: number,
  storage?: RemovableStorageLike | null,
  profileId: string = DEFAULT_PROFILE_ID,
): void {
  const target = resolveStorage(storage);
  if (!target) {
    return;
  }
  const { queue, manualTrackIds, originalContextTrackIds, contextSource } = queueState;
  if (queue.trackIds.length === 0 || queue.currentIndex < 0) {
    clearPlaybackSession(target, profileId);
    return;
  }

  const windowed = sliceWindowAroundCurrent(
    queue.trackIds,
    queue.currentIndex,
    MAX_PERSISTED_QUEUE_TRACKS,
  );
  const includedSet = new Set(windowed.trackIds);
  const persistedTracks: Track[] = [];
  for (const id of windowed.trackIds) {
    const track = tracksById.get(id);
    if (track) {
      persistedTracks.push(track);
    }
  }
  if (persistedTracks.length === 0) {
    return;
  }

  const windowedUpNextCount = Math.max(0, windowed.trackIds.length - windowed.currentIndex - 1);
  const persistedManualCount = Math.min(manualTrackIds.length, windowedUpNextCount);
  const windowedOriginal = originalContextTrackIds.filter((id) => includedSet.has(id));
  const safeOriginal = windowedOriginal.length > 0 ? windowedOriginal : windowed.trackIds;
  const safeTime = Number.isFinite(currentTime) && currentTime >= 0 ? currentTime : 0;

  const payload = {
    trackIds: windowed.trackIds,
    originalTrackIds: safeOriginal,
    originalContextTrackIds: safeOriginal,
    manualUpNextCount: persistedManualCount,
    contextSource,
    currentIndex: windowed.currentIndex,
    shuffled: queue.shuffled,
    repeatMode: queue.repeatMode,
    currentTime: Math.round(safeTime * 100) / 100,
    tracks: persistedTracks,
  };

  const validated = StoredPlaybackSessionSchema.safeParse(payload);
  if (!validated.success) {
    return;
  }

  try {
    const namespacedKey = getPlaybackSessionStorageKey(profileId);
    target.setItem(namespacedKey, JSON.stringify(validated.data));
    if (profileId === DEFAULT_PROFILE_ID) {
      target.removeItem(PLAYBACK_SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota / private-browsing errors.
  }
}

export function clearPlaybackSession(
  storage?: RemovableStorageLike | null,
  profileId: string = DEFAULT_PROFILE_ID,
): void {
  const target = resolveStorage(storage);
  if (!target) {
    return;
  }
  try {
    target.removeItem(getPlaybackSessionStorageKey(profileId));
    if (profileId === DEFAULT_PROFILE_ID) {
      target.removeItem(PLAYBACK_SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors.
  }
}
