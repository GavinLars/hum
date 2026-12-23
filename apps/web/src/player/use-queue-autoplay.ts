import {
  MAX_RADIO_EXCLUDE_IDS,
  type PlaybackContextSource,
  type RadioSeed,
  type Track,
} from "@hum/domain";
import { type MutableRefObject, useCallback, useEffect, useRef, useState } from "react";
import type { HumApiClient } from "../api/client";
import { readAutoplayEnabled, writeAutoplayEnabled } from "./autoplay-storage";
import { type PlaybackQueueState, appendContextTracksToQueue } from "./playback-queue";

const AUTOPLAY_BATCH_LIMIT = 25;
const START_RADIO_LIMIT = 30;

export interface StartRadioOptions {
  readonly seedTrack?: Track | undefined;
  readonly label?: string | undefined;
}

export interface UseQueueAutoplayParams {
  readonly apiClient: HumApiClient;
  readonly isOnline: boolean;
  readonly isAuthenticated: boolean;
  readonly suppressAutoplay?: boolean | undefined;
  readonly currentTrack: Track | null;
  readonly queueState: PlaybackQueueState;
  readonly queueStateRef: MutableRefObject<PlaybackQueueState>;
  readonly upNextCount: number;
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

export interface QueueAutoplayController {
  readonly autoplayEnabled: boolean;
  readonly isLoadingAutoplay: boolean;
  readonly isStartingRadio: boolean;
  readonly toggleAutoplay: () => void;
  readonly startRadio: (seed: RadioSeed, options?: StartRadioOptions) => Promise<void>;
}

function buildAutoplayExcludeIds(
  currentTrackId: string,
  state: PlaybackQueueState,
): readonly string[] {
  const unique = new Set<string>([currentTrackId]);
  for (const id of state.manualTrackIds) {
    unique.add(id);
  }
  for (const id of state.contextTrackIds) {
    unique.add(id);
  }
  // Prefer excluding the most recent History tracks first within the bounded limit.
  for (let i = state.historyTrackIds.length - 1; i >= 0; i -= 1) {
    const id = state.historyTrackIds[i];
    if (id !== undefined) {
      unique.add(id);
      if (unique.size >= MAX_RADIO_EXCLUDE_IDS) {
        break;
      }
    }
  }
  return [...unique].slice(0, MAX_RADIO_EXCLUDE_IDS);
}

function deriveRadioContextLabel(seed: RadioSeed, options?: StartRadioOptions): string {
  if (options?.label && options.label.trim().length > 0) {
    return options.label.trim();
  }
  switch (seed.kind) {
    case "track":
      return options?.seedTrack ? `${options.seedTrack.metadata.title} Radio` : "Track Radio";
    case "artist":
      return `${seed.artist} Radio`;
    case "album":
      return `${seed.album} Radio`;
  }
}

/**
 * Manages Queue Autoplay pre-fetching and Start Radio actions.
 *
 * Pre-fetches Autoplay continuation tracks *before* the final track ends and appends them
 * into `contextTrackIds` so `<audio>` `ended` handoff remains 100% synchronous on iOS WebKit.
 */
export function useQueueAutoplay(params: UseQueueAutoplayParams): QueueAutoplayController {
  const {
    apiClient,
    isOnline,
    isAuthenticated,
    suppressAutoplay = false,
    currentTrack,
    queueState,
    queueStateRef,
    upNextCount,
    registerContextTracks,
    commitQueueState,
    playTrackFromList,
    setStatusNotice,
    setErrorMessage,
  } = params;

  const [autoplayEnabled, setAutoplayEnabled] = useState<boolean>(() => readAutoplayEnabled());
  const [isLoadingAutoplay, setIsLoadingAutoplay] = useState(false);
  const [isStartingRadio, setIsStartingRadio] = useState(false);

  const autoplayEnabledRef = useRef(autoplayEnabled);
  autoplayEnabledRef.current = autoplayEnabled;
  const lastPrefetchedKeyRef = useRef<string | null>(null);
  const radioRequestNonceRef = useRef(0);

  const toggleAutoplay = useCallback((): void => {
    const next = !autoplayEnabledRef.current;
    autoplayEnabledRef.current = next;
    writeAutoplayEnabled(next);
    if (next) {
      lastPrefetchedKeyRef.current = null;
    }
    setAutoplayEnabled(next);
  }, []);

  const currentTrackId = currentTrack?.id ?? null;
  const repeatMode = queueState.queue.repeatMode;
  const historyLength = queueState.historyTrackIds.length;

  useEffect(() => {
    if (
      !autoplayEnabled ||
      suppressAutoplay ||
      !isOnline ||
      !isAuthenticated ||
      !currentTrackId ||
      repeatMode !== "off" ||
      upNextCount > 0
    ) {
      return;
    }

    const prefetchKey = `${currentTrackId}:${historyLength}`;
    if (lastPrefetchedKeyRef.current === prefetchKey) {
      return;
    }
    lastPrefetchedKeyRef.current = prefetchKey;

    const controller = new AbortController();
    let settled = false;
    setIsLoadingAutoplay(true);

    const excludeTrackIds = buildAutoplayExcludeIds(currentTrackId, queueStateRef.current);

    void apiClient
      .generateRadio(
        {
          seed: { kind: "track", trackId: currentTrackId },
          excludeTrackIds: [...excludeTrackIds],
          limit: AUTOPLAY_BATCH_LIMIT,
          mode: "balanced",
        },
        controller.signal,
      )
      .then((response) => {
        if (controller.signal.aborted) {
          return;
        }
        if (response.tracks.length === 0) {
          settled = true;
          return;
        }
        const latestState = queueStateRef.current;
        const latestCurrentId = latestState.queue.trackIds[latestState.queue.currentIndex] ?? null;
        if (latestCurrentId !== currentTrackId) {
          return;
        }
        settled = true;
        registerContextTracks(response.tracks);
        const nextState = appendContextTracksToQueue(
          latestState,
          response.tracks.map((track) => track.id),
          { kind: "radio", label: "Autoplay" },
        );
        if (nextState !== latestState) {
          commitQueueState(nextState);
        }
      })
      .catch(() => {
        // Non-fatal: allow retry on reconnect/next trigger while active track plays uninterrupted.
        if (!controller.signal.aborted && lastPrefetchedKeyRef.current === prefetchKey) {
          lastPrefetchedKeyRef.current = null;
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsLoadingAutoplay(false);
        }
      });

    return () => {
      controller.abort();
      if (!settled && lastPrefetchedKeyRef.current === prefetchKey) {
        lastPrefetchedKeyRef.current = null;
      }
      setIsLoadingAutoplay(false);
    };
  }, [
    apiClient,
    autoplayEnabled,
    commitQueueState,
    currentTrackId,
    historyLength,
    isAuthenticated,
    isOnline,
    queueStateRef,
    registerContextTracks,
    repeatMode,
    suppressAutoplay,
    upNextCount,
  ]);

  const startRadio = useCallback(
    async (seed: RadioSeed, options?: StartRadioOptions): Promise<void> => {
      if (!isOnline || !isAuthenticated) {
        setStatusNotice("Radio requires a connection to your library");
        return;
      }

      radioRequestNonceRef.current += 1;
      const requestNonce = radioRequestNonceRef.current;
      setIsStartingRadio(true);
      setErrorMessage(null);

      try {
        const response = await apiClient.generateRadio({
          seed,
          excludeTrackIds: seed.kind === "track" ? [seed.trackId] : [],
          limit: START_RADIO_LIMIT,
          mode: "balanced",
        });

        if (radioRequestNonceRef.current !== requestNonce) {
          return;
        }

        const radioTracks: Track[] =
          seed.kind === "track" && options?.seedTrack
            ? [options.seedTrack, ...response.tracks]
            : [...response.tracks];

        const firstTrack = radioTracks[0];
        if (!firstTrack) {
          setStatusNotice("No similar tracks found in your library");
          return;
        }

        const label = deriveRadioContextLabel(seed, options);
        playTrackFromList(firstTrack, radioTracks, { kind: "radio", label });
        setStatusNotice(response.reason);
      } catch (err) {
        if (radioRequestNonceRef.current !== requestNonce) {
          return;
        }
        const message = err instanceof Error ? err.message : "Could not start Radio";
        setErrorMessage(message);
      } finally {
        if (radioRequestNonceRef.current === requestNonce) {
          setIsStartingRadio(false);
        }
      }
    },
    [apiClient, isAuthenticated, isOnline, playTrackFromList, setErrorMessage, setStatusNotice],
  );

  return {
    autoplayEnabled,
    isLoadingAutoplay,
    isStartingRadio,
    toggleAutoplay,
    startRadio,
  };
}
