import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";

export interface UseLibrarySettingsOptions {
  readonly apiClient?: HumApiClient | undefined;
  readonly isAuthenticated: boolean;
  readonly isOnline: boolean;
  readonly onSettingsChanged?: (() => void) | undefined;
}

export interface LibrarySettingsController {
  readonly hideLiveRecordings: boolean;
  readonly hiddenLiveTrackCount: number;
  readonly likedLiveTrackCount: number;
  readonly isLoading: boolean;
  readonly isUpdating: boolean;
  readonly errorMessage: string | null;
  setHideLiveRecordings(enabled: boolean): Promise<void>;
  refresh(): void;
  clearError(): void;
}

export function useLibrarySettings(options: UseLibrarySettingsOptions): LibrarySettingsController {
  const apiClient = options.apiClient ?? defaultApiClient;
  const { isAuthenticated, isOnline } = options;
  const onSettingsChangedRef = useRef(options.onSettingsChanged);
  onSettingsChangedRef.current = options.onSettingsChanged;

  const [hideLiveRecordings, setHideLiveRecordingsState] = useState(false);
  const [hiddenLiveTrackCount, setHiddenLiveTrackCount] = useState(0);
  const [likedLiveTrackCount, setLikedLiveTrackCount] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshNonce intentionally retriggers loading settings.
  useEffect(() => {
    if (!isAuthenticated || !isOnline) {
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setIsLoading(true);

    void apiClient
      .getLibrarySettings(controller.signal)
      .then((status) => {
        if (cancelled) {
          return;
        }
        setHideLiveRecordingsState(status.hideLiveRecordings);
        setHiddenLiveTrackCount(status.hiddenLiveTrackCount);
        setLikedLiveTrackCount(status.likedLiveTrackCount);
        setErrorMessage(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || cancelled) {
          return;
        }
        setErrorMessage(err instanceof Error ? err.message : "Failed to load library settings");
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [apiClient, isAuthenticated, isOnline, refreshNonce]);

  const setHideLiveRecordings = useCallback(
    async (enabled: boolean): Promise<void> => {
      if (!isAuthenticated || !isOnline) {
        return;
      }
      setIsUpdating(true);
      setErrorMessage(null);
      try {
        const status = await apiClient.updateLibrarySettings({ hideLiveRecordings: enabled });
        setHideLiveRecordingsState(status.hideLiveRecordings);
        setHiddenLiveTrackCount(status.hiddenLiveTrackCount);
        setLikedLiveTrackCount(status.likedLiveTrackCount);
        onSettingsChangedRef.current?.();
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to update live filter");
      } finally {
        setIsUpdating(false);
      }
    },
    [apiClient, isAuthenticated, isOnline],
  );

  const refresh = useCallback((): void => {
    setRefreshNonce((prev) => prev + 1);
  }, []);

  const clearError = useCallback((): void => {
    setErrorMessage(null);
  }, []);

  return useMemo(
    () => ({
      hideLiveRecordings,
      hiddenLiveTrackCount,
      likedLiveTrackCount,
      isLoading,
      isUpdating,
      errorMessage,
      setHideLiveRecordings,
      refresh,
      clearError,
    }),
    [
      clearError,
      errorMessage,
      hiddenLiveTrackCount,
      hideLiveRecordings,
      isLoading,
      isUpdating,
      likedLiveTrackCount,
      refresh,
      setHideLiveRecordings,
    ],
  );
}
