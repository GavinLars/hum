import type { Lyrics } from "@hum/domain";
import { useEffect, useMemo, useRef, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";

export type TrackLyricsState =
  | { readonly status: "idle" }
  | { readonly status: "loading"; readonly trackId: string }
  | {
      readonly status: "ready";
      readonly trackId: string;
      readonly lyrics: Lyrics;
      readonly fromOfflineCache: boolean;
    }
  | { readonly status: "offline-unavailable"; readonly trackId: string }
  | { readonly status: "error"; readonly trackId: string; readonly message: string };

export interface UseTrackLyricsOptions {
  readonly trackId: string | null;
  readonly enabled: boolean;
  readonly isOnline: boolean;
  readonly isAuthenticated: boolean;
  readonly getCachedLyrics?: ((trackId: string) => Promise<Lyrics | null>) | undefined;
  readonly apiClient?: HumApiClient | undefined;
}

const OFFLINE_LYRICS_LOOKUP_TIMEOUT_MS = 400;
const IDLE_LYRICS_STATE: TrackLyricsState = { status: "idle" };

type LyricsUpdateListener = (trackId: string, lyrics: Lyrics) => void;
const lyricsUpdateListeners = new Set<LyricsUpdateListener>();

/**
 * Broadcasts a freshly saved or re-fetched `Lyrics` record to all mounted `useTrackLyrics` hooks
 * so desktop panels, expanded player, and mobile sheets stay immediately in sync.
 */
export function notifyTrackLyricsUpdated(trackId: string, lyrics: Lyrics): void {
  for (const listener of lyricsUpdateListeners) {
    listener(trackId, lyrics);
  }
}

async function readCachedLyricsBounded(
  getCachedLyrics: (trackId: string) => Promise<Lyrics | null>,
  trackId: string,
): Promise<Lyrics | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race<Lyrics | null>([
      getCachedLyrics(trackId).catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), OFFLINE_LYRICS_LOOKUP_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export function useTrackLyrics(options: UseTrackLyricsOptions): TrackLyricsState {
  const {
    trackId,
    enabled,
    isOnline,
    isAuthenticated,
    getCachedLyrics,
    apiClient = defaultApiClient,
  } = options;

  const [state, setState] = useState<TrackLyricsState>(IDLE_LYRICS_STATE);
  const memoryCacheRef = useRef<Map<string, { lyrics: Lyrics; fromOfflineCache: boolean }>>(
    new Map(),
  );

  useEffect(() => {
    const handleUpdated: LyricsUpdateListener = (updatedTrackId, nextLyrics) => {
      memoryCacheRef.current.set(updatedTrackId, {
        lyrics: nextLyrics,
        fromOfflineCache: false,
      });
      if (updatedTrackId === trackId) {
        setState({
          status: "ready",
          trackId: updatedTrackId,
          lyrics: nextLyrics,
          fromOfflineCache: false,
        });
      }
    };
    lyricsUpdateListeners.add(handleUpdated);
    return () => {
      lyricsUpdateListeners.delete(handleUpdated);
    };
  }, [trackId]);

  useEffect(() => {
    if (!enabled || !trackId) {
      return;
    }

    const memHit = memoryCacheRef.current.get(trackId);
    if (memHit && (memHit.lyrics.status === "found" || !isOnline || !isAuthenticated)) {
      setState({
        status: "ready",
        trackId,
        lyrics: memHit.lyrics,
        fromOfflineCache: memHit.fromOfflineCache,
      });
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setState({ status: "loading", trackId });

    void (async () => {
      try {
        if (getCachedLyrics) {
          const cached = await readCachedLyricsBounded(getCachedLyrics, trackId);
          if (cancelled) {
            return;
          }
          if (cached && (cached.status === "found" || !isOnline || !isAuthenticated)) {
            memoryCacheRef.current.set(trackId, { lyrics: cached, fromOfflineCache: true });
            setState({
              status: "ready",
              trackId,
              lyrics: cached,
              fromOfflineCache: true,
            });
            return;
          }
        }

        if (!isOnline || !isAuthenticated) {
          if (!cancelled) {
            setState({ status: "offline-unavailable", trackId });
          }
          return;
        }

        const fetched = await apiClient.getTrackLyrics(trackId, controller.signal);
        if (cancelled) {
          return;
        }
        memoryCacheRef.current.set(trackId, { lyrics: fetched, fromOfflineCache: false });
        setState({
          status: "ready",
          trackId,
          lyrics: fetched,
          fromOfflineCache: false,
        });
      } catch (err: unknown) {
        if (cancelled || controller.signal.aborted) {
          return;
        }
        if (getCachedLyrics) {
          const fallbackCached = await readCachedLyricsBounded(getCachedLyrics, trackId);
          if (!cancelled && fallbackCached) {
            memoryCacheRef.current.set(trackId, { lyrics: fallbackCached, fromOfflineCache: true });
            setState({
              status: "ready",
              trackId,
              lyrics: fallbackCached,
              fromOfflineCache: true,
            });
            return;
          }
        }
        setState({
          status: "error",
          trackId,
          message: err instanceof Error ? err.message : "Unable to load lyrics",
        });
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [apiClient, enabled, getCachedLyrics, isAuthenticated, isOnline, trackId]);

  const loadingFallback = useMemo<TrackLyricsState>(
    () => (trackId ? { status: "loading", trackId } : IDLE_LYRICS_STATE),
    [trackId],
  );

  if (!enabled || !trackId) {
    return IDLE_LYRICS_STATE;
  }

  if (state.status !== "idle" && state.trackId !== trackId) {
    return loadingFallback;
  }

  return state;
}
