import {
  DJ_EARLY_SKIP_MAX_SECONDS,
  type DjChapterKind,
  type DjFeedbackEvent,
  type DjNextSetResponse,
  type DjSet,
  MAX_DJ_RECENT_CHAPTER_KINDS,
  MAX_DJ_RECENT_TRACK_IDS,
  type PlaybackContextSource,
  type Track,
  extractPrimaryArtist,
  isTrackHiddenInFamilyMode,
} from "@hum/domain";
import { type MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { HumApiClient } from "../api/client";
import {
  type PlaybackQueueState,
  appendContextTracksToQueue,
  getCurrentTrackId,
} from "./playback-queue";

const DJ_CONTEXT_SOURCE: PlaybackContextSource = {
  kind: "dj",
  label: "hum DJ",
};

const MAX_RETAINED_CHAPTER_TRACKS = 160;

export interface DjSessionController {
  readonly active: boolean;
  readonly currentSet: DjSet | null;
  readonly isStarting: boolean;
  readonly isPivoting: boolean;
  readonly isLoadingNextSet: boolean;
  readonly startDj: () => Promise<void>;
  readonly pivotSet: () => Promise<void>;
}

export interface UseDjSessionParams {
  readonly apiClient: HumApiClient;
  readonly profileId: string;
  readonly familyMode: boolean;
  readonly familyModeRef: MutableRefObject<boolean>;
  readonly isOnline: boolean;
  readonly isAuthenticated: boolean;
  readonly currentTrack: Track | null;
  readonly queueState: PlaybackQueueState;
  readonly queueStateRef: MutableRefObject<PlaybackQueueState>;
  readonly tracksByIdRef: MutableRefObject<ReadonlyMap<string, Track>>;
  readonly registerContextTracks: (tracks: readonly Track[], primary?: Track) => void;
  readonly commitQueueState: (next: PlaybackQueueState) => void;
  readonly playTrackFromList: (
    track: Track,
    contextTracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
  readonly setStatusNotice: (message: string | null) => void;
  readonly setErrorMessage: (message: string | null) => void;
}

export interface UseDjSessionResult {
  readonly controller: DjSessionController;
  readonly notifyTrackCompleted: (trackId: string) => void;
  readonly notifyManualSkip: (
    trackId: string,
    listenedSeconds: number,
    durationSeconds: number,
  ) => void;
}

export function collectRecentDjTrackIds(
  currentTrackId: string | null,
  state: PlaybackQueueState,
): readonly string[] {
  const unique = new Set<string>();
  if (currentTrackId) {
    unique.add(currentTrackId);
  }
  for (const id of state.manualTrackIds) {
    unique.add(id);
  }
  for (const id of state.contextTrackIds) {
    unique.add(id);
  }
  for (let i = state.historyTrackIds.length - 1; i >= 0; i -= 1) {
    const id = state.historyTrackIds[i];
    if (id !== undefined) {
      unique.add(id);
      if (unique.size >= MAX_DJ_RECENT_TRACK_IDS) {
        break;
      }
    }
  }
  return [...unique].slice(0, MAX_DJ_RECENT_TRACK_IDS);
}

function appendBoundedChapterKind(
  kinds: readonly DjChapterKind[],
  nextKind: DjChapterKind,
): readonly DjChapterKind[] {
  const next = [...kinds, nextKind];
  return next.slice(-MAX_DJ_RECENT_CHAPTER_KINDS);
}

export function addSetTracksToMap(
  prev: ReadonlyMap<string, DjSet>,
  set: DjSet,
  trackIds: readonly string[],
): ReadonlyMap<string, DjSet> {
  const next = new Map(prev);
  for (const id of trackIds) {
    next.set(id, set);
  }
  if (next.size > MAX_RETAINED_CHAPTER_TRACKS) {
    const excess = next.size - MAX_RETAINED_CHAPTER_TRACKS;
    let removed = 0;
    for (const key of next.keys()) {
      next.delete(key);
      removed += 1;
      if (removed >= excess) {
        break;
      }
    }
  }
  return next;
}

export function shouldPrefetchNextDjSet(params: {
  readonly active: boolean;
  readonly isOnline: boolean;
  readonly isAuthenticated: boolean;
  readonly currentTrackId: string | null;
  readonly activeSetId: string | null;
  readonly repeatMode: PlaybackQueueState["queue"]["repeatMode"];
  readonly remainingContextCount: number;
}): boolean {
  return (
    params.active &&
    params.isOnline &&
    params.isAuthenticated &&
    params.currentTrackId !== null &&
    params.activeSetId !== null &&
    params.repeatMode === "off" &&
    params.remainingContextCount <= 1
  );
}

export function isEarlyDjSkip(listenedSeconds: number, durationSeconds: number): boolean {
  return (
    listenedSeconds >= 0 &&
    listenedSeconds < DJ_EARLY_SKIP_MAX_SECONDS &&
    (durationSeconds <= 0 || listenedSeconds < durationSeconds * 0.5)
  );
}

export function filterPlayableDjTracks(
  tracks: readonly Track[],
  familyMode: boolean,
): readonly Track[] {
  if (!familyMode) {
    return tracks;
  }
  return tracks.filter((track) => !isTrackHiddenInFamilyMode(track, true));
}

function extractFeedbackTrackMeta(track: Track | undefined): {
  readonly artist: string | null;
  readonly genre: string | null;
} {
  if (!track) {
    return { artist: null, genre: null };
  }
  const primary = extractPrimaryArtist(track.metadata.artist, track.metadata.albumArtist);
  return {
    artist: primary.length > 0 && primary !== "Unknown Artist" ? primary : null,
    genre: track.metadata.genres[0] ?? null,
  };
}

/**
 * Manages the `Profile`-scoped `hum` DJ adaptive chapter session (`DjSession` / `DjSet`).
 *
 * Pre-fetches the next `DjSet` chapter while `contextTrackIds.length <= 1` *before* the
 * current chapter's final track ends and appends its Track IDs into `contextTrackIds` so
 * `<audio>` `ended` handoffs stay 100% synchronous on iOS WebKit.
 */
export function useDjSession(params: UseDjSessionParams): UseDjSessionResult {
  const {
    apiClient,
    profileId,
    familyMode,
    familyModeRef,
    isOnline,
    isAuthenticated,
    currentTrack,
    queueState,
    queueStateRef,
    tracksByIdRef,
    registerContextTracks,
    commitQueueState,
    playTrackFromList,
    setStatusNotice,
    setErrorMessage,
  } = params;

  const [chaptersByTrackId, setChaptersByTrackId] = useState<ReadonlyMap<string, DjSet>>(
    () => new Map(),
  );
  const [fallbackSet, setFallbackSet] = useState<DjSet | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const [isPivoting, setIsPivoting] = useState(false);
  const [isLoadingNextSet, setIsLoadingNextSet] = useState(false);

  const chaptersByTrackIdRef = useRef(chaptersByTrackId);
  chaptersByTrackIdRef.current = chaptersByTrackId;
  const recentChapterKindsRef = useRef<readonly DjChapterKind[]>([]);
  const lastQueuedSetRef = useRef<DjSet | null>(null);
  const lastPrefetchedKeyRef = useRef<string | null>(null);
  const requestNonceRef = useRef(0);
  const loggedFeedbackKeysRef = useRef<Set<string>>(new Set());

  const currentTrackId = currentTrack?.id ?? null;
  const isDjContext = queueState.contextSource?.kind === "dj";
  const matchedSet =
    isDjContext && currentTrackId ? (chaptersByTrackId.get(currentTrackId) ?? null) : null;
  const currentSet = isDjContext ? (matchedSet ?? fallbackSet) : null;

  useEffect(() => {
    if (matchedSet && matchedSet.setId !== fallbackSet?.setId) {
      setFallbackSet(matchedSet);
    }
  }, [fallbackSet?.setId, matchedSet]);

  const active = isDjContext && currentSet !== null;
  const activeRef = useRef(active);
  activeRef.current = active;
  const currentSetRef = useRef(currentSet);
  currentSetRef.current = currentSet;
  const isOnlineRef = useRef(isOnline);
  isOnlineRef.current = isOnline;
  const isAuthenticatedRef = useRef(isAuthenticated);
  isAuthenticatedRef.current = isAuthenticated;
  const profileIdRef = useRef(profileId);
  profileIdRef.current = profileId;

  const sendFeedback = useCallback(
    (set: DjSet, event: DjFeedbackEvent, trackId: string | null, keepalive = false): void => {
      if (!isOnlineRef.current || !isAuthenticatedRef.current) {
        return;
      }
      if (event !== "pivot_set" && trackId !== null) {
        const dedupeKey = `${set.setId}:${trackId}:${event}`;
        if (loggedFeedbackKeysRef.current.has(dedupeKey)) {
          return;
        }
        loggedFeedbackKeysRef.current.add(dedupeKey);
        if (loggedFeedbackKeysRef.current.size > 120) {
          loggedFeedbackKeysRef.current.clear();
        }
      }
      const track = trackId ? tracksByIdRef.current.get(trackId) : undefined;
      const { artist, genre } = extractFeedbackTrackMeta(track);
      void apiClient
        .recordDjFeedback(
          {
            chapterKind: set.kind,
            event,
            vibeSlug: set.vibeSlug ?? null,
            artist,
            genre,
            trackId,
          },
          keepalive,
        )
        .catch(() => {
          // Non-fatal: DJ feedback logging never interrupts playback.
        });
    },
    [apiClient, tracksByIdRef],
  );

  // Reset DJ session state cleanly when switching Profiles or leaving DJ playback context.
  const prevProfileIdRef = useRef(profileId);
  useEffect(() => {
    if (prevProfileIdRef.current !== profileId) {
      prevProfileIdRef.current = profileId;
      requestNonceRef.current += 1;
      recentChapterKindsRef.current = [];
      lastQueuedSetRef.current = null;
      lastPrefetchedKeyRef.current = null;
      loggedFeedbackKeysRef.current.clear();
      setChaptersByTrackId(new Map());
      setFallbackSet(null);
      setIsStarting(false);
      setIsPivoting(false);
      setIsLoadingNextSet(false);
    }
  }, [profileId]);

  useEffect(() => {
    if (!isDjContext) {
      recentChapterKindsRef.current = [];
      lastQueuedSetRef.current = null;
      lastPrefetchedKeyRef.current = null;
      setChaptersByTrackId((prev) => (prev.size > 0 ? new Map() : prev));
      setFallbackSet((prev) => (prev !== null ? null : prev));
    }
  }, [isDjContext]);

  const fetchNextChapterWithFallback = useCallback(
    async (
      options: {
        readonly pivotRequested: boolean;
        readonly previousChapterKind?: DjChapterKind | undefined;
        readonly previousVibeSlug?: DjSet["vibeSlug"] | undefined;
        readonly anchorTrackId?: string | undefined;
        readonly excludeIds: readonly string[];
        readonly minimalExcludeIds: readonly string[];
      },
      signal?: AbortSignal,
    ): Promise<DjNextSetResponse> => {
      const baseRequest = {
        localHour: new Date().getHours(),
        recentChapterKinds: [...recentChapterKindsRef.current],
        pivotRequested: options.pivotRequested,
        ...(options.previousChapterKind !== undefined
          ? { previousChapterKind: options.previousChapterKind }
          : {}),
        ...(options.previousVibeSlug !== undefined
          ? { previousVibeSlug: options.previousVibeSlug }
          : {}),
        ...(options.anchorTrackId !== undefined ? { anchorTrackId: options.anchorTrackId } : {}),
      };

      const first = await apiClient.getNextDjSet(
        {
          ...baseRequest,
          recentTrackIds: [...options.excludeIds],
        },
        signal,
      );

      if (
        first.tracks.length > 0 ||
        options.excludeIds.length <= options.minimalExcludeIds.length
      ) {
        return first;
      }

      // Small-library fallback: relax history exclusions while keeping active queue excluded.
      return apiClient.getNextDjSet(
        {
          ...baseRequest,
          recentTrackIds: [...options.minimalExcludeIds],
        },
        signal,
      );
    },
    [apiClient],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: familyMode toggle must clear prefetch latch so upcoming chapters re-fetch fail-closed.
  useEffect(() => {
    lastPrefetchedKeyRef.current = null;
  }, [familyMode]);

  // Synchronous-safe next-chapter pre-fetch: queues the next DjSet while <= 1 context track
  // remains so iOS WebKit `ended` handoffs stay 100% synchronous with zero network pause.
  const remainingContextCount = queueState.contextTrackIds.length;
  const repeatMode = queueState.queue.repeatMode;
  const activeSetId = currentSet?.setId ?? null;

  useEffect(() => {
    if (
      !currentTrackId ||
      !activeSetId ||
      !shouldPrefetchNextDjSet({
        active,
        isOnline,
        isAuthenticated,
        currentTrackId,
        activeSetId,
        repeatMode,
        remainingContextCount,
      })
    ) {
      return;
    }

    const lastQueuedSet = lastQueuedSetRef.current ?? currentSetRef.current;
    if (!lastQueuedSet) {
      return;
    }

    const prefetchKey = `${profileId}:${familyMode ? "fm" : "std"}:${lastQueuedSet.setId}:${currentTrackId}:${remainingContextCount}`;
    if (lastPrefetchedKeyRef.current === prefetchKey) {
      return;
    }
    lastPrefetchedKeyRef.current = prefetchKey;

    const requestProfileId = profileId;
    const controller = new AbortController();
    let settled = false;
    setIsLoadingNextSet(true);

    const snapshot = queueStateRef.current;
    const excludeIds = collectRecentDjTrackIds(currentTrackId, snapshot);
    const minimalExcludeIds = [
      ...new Set([currentTrackId, ...snapshot.manualTrackIds, ...snapshot.contextTrackIds]),
    ];
    const anchorTrackId =
      snapshot.contextTrackIds[snapshot.contextTrackIds.length - 1] ?? currentTrackId;

    void fetchNextChapterWithFallback(
      {
        pivotRequested: false,
        previousChapterKind: lastQueuedSet.kind,
        previousVibeSlug: lastQueuedSet.vibeSlug,
        anchorTrackId,
        excludeIds,
        minimalExcludeIds,
      },
      controller.signal,
    )
      .then((response) => {
        if (controller.signal.aborted || profileIdRef.current !== requestProfileId) {
          return;
        }
        const safeTracks = filterPlayableDjTracks(response.tracks, familyModeRef.current);
        if (safeTracks.length === 0) {
          settled = true;
          return;
        }
        const latestState = queueStateRef.current;
        if (latestState.contextSource?.kind !== "dj") {
          return;
        }
        if (getCurrentTrackId(latestState.queue) !== currentTrackId) {
          return;
        }

        settled = true;
        const nextTrackIds = safeTracks.map((track) => track.id);
        registerContextTracks(safeTracks);
        recentChapterKindsRef.current = appendBoundedChapterKind(
          recentChapterKindsRef.current,
          response.set.kind,
        );
        lastQueuedSetRef.current = response.set;
        setChaptersByTrackId((prev) => addSetTracksToMap(prev, response.set, nextTrackIds));

        const nextQueueState = appendContextTracksToQueue(
          latestState,
          nextTrackIds,
          DJ_CONTEXT_SOURCE,
        );
        if (nextQueueState !== latestState) {
          commitQueueState(nextQueueState);
        }
      })
      .catch(() => {
        // Non-fatal: clear latch so reconnect or next track retries cleanly.
        if (!controller.signal.aborted && lastPrefetchedKeyRef.current === prefetchKey) {
          lastPrefetchedKeyRef.current = null;
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsLoadingNextSet(false);
        }
      });

    return () => {
      controller.abort();
      if (!settled && lastPrefetchedKeyRef.current === prefetchKey) {
        lastPrefetchedKeyRef.current = null;
      }
      setIsLoadingNextSet(false);
    };
  }, [
    active,
    activeSetId,
    commitQueueState,
    currentTrackId,
    familyMode,
    familyModeRef,
    fetchNextChapterWithFallback,
    isAuthenticated,
    isOnline,
    profileId,
    queueStateRef,
    registerContextTracks,
    remainingContextCount,
    repeatMode,
  ]);

  const startDj = useCallback(async (): Promise<void> => {
    if (!isOnline || !isAuthenticated) {
      setStatusNotice("hum DJ requires a connection to your library");
      return;
    }

    requestNonceRef.current += 1;
    const nonce = requestNonceRef.current;
    setIsStarting(true);
    setErrorMessage(null);

    try {
      const snapshot = queueStateRef.current;
      const currentId = getCurrentTrackId(snapshot.queue);
      const excludeIds = collectRecentDjTrackIds(null, snapshot);
      const minimalExcludeIds = currentId ? [currentId] : [];
      const response = await fetchNextChapterWithFallback({
        pivotRequested: false,
        excludeIds,
        minimalExcludeIds,
      });

      if (requestNonceRef.current !== nonce) {
        return;
      }

      const safeTracks = filterPlayableDjTracks(response.tracks, familyModeRef.current);
      const firstTrack = safeTracks[0];
      if (!firstTrack) {
        setStatusNotice("No eligible tracks available for hum DJ");
        return;
      }

      const trackIds = safeTracks.map((track) => track.id);
      recentChapterKindsRef.current = [response.set.kind];
      lastQueuedSetRef.current = response.set;
      lastPrefetchedKeyRef.current = null;
      setChaptersByTrackId(addSetTracksToMap(new Map(), response.set, trackIds));
      setFallbackSet(response.set);

      playTrackFromList(firstTrack, safeTracks, DJ_CONTEXT_SOURCE);
      setStatusNotice(`hum DJ · ${response.set.headline}`);
    } catch (err) {
      if (requestNonceRef.current !== nonce) {
        return;
      }
      const message = err instanceof Error ? err.message : "Could not start hum DJ";
      setErrorMessage(message);
    } finally {
      if (requestNonceRef.current === nonce) {
        setIsStarting(false);
      }
    }
  }, [
    familyModeRef,
    fetchNextChapterWithFallback,
    isAuthenticated,
    isOnline,
    playTrackFromList,
    queueStateRef,
    setErrorMessage,
    setStatusNotice,
  ]);

  const pivotSet = useCallback(async (): Promise<void> => {
    if (!isOnline || !isAuthenticated) {
      setStatusNotice("Switching DJ vibe requires a connection to your library");
      return;
    }

    const activeSet = currentSetRef.current;
    const snapshot = queueStateRef.current;
    const currentId = getCurrentTrackId(snapshot.queue);

    if (activeSet) {
      sendFeedback(activeSet, "pivot_set", currentId);
    }

    requestNonceRef.current += 1;
    const nonce = requestNonceRef.current;
    setIsPivoting(true);
    setErrorMessage(null);

    try {
      const excludeIds = collectRecentDjTrackIds(currentId, snapshot);
      const minimalExcludeIds = currentId ? [currentId] : [];
      const response = await fetchNextChapterWithFallback({
        pivotRequested: true,
        previousChapterKind: activeSet?.kind,
        previousVibeSlug: activeSet?.vibeSlug,
        excludeIds,
        minimalExcludeIds,
      });

      if (requestNonceRef.current !== nonce) {
        return;
      }

      const safeTracks = filterPlayableDjTracks(response.tracks, familyModeRef.current);
      const firstTrack = safeTracks[0];
      if (!firstTrack) {
        setStatusNotice("No fresh tracks available to switch vibes");
        return;
      }

      const trackIds = safeTracks.map((track) => track.id);
      recentChapterKindsRef.current = appendBoundedChapterKind(
        recentChapterKindsRef.current,
        response.set.kind,
      );
      lastQueuedSetRef.current = response.set;
      lastPrefetchedKeyRef.current = null;
      setChaptersByTrackId(addSetTracksToMap(new Map(), response.set, trackIds));
      setFallbackSet(response.set);

      playTrackFromList(firstTrack, safeTracks, DJ_CONTEXT_SOURCE);
      setStatusNotice(`Switched to ${response.set.headline}`);
    } catch (err) {
      if (requestNonceRef.current !== nonce) {
        return;
      }
      const message = err instanceof Error ? err.message : "Could not switch DJ vibe";
      setErrorMessage(message);
    } finally {
      if (requestNonceRef.current === nonce) {
        setIsPivoting(false);
      }
    }
  }, [
    familyModeRef,
    fetchNextChapterWithFallback,
    isAuthenticated,
    isOnline,
    playTrackFromList,
    queueStateRef,
    sendFeedback,
    setErrorMessage,
    setStatusNotice,
  ]);

  const notifyTrackCompleted = useCallback(
    (trackId: string): void => {
      if (!activeRef.current) {
        return;
      }
      const set = chaptersByTrackIdRef.current.get(trackId);
      if (!set) {
        return;
      }
      sendFeedback(set, "completed", trackId, true);
    },
    [sendFeedback],
  );

  const notifyManualSkip = useCallback(
    (trackId: string, listenedSeconds: number, durationSeconds: number): void => {
      if (!activeRef.current) {
        return;
      }
      if (!isEarlyDjSkip(listenedSeconds, durationSeconds)) {
        return;
      }
      const set = chaptersByTrackIdRef.current.get(trackId);
      if (!set) {
        return;
      }
      sendFeedback(set, "early_skip", trackId);
    },
    [sendFeedback],
  );

  const controller = useMemo<DjSessionController>(
    () => ({
      active,
      currentSet,
      isStarting,
      isPivoting,
      isLoadingNextSet,
      startDj,
      pivotSet,
    }),
    [active, currentSet, isLoadingNextSet, isPivoting, isStarting, pivotSet, startDj],
  );

  return {
    controller,
    notifyTrackCompleted,
    notifyManualSkip,
  };
}
