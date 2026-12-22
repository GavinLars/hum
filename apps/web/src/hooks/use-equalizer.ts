import {
  type AudioAnalysisBatchStatus,
  DEFAULT_LISTENING_PROFILE_ID,
  DEFAULT_PROFILE_ID,
  type EqSettings,
  FLAT_EQ_SETTINGS,
  type ListeningProfile,
  type TrackAudioAnalysis,
  type TrackEqOverride,
  computeEffectiveEq,
  getBuiltInListeningProfileSeed,
} from "@hum/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";
import {
  type DeviceEqPreferences,
  createFallbackListeningProfiles,
  readDeviceEqPreferences,
  writeDeviceEqPreferences,
} from "../player/eq-storage";
import { type WebAudioEqEngine, createWebAudioEqEngine, isIosWebKit } from "../player/web-audio-eq";
import { useTrackAudioAnalysis } from "./use-track-audio-analysis";

const FALLBACK_TIMESTAMP = "2026-01-01T00:00:00.000Z";
const SAVE_DEBOUNCE_MS = 200;

export interface UseEqualizerOptions {
  readonly apiClient?: HumApiClient | undefined;
  readonly profileId?: string | undefined;
  readonly isAuthenticated: boolean;
  readonly isOnline: boolean;
  readonly currentTrackId: string | null;
  readonly getAudioElement: () => HTMLAudioElement;
}

export interface EqualizerController {
  readonly enabled: boolean;
  readonly autoEqEnabled: boolean;
  readonly loudnessNormalizationEnabled: boolean;
  readonly isWebAudioAttached: boolean;
  readonly profiles: readonly ListeningProfile[];
  readonly activeProfile: ListeningProfile;
  readonly currentTrackOverride: TrackEqOverride | null;
  readonly currentTrackAnalysis: TrackAudioAnalysis | null;
  readonly isAnalyzingCurrentTrack: boolean;
  readonly libraryAnalysisStatus: AudioAnalysisBatchStatus | null;
  readonly isStartingLibraryAnalysis: boolean;
  readonly effectiveEq: EqSettings;
  readonly isLoadingProfiles: boolean;
  readonly isLoadingTrackOverride: boolean;
  readonly isSaving: boolean;
  readonly errorMessage: string | null;
  setEnabled(enabled: boolean): void;
  setAutoEqEnabled(enabled: boolean): void;
  setLoudnessNormalizationEnabled(enabled: boolean): void;
  selectProfile(profileId: string): void;
  updateActiveProfileEq(settings: EqSettings): void;
  resetActiveProfileToDefault(): Promise<void>;
  createCustomProfile(name: string, settings: EqSettings): Promise<ListeningProfile>;
  deleteCustomProfile(profileId: string): Promise<void>;
  updateCurrentTrackOverride(settings: EqSettings): void;
  resetCurrentTrackOverride(): Promise<void>;
  refreshLibraryAnalysisStatus(): Promise<void>;
  startLibraryAnalysis(): Promise<void>;
  flushPendingSaves(): void;
  clearError(): void;
}

interface PendingProfileSave {
  readonly profileId: string;
  readonly settings: EqSettings;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface PendingTrackSave {
  readonly trackId: string;
  readonly settings: EqSettings;
  readonly timer: ReturnType<typeof setTimeout>;
}

export function useEqualizer({
  apiClient = defaultApiClient,
  profileId = DEFAULT_PROFILE_ID,
  isAuthenticated,
  isOnline,
  currentTrackId,
  getAudioElement,
}: UseEqualizerOptions): EqualizerController {
  const initialDevicePrefsRef = useRef<DeviceEqPreferences | null>(null);
  if (initialDevicePrefsRef.current === null) {
    initialDevicePrefsRef.current = readDeviceEqPreferences(undefined, profileId);
  }
  const initialDevicePrefs = initialDevicePrefsRef.current;

  const [enabled, setEnabledState] = useState<boolean>(initialDevicePrefs.enabled);
  const [autoEqEnabled, setAutoEqEnabledState] = useState<boolean>(
    initialDevicePrefs.autoEqEnabled,
  );
  const [loudnessNormalizationEnabled, setLoudnessNormalizationEnabledState] = useState<boolean>(
    initialDevicePrefs.loudnessNormalizationEnabled,
  );
  const [activeProfileId, setActiveProfileId] = useState<string>(
    initialDevicePrefs.activeProfileId,
  );
  const [prefsProfileId, setPrefsProfileId] = useState<string>(profileId);
  const [profiles, setProfiles] = useState<readonly ListeningProfile[]>(
    createFallbackListeningProfiles,
  );
  const [currentTrackOverride, setCurrentTrackOverride] = useState<TrackEqOverride | null>(null);
  const [isLoadingProfiles, setIsLoadingProfiles] = useState(false);
  const [isLoadingTrackOverride, setIsLoadingTrackOverride] = useState(false);
  const [pendingSaveCount, setPendingSaveCount] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isWebAudioAttached, setIsWebAudioAttached] = useState(false);

