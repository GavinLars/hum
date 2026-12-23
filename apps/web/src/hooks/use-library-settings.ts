import { MAX_CROSSFADE_SECONDS, MIN_CROSSFADE_SECONDS } from "@hum/domain";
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
  readonly familyMode: boolean;
  readonly explicitTrackCount: number;
  readonly cleanedTrackCount: number;
  readonly uncleanedExplicitTrackCount: number;
  readonly crossfadeSeconds: number;
  readonly smartCrossfade: boolean;
  readonly isLoading: boolean;
  readonly isUpdating: boolean;
  readonly errorMessage: string | null;
  setHideLiveRecordings(enabled: boolean): Promise<void>;
  setFamilyMode(enabled: boolean): Promise<void>;
  setCrossfadeSeconds(seconds: number): Promise<void>;
  setSmartCrossfade(enabled: boolean): Promise<void>;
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
  const [familyMode, setFamilyModeState] = useState(false);
  const [explicitTrackCount, setExplicitTrackCount] = useState(0);
  const [cleanedTrackCount, setCleanedTrackCount] = useState(0);
  const [uncleanedExplicitTrackCount, setUncleanedExplicitTrackCount] = useState(0);
  const [crossfadeSeconds, setCrossfadeSecondsState] = useState(0);
  const [smartCrossfade, setSmartCrossfadeState] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const latestCrossfadeReqIdRef = useRef(0);

  const applyStatus = useCallback(
    (status: {
      readonly hideLiveRecordings: boolean;
      readonly hiddenLiveTrackCount: number;
      readonly likedLiveTrackCount: number;
      readonly familyMode: boolean;
      readonly explicitTrackCount: number;
      readonly cleanedTrackCount: number;
      readonly uncleanedExplicitTrackCount: number;
      readonly crossfadeSeconds: number;
      readonly smartCrossfade: boolean;
    }): void => {
      setHideLiveRecordingsState(status.hideLiveRecordings);
      setHiddenLiveTrackCount(status.hiddenLiveTrackCount);
      setLikedLiveTrackCount(status.likedLiveTrackCount);
      setFamilyModeState(status.familyMode);
      setExplicitTrackCount(status.explicitTrackCount);
      setCleanedTrackCount(status.cleanedTrackCount);
      setUncleanedExplicitTrackCount(status.uncleanedExplicitTrackCount);
      setCrossfadeSecondsState(status.crossfadeSeconds);
      setSmartCrossfadeState(status.smartCrossfade);
    },
    [],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshNonce intentionally retriggers loading settings.
  useEffect(() => {
    if (!isAuthenticated) {
      latestCrossfadeReqIdRef.current += 1;
      applyStatus({
        hideLiveRecordings: false,
        hiddenLiveTrackCount: 0,
        likedLiveTrackCount: 0,
        familyMode: false,
        explicitTrackCount: 0,
        cleanedTrackCount: 0,
        uncleanedExplicitTrackCount: 0,
        crossfadeSeconds: 0,
        smartCrossfade: true,
      });
      setErrorMessage(null);
      setIsLoading(false);
      return;
    }
    if (!isOnline) {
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
        applyStatus(status);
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
  }, [apiClient, applyStatus, isAuthenticated, isOnline, refreshNonce]);

  const setHideLiveRecordings = useCallback(
    async (enabled: boolean): Promise<void> => {
      if (!isAuthenticated || !isOnline) {
        return;
      }
      latestCrossfadeReqIdRef.current += 1;
      const reqId = latestCrossfadeReqIdRef.current;
      setIsUpdating(true);
      setErrorMessage(null);
      try {
        const status = await apiClient.updateLibrarySettings({ hideLiveRecordings: enabled });
        if (latestCrossfadeReqIdRef.current === reqId) {
          applyStatus(status);
          onSettingsChangedRef.current?.();
        }
      } catch (err: unknown) {
        if (latestCrossfadeReqIdRef.current === reqId) {
          setErrorMessage(err instanceof Error ? err.message : "Failed to update live filter");
        }
      } finally {
        setIsUpdating(false);
      }
    },
    [apiClient, applyStatus, isAuthenticated, isOnline],
  );

  const setFamilyMode = useCallback(
    async (enabled: boolean): Promise<void> => {
      if (!isAuthenticated || !isOnline) {
        return;
      }
      latestCrossfadeReqIdRef.current += 1;
      const reqId = latestCrossfadeReqIdRef.current;
      setIsUpdating(true);
      setErrorMessage(null);
      try {
        const status = await apiClient.updateLibrarySettings({ familyMode: enabled });
        if (latestCrossfadeReqIdRef.current === reqId) {
          applyStatus(status);
          onSettingsChangedRef.current?.();
        }
      } catch (err: unknown) {
        if (latestCrossfadeReqIdRef.current === reqId) {
          setErrorMessage(err instanceof Error ? err.message : "Failed to update Family Mode");
        }
      } finally {
        setIsUpdating(false);
      }
    },
    [apiClient, applyStatus, isAuthenticated, isOnline],
  );

  const setCrossfadeSeconds = useCallback(
    async (seconds: number): Promise<void> => {
      const clamped = Math.max(
        MIN_CROSSFADE_SECONDS,
        Math.min(MAX_CROSSFADE_SECONDS, Math.round(seconds)),
      );
      setCrossfadeSecondsState(clamped);
      if (!isAuthenticated || !isOnline) {
        return;
      }
      latestCrossfadeReqIdRef.current += 1;
      const reqId = latestCrossfadeReqIdRef.current;
      setErrorMessage(null);
      try {
        const status = await apiClient.updateLibrarySettings({ crossfadeSeconds: clamped });
        if (latestCrossfadeReqIdRef.current === reqId) {
          applyStatus(status);
        }
      } catch (err: unknown) {
        if (latestCrossfadeReqIdRef.current === reqId) {
          setErrorMessage(
            err instanceof Error ? err.message : "Failed to update crossfade setting",
          );
          setRefreshNonce((prev) => prev + 1);
        }
      }
    },
    [apiClient, applyStatus, isAuthenticated, isOnline],
  );

  const setSmartCrossfade = useCallback(
    async (enabled: boolean): Promise<void> => {
      setSmartCrossfadeState(enabled);
      if (!isAuthenticated || !isOnline) {
        return;
      }
      latestCrossfadeReqIdRef.current += 1;
      const reqId = latestCrossfadeReqIdRef.current;
      setErrorMessage(null);
      try {
        const status = await apiClient.updateLibrarySettings({ smartCrossfade: enabled });
        if (latestCrossfadeReqIdRef.current === reqId) {
          applyStatus(status);
        }
      } catch (err: unknown) {
        if (latestCrossfadeReqIdRef.current === reqId) {
          setErrorMessage(
            err instanceof Error ? err.message : "Failed to update smart crossfade setting",
          );
          setRefreshNonce((prev) => prev + 1);
        }
      }
    },
    [apiClient, applyStatus, isAuthenticated, isOnline],
  );

  const refresh = useCallback((): void => {
    latestCrossfadeReqIdRef.current += 1;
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
      familyMode,
      explicitTrackCount,
      cleanedTrackCount,
      uncleanedExplicitTrackCount,
      crossfadeSeconds,
      smartCrossfade,
      isLoading,
      isUpdating,
      errorMessage,
      setHideLiveRecordings,
      setFamilyMode,
      setCrossfadeSeconds,
      setSmartCrossfade,
      refresh,
      clearError,
    }),
    [
      cleanedTrackCount,
      clearError,
      crossfadeSeconds,
      errorMessage,
      explicitTrackCount,
      familyMode,
      hiddenLiveTrackCount,
      hideLiveRecordings,
      isLoading,
      isUpdating,
      likedLiveTrackCount,
      refresh,
      setCrossfadeSeconds,
      setFamilyMode,
      setHideLiveRecordings,
      setSmartCrossfade,
      smartCrossfade,
      uncleanedExplicitTrackCount,
    ],
  );
}
