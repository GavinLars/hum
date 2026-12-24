import type { ArtistMedia } from "@hum/domain";
import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";

export interface UseArtistMediaOptions {
  readonly artistName: string | null;
  readonly enabled: boolean;
  readonly apiClient?: HumApiClient | undefined;
}

export interface ArtistMediaController {
  readonly media: ArtistMedia | null;
  readonly isLoading: boolean;
  readonly errorMessage: string | null;
  refresh(): void;
}

interface ArtistMediaState {
  readonly artistKey: string | null;
  readonly media: ArtistMedia | null;
  readonly isLoading: boolean;
  readonly errorMessage: string | null;
}

const INITIAL_STATE: ArtistMediaState = {
  artistKey: null,
  media: null,
  isLoading: false,
  errorMessage: null,
};

type ArtistMediaAction =
  | { readonly type: "reset" }
  | { readonly type: "loadStart"; readonly artistName: string }
  | { readonly type: "loadSuccess"; readonly media: ArtistMedia }
  | { readonly type: "loadError"; readonly message: string };

function artistMediaReducer(state: ArtistMediaState, action: ArtistMediaAction): ArtistMediaState {
  switch (action.type) {
    case "reset":
      return INITIAL_STATE;
    case "loadStart":
      return {
        artistKey: action.artistName,
        media: state.artistKey === action.artistName ? state.media : null,
        isLoading: true,
        errorMessage: null,
      };
    case "loadSuccess":
      return {
        artistKey: action.media.displayName,
        media: action.media,
        isLoading: false,
        errorMessage: null,
      };
    case "loadError":
      return {
        ...state,
        isLoading: false,
        errorMessage: action.message,
      };
  }
}

export function useArtistMedia({
  artistName,
  enabled,
  apiClient = defaultApiClient,
}: UseArtistMediaOptions): ArtistMediaController {
  const [state, dispatch] = useReducer(artistMediaReducer, INITIAL_STATE);
  const activeAbortRef = useRef<AbortController | null>(null);

  const runFetch = useCallback(
    (targetArtist: string): AbortController => {
      activeAbortRef.current?.abort();
      const controller = new AbortController();
      activeAbortRef.current = controller;

      dispatch({ type: "loadStart", artistName: targetArtist });

      void apiClient
        .getArtistMedia(targetArtist, controller.signal)
        .then((media) => {
          if (controller.signal.aborted) {
            return;
          }
          dispatch({ type: "loadSuccess", media });
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) {
            return;
          }
          dispatch({
            type: "loadError",
            message: err instanceof Error ? err.message : "Failed to load artist media",
          });
        });

      return controller;
    },
    [apiClient],
  );

  useEffect(() => {
    const trimmed = artistName?.trim() ?? "";
    if (!enabled || trimmed.length === 0) {
      activeAbortRef.current?.abort();
      activeAbortRef.current = null;
      dispatch({ type: "reset" });
      return;
    }

    const controller = runFetch(trimmed);
    return () => {
      controller.abort();
    };
  }, [artistName, enabled, runFetch]);

  const refresh = useCallback((): void => {
    const trimmed = artistName?.trim() ?? "";
    if (!enabled || trimmed.length === 0) {
      return;
    }
    runFetch(trimmed);
  }, [artistName, enabled, runFetch]);

  return useMemo(
    (): ArtistMediaController => ({
      media: state.media,
      isLoading: state.isLoading,
      errorMessage: state.errorMessage,
      refresh,
    }),
    [refresh, state.errorMessage, state.isLoading, state.media],
  );
}