  const engineRef = useRef<WebAudioEqEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = createWebAudioEqEngine();
  }

  const canPersist = isAuthenticated && isOnline;
  const canPersistRef = useRef(canPersist);
  canPersistRef.current = canPersist;

  const currentTrackIdRef = useRef(currentTrackId);
  currentTrackIdRef.current = currentTrackId;

  const trackOverrideCacheRef = useRef<Map<string, TrackEqOverride | null>>(new Map());
  const pendingProfileSaveRef = useRef<PendingProfileSave | null>(null);
  const pendingTrackSaveRef = useRef<PendingTrackSave | null>(null);

  const activeProfile = useMemo<ListeningProfile>(() => {
    const matched = profiles.find((profile) => profile.id === activeProfileId);
    if (matched) {
      return matched;
    }
    const flat = profiles.find((profile) => profile.id === DEFAULT_LISTENING_PROFILE_ID);
    if (flat) {
      return flat;
    }
    const first = profiles[0];
    if (first) {
      return first;
    }
    return {
      id: DEFAULT_LISTENING_PROFILE_ID,
      name: "Flat",
      isBuiltIn: true,
      bands: FLAT_EQ_SETTINGS.bands,
      preampDb: 0,
      createdAt: FALLBACK_TIMESTAMP,
      updatedAt: FALLBACK_TIMESTAMP,
    };
  }, [activeProfileId, profiles]);

  const activeProfileRef = useRef(activeProfile);
  activeProfileRef.current = activeProfile;

  const handleAnalysisError = useCallback((message: string): void => {
    setErrorMessage(message);
  }, []);

  const analysis = useTrackAudioAnalysis({
    apiClient,
    canSync: canPersist,
    currentTrackId,
    shouldAutoAnalyze: autoEqEnabled || loudnessNormalizationEnabled,
    onError: handleAnalysisError,
  });

  const effectiveEq = useMemo<EqSettings>(
    () =>
      computeEffectiveEq(activeProfile, currentTrackOverride, {
        trackAnalysis: analysis.currentTrackAnalysis,
        autoEqEnabled,
        loudnessNormalizationEnabled,
      }),
    [
      activeProfile,
      analysis.currentTrackAnalysis,
      autoEqEnabled,
      currentTrackOverride,
      loudnessNormalizationEnabled,
    ],
  );

  // Persist per-device EQ toggles & active ListeningProfile in localStorage (guarded against cross-profile race).
  useEffect(() => {
    if (prefsProfileId !== profileId) {
      return;
    }
    writeDeviceEqPreferences(
      { enabled, activeProfileId, autoEqEnabled, loudnessNormalizationEnabled },
      undefined,
      profileId,
    );
  }, [
    activeProfileId,
    autoEqEnabled,
    enabled,
    loudnessNormalizationEnabled,
    prefsProfileId,
    profileId,
  ]);

  // Synchronize live Web Audio API EQ engine.
  // Never attach AudioContext on iOS WebKit so background/lock-screen audio never goes silent.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) {
      return;
    }
    if (isIosWebKit()) {
      setIsWebAudioAttached(false);
      return;
    }
    engine.applySettings(effectiveEq);
    engine.setEnabled(enabled, getAudioElement);
    setIsWebAudioAttached(engine.isAttached());
  }, [effectiveEq, enabled, getAudioElement]);

  const persistProfileNow = useCallback(
    (profileId: string, settings: EqSettings): void => {
      if (!canPersistRef.current) {
        return;
      }
      setPendingSaveCount((count) => count + 1);
      void apiClient
        .updateListeningProfile(profileId, {
          bands: settings.bands,
          preampDb: settings.preampDb,
        })
        .then((saved) => {
          setProfiles((prev) => prev.map((item) => (item.id === saved.id ? saved : item)));
        })
        .catch((err: unknown) => {
          setErrorMessage(
            err instanceof Error ? err.message : "Failed to save ListeningProfile EQ",
          );
        })
        .finally(() => {
          setPendingSaveCount((count) => Math.max(0, count - 1));
        });
    },
    [apiClient],
  );

  const persistTrackOverrideNow = useCallback(
    (trackId: string, settings: EqSettings): void => {
      if (!canPersistRef.current) {
        return;
      }
      setPendingSaveCount((count) => count + 1);
      void apiClient
        .saveTrackEqOverride(trackId, {
          bands: settings.bands,
          preampDb: settings.preampDb,
        })
        .then((saved) => {
          trackOverrideCacheRef.current.set(trackId, saved);
          if (currentTrackIdRef.current === trackId) {
            setCurrentTrackOverride(saved);
          }
        })
        .catch((err: unknown) => {
          setErrorMessage(err instanceof Error ? err.message : "Failed to save Track EQ override");
        })
        .finally(() => {
          setPendingSaveCount((count) => Math.max(0, count - 1));
        });
    },
    [apiClient],
  );

  const flushPendingProfileSave = useCallback((): void => {
    const pending = pendingProfileSaveRef.current;
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    pendingProfileSaveRef.current = null;
    persistProfileNow(pending.profileId, pending.settings);
  }, [persistProfileNow]);

  const flushPendingTrackSave = useCallback((): void => {
    const pending = pendingTrackSaveRef.current;
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    pendingTrackSaveRef.current = null;
    persistTrackOverrideNow(pending.trackId, pending.settings);
  }, [persistTrackOverrideNow]);

  const flushPendingSaves = useCallback((): void => {
    flushPendingProfileSave();
    flushPendingTrackSave();
  }, [flushPendingProfileSave, flushPendingTrackSave]);

  // Dispose Web Audio graph and flush pending debounced saves on unmount.
  useEffect(() => {
    return () => {
      const pendingProfile = pendingProfileSaveRef.current;
      if (pendingProfile) {
        clearTimeout(pendingProfile.timer);
        pendingProfileSaveRef.current = null;
      }
      const pendingTrack = pendingTrackSaveRef.current;
      if (pendingTrack) {
        clearTimeout(pendingTrack.timer);
        pendingTrackSaveRef.current = null;
      }
      engineRef.current?.dispose();
    };
  }, []);

  // Load ListeningProfiles from server when authenticated, online, or active Profile changes.
  useEffect(() => {
    trackOverrideCacheRef.current.clear();
    const prefs = readDeviceEqPreferences(undefined, profileId);
    setEnabledState(prefs.enabled);
    setAutoEqEnabledState(prefs.autoEqEnabled);
    setLoudnessNormalizationEnabledState(prefs.loudnessNormalizationEnabled);
    setActiveProfileId(prefs.activeProfileId);
    setPrefsProfileId(profileId);
    if (!canPersist) {
      return;
    }
    const controller = new AbortController();
    setIsLoadingProfiles(true);
    void apiClient
      .listListeningProfiles(controller.signal)
      .then((items) => {
        if (controller.signal.aborted || items.length === 0) {
          return;
        }
        setProfiles(items);
        setActiveProfileId((prev) =>
          items.some((profile) => profile.id === prev)
            ? prev
            : (items[0]?.id ?? DEFAULT_LISTENING_PROFILE_ID),
        );
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setErrorMessage(err instanceof Error ? err.message : "Failed to load EQ profiles");
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsLoadingProfiles(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [apiClient, canPersist, profileId]);

  // Load per-track EQ override whenever currentTrackId or active Profile changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: profileId intentionally refetches per-profile track overrides.
  useEffect(() => {
    flushPendingTrackSave();

    if (!currentTrackId) {
      setCurrentTrackOverride(null);
      setIsLoadingTrackOverride(false);
      return;
    }

    const cached = trackOverrideCacheRef.current.get(currentTrackId);
    setCurrentTrackOverride(cached ?? null);

    if (!canPersist) {
      setIsLoadingTrackOverride(false);
      return;
    }

    const controller = new AbortController();
    setIsLoadingTrackOverride(true);
    void apiClient
      .getTrackEqOverride(currentTrackId, controller.signal)
      .then((override) => {
        if (controller.signal.aborted) {
          return;
        }
        trackOverrideCacheRef.current.set(currentTrackId, override);
        setCurrentTrackOverride(override);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setErrorMessage(err instanceof Error ? err.message : "Failed to load track EQ override");
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsLoadingTrackOverride(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [apiClient, canPersist, currentTrackId, flushPendingTrackSave, profileId]);

  const setEnabled = useCallback((nextEnabled: boolean): void => {
    setErrorMessage(null);
    setEnabledState(nextEnabled);
  }, []);

  const setAutoEqEnabled = useCallback((nextEnabled: boolean): void => {
    setErrorMessage(null);
    setAutoEqEnabledState(nextEnabled);
  }, []);

  const setLoudnessNormalizationEnabled = useCallback((nextEnabled: boolean): void => {
    setErrorMessage(null);
    setLoudnessNormalizationEnabledState(nextEnabled);
  }, []);

  const selectProfile = useCallback(
    (profileId: string): void => {
      flushPendingProfileSave();
      setErrorMessage(null);
      setActiveProfileId(profileId);
    },
    [flushPendingProfileSave],
  );

  const updateActiveProfileEq = useCallback(
    (settings: EqSettings): void => {
      const target = activeProfileRef.current;
      const now = new Date().toISOString();
      setErrorMessage(null);
      setProfiles((prev) =>
        prev.map((item) =>
          item.id === target.id
            ? {
                ...item,
                bands: settings.bands,
                preampDb: settings.preampDb,
                updatedAt: now,
              }
            : item,
        ),
      );

      if (!canPersistRef.current) {
        return;
      }

      if (pendingProfileSaveRef.current) {
        clearTimeout(pendingProfileSaveRef.current.timer);
      }
      const timer = setTimeout(() => {
        pendingProfileSaveRef.current = null;
        persistProfileNow(target.id, settings);
      }, SAVE_DEBOUNCE_MS);
      pendingProfileSaveRef.current = {
        profileId: target.id,
        settings,
        timer,
      };
    },
    [persistProfileNow],
  );

  const resetActiveProfileToDefault = useCallback(async (): Promise<void> => {
    const target = activeProfileRef.current;
    if (pendingProfileSaveRef.current?.profileId === target.id) {
      clearTimeout(pendingProfileSaveRef.current.timer);
      pendingProfileSaveRef.current = null;
    }

    const builtInSeed = getBuiltInListeningProfileSeed(target.id);
    const resetSettings: EqSettings = builtInSeed
      ? { bands: builtInSeed.bands, preampDb: builtInSeed.preampDb }
      : FLAT_EQ_SETTINGS;

    const now = new Date().toISOString();
    setErrorMessage(null);
    setProfiles((prev) =>
      prev.map((item) =>
        item.id === target.id
          ? {
              ...item,
              bands: resetSettings.bands,
              preampDb: resetSettings.preampDb,
              updatedAt: now,
            }
          : item,
      ),
    );

    if (!canPersistRef.current) {
      return;
    }

    setPendingSaveCount((count) => count + 1);
    try {
      const saved = await apiClient.updateListeningProfile(target.id, {
        bands: resetSettings.bands,
        preampDb: resetSettings.preampDb,
      });
      setProfiles((prev) => prev.map((item) => (item.id === saved.id ? saved : item)));
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to reset ListeningProfile");
    } finally {
      setPendingSaveCount((count) => Math.max(0, count - 1));
    }
  }, [apiClient]);

  const createCustomProfile = useCallback(
    async (name: string, settings: EqSettings): Promise<ListeningProfile> => {
      flushPendingProfileSave();
      setErrorMessage(null);
      setPendingSaveCount((count) => count + 1);
      try {
        const created = await apiClient.createListeningProfile({
          name: name.trim(),
          bands: settings.bands,
          preampDb: settings.preampDb,
        });
        setProfiles((prev) => [...prev, created]);
        setActiveProfileId(created.id);
        return created;
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : "Failed to create custom ListeningProfile";
        setErrorMessage(message);
        throw err;
      } finally {
        setPendingSaveCount((count) => Math.max(0, count - 1));
      }
    },
    [apiClient, flushPendingProfileSave],
  );

  const deleteCustomProfile = useCallback(
    async (profileId: string): Promise<void> => {
      if (pendingProfileSaveRef.current?.profileId === profileId) {
        clearTimeout(pendingProfileSaveRef.current.timer);
        pendingProfileSaveRef.current = null;
      }
      setErrorMessage(null);
      setPendingSaveCount((count) => count + 1);
      try {
        await apiClient.deleteListeningProfile(profileId);
        setProfiles((prev) => prev.filter((item) => item.id !== profileId));
        setActiveProfileId((prev) => (prev === profileId ? DEFAULT_LISTENING_PROFILE_ID : prev));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Failed to delete ListeningProfile";
        setErrorMessage(message);
        throw err;
      } finally {
        setPendingSaveCount((count) => Math.max(0, count - 1));
      }
    },
    [apiClient],
  );

  const updateCurrentTrackOverride = useCallback(
    (settings: EqSettings): void => {
      const trackId = currentTrackIdRef.current;
      if (!trackId) {
        return;
      }
      const optimistic: TrackEqOverride = {
        trackId,
        bands: settings.bands,
        preampDb: settings.preampDb,
        updatedAt: new Date().toISOString(),
      };
      setErrorMessage(null);
      trackOverrideCacheRef.current.set(trackId, optimistic);
      setCurrentTrackOverride(optimistic);

      if (!canPersistRef.current) {
        return;
      }

      if (pendingTrackSaveRef.current) {
        clearTimeout(pendingTrackSaveRef.current.timer);
      }
      const timer = setTimeout(() => {
        pendingTrackSaveRef.current = null;
        persistTrackOverrideNow(trackId, settings);
      }, SAVE_DEBOUNCE_MS);
      pendingTrackSaveRef.current = {
        trackId,
        settings,
        timer,
      };
    },
    [persistTrackOverrideNow],
  );

  const resetCurrentTrackOverride = useCallback(async (): Promise<void> => {
    const trackId = currentTrackIdRef.current;
    if (!trackId) {
      return;
    }
    if (pendingTrackSaveRef.current?.trackId === trackId) {
      clearTimeout(pendingTrackSaveRef.current.timer);
      pendingTrackSaveRef.current = null;
    }

    setErrorMessage(null);
    trackOverrideCacheRef.current.set(trackId, null);
    setCurrentTrackOverride(null);

    if (!canPersistRef.current) {
      return;
    }

    setPendingSaveCount((count) => count + 1);
    try {
      await apiClient.resetTrackEqOverride(trackId);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to reset Track EQ override");
    } finally {
      setPendingSaveCount((count) => Math.max(0, count - 1));
    }
  }, [apiClient]);

  const clearError = useCallback((): void => {
    setErrorMessage(null);
  }, []);

  return useMemo(
    () => ({
      enabled,
      autoEqEnabled,
      loudnessNormalizationEnabled,
      isWebAudioAttached,
      profiles,
      activeProfile,
      currentTrackOverride,
      currentTrackAnalysis: analysis.currentTrackAnalysis,
      isAnalyzingCurrentTrack: analysis.isAnalyzingCurrentTrack,
      libraryAnalysisStatus: analysis.libraryAnalysisStatus,
      isStartingLibraryAnalysis: analysis.isStartingLibraryAnalysis,
      effectiveEq,
      isLoadingProfiles,
      isLoadingTrackOverride,
      isSaving: pendingSaveCount > 0,
      errorMessage,
      setEnabled,
      setAutoEqEnabled,
      setLoudnessNormalizationEnabled,
      selectProfile,
      updateActiveProfileEq,
      resetActiveProfileToDefault,
      createCustomProfile,
      deleteCustomProfile,
      updateCurrentTrackOverride,
      resetCurrentTrackOverride,
      refreshLibraryAnalysisStatus: analysis.refreshLibraryAnalysisStatus,
      startLibraryAnalysis: analysis.startLibraryAnalysis,
      flushPendingSaves,
      clearError,
    }),
    [
      activeProfile,
      analysis.currentTrackAnalysis,
      analysis.isAnalyzingCurrentTrack,
      analysis.isStartingLibraryAnalysis,
      analysis.libraryAnalysisStatus,
      analysis.refreshLibraryAnalysisStatus,
      analysis.startLibraryAnalysis,
      autoEqEnabled,
      clearError,
      createCustomProfile,
      currentTrackOverride,
      deleteCustomProfile,
      effectiveEq,
      enabled,
      errorMessage,
      flushPendingSaves,
      isLoadingProfiles,
      isLoadingTrackOverride,
      isWebAudioAttached,
      loudnessNormalizationEnabled,
      pendingSaveCount,
      profiles,
      resetActiveProfileToDefault,
      resetCurrentTrackOverride,
      selectProfile,
      setAutoEqEnabled,
      setEnabled,
      setLoudnessNormalizationEnabled,
      updateActiveProfileEq,
      updateCurrentTrackOverride,
    ],
  );
}
