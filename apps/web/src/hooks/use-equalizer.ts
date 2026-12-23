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
import { findFlatListeningProfile, useEqualizerPersistence } from "./use-equalizer-persistence";
import { useTrackAudioAnalysis } from "./use-track-audio-analysis";

const FALLBACK_TIMESTAMP = "2026-01-01T00:00:00.000Z";

export interface UseEqualizerOptions {
  readonly apiClient?: HumApiClient | undefined;
  readonly profileId?: string | undefined;
  readonly isAuthenticated: boolean;
  readonly isAdmin?: boolean | undefined;
  readonly isOnline: boolean;
  readonly currentTrackId: string | null;
  readonly getAudioElement: () => HTMLAudioElement;
  readonly webAudioEngine?: WebAudioEqEngine | undefined;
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

export function useEqualizer({
  apiClient = defaultApiClient,
  profileId = DEFAULT_PROFILE_ID,
  isAuthenticated,
  isAdmin = false,
  isOnline,
  currentTrackId,
  getAudioElement,
  webAudioEngine,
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
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isWebAudioAttached, setIsWebAudioAttached] = useState(false);

  const ownsEngineRef = useRef<boolean>(webAudioEngine === undefined);
  const engineRef = useRef<WebAudioEqEngine | null>(webAudioEngine ?? null);
  if (!engineRef.current) {
    ownsEngineRef.current = true;
    engineRef.current = createWebAudioEqEngine();
  } else if (webAudioEngine !== undefined && engineRef.current !== webAudioEngine) {
    ownsEngineRef.current = false;
    engineRef.current = webAudioEngine;
  }

  const canPersist = isAuthenticated && isOnline;
  const canPersistRef = useRef(canPersist);
  canPersistRef.current = canPersist;

  const currentTrackIdRef = useRef(currentTrackId);
  currentTrackIdRef.current = currentTrackId;

  const trackOverrideCacheRef = useRef<Map<string, TrackEqOverride | null>>(new Map());

  const activeProfile = useMemo<ListeningProfile>(() => {
    const matched = profiles.find((profile) => profile.id === activeProfileId);
    if (matched) {
      return matched;
    }
    const flat = findFlatListeningProfile(profiles);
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
  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;

  const persistence = useEqualizerPersistence({
    apiClient,
    canPersistRef,
    currentTrackIdRef,
    activeProfileRef,
    profilesRef,
    trackOverrideCacheRef,
    setProfiles,
    setActiveProfileId,
    setCurrentTrackOverride,
    setErrorMessage,
  });

  const handleAnalysisError = useCallback((message: string): void => {
    setErrorMessage(message);
  }, []);

  const analysis = useTrackAudioAnalysis({
    apiClient,
    canSync: canPersist,
    canAnalyze: canPersist && isAdmin,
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

  // Dispose owned Web Audio graph and clear pending debounced timers on unmount.
  const clearPendingTimers = persistence.clearPendingTimers;
  useEffect(() => {
    return () => {
      clearPendingTimers();
      if (ownsEngineRef.current) {
        engineRef.current?.dispose();
      }
    };
  }, [clearPendingTimers]);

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
            : (findFlatListeningProfile(items)?.id ?? items[0]?.id ?? DEFAULT_LISTENING_PROFILE_ID),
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

  const flushPendingTrackSave = persistence.flushPendingTrackSave;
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

  const flushPendingProfileSave = persistence.flushPendingProfileSave;
  const selectProfile = useCallback(
    (nextProfileId: string): void => {
      flushPendingProfileSave();
      setErrorMessage(null);
      setActiveProfileId(nextProfileId);
    },
    [flushPendingProfileSave],
  );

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
      isSaving: persistence.isSaving,
      errorMessage,
      setEnabled,
      setAutoEqEnabled,
      setLoudnessNormalizationEnabled,
      selectProfile,
      updateActiveProfileEq: persistence.updateActiveProfileEq,
      resetActiveProfileToDefault: persistence.resetActiveProfileToDefault,
      createCustomProfile: persistence.createCustomProfile,
      deleteCustomProfile: persistence.deleteCustomProfile,
      updateCurrentTrackOverride: persistence.updateCurrentTrackOverride,
      resetCurrentTrackOverride: persistence.resetCurrentTrackOverride,
      refreshLibraryAnalysisStatus: analysis.refreshLibraryAnalysisStatus,
      startLibraryAnalysis: analysis.startLibraryAnalysis,
      flushPendingSaves: persistence.flushPendingSaves,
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
      currentTrackOverride,
      effectiveEq,
      enabled,
      errorMessage,
      isLoadingProfiles,
      isLoadingTrackOverride,
      isWebAudioAttached,
      loudnessNormalizationEnabled,
      persistence.createCustomProfile,
      persistence.deleteCustomProfile,
      persistence.flushPendingSaves,
      persistence.isSaving,
      persistence.resetActiveProfileToDefault,
      persistence.resetCurrentTrackOverride,
      persistence.updateActiveProfileEq,
      persistence.updateCurrentTrackOverride,
      profiles,
      selectProfile,
      setAutoEqEnabled,
      setEnabled,
      setLoudnessNormalizationEnabled,
    ],
  );
}
