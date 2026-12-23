import {
  DEFAULT_LISTENING_PROFILE_ID,
  type EqSettings,
  FLAT_EQ_SETTINGS,
  type ListeningProfile,
  type TrackEqOverride,
  canonicalBuiltInListeningProfileId,
  getBuiltInListeningProfileSeed,
} from "@hum/domain";
import {
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
  useCallback,
  useRef,
  useState,
} from "react";
import type { HumApiClient } from "../api/client";

const SAVE_DEBOUNCE_MS = 200;

export function findFlatListeningProfile(
  profiles: readonly ListeningProfile[],
): ListeningProfile | undefined {
  return profiles.find(
    (profile) => canonicalBuiltInListeningProfileId(profile.id) === DEFAULT_LISTENING_PROFILE_ID,
  );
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

export interface UseEqualizerPersistenceOptions {
  readonly apiClient: HumApiClient;
  readonly canPersistRef: MutableRefObject<boolean>;
  readonly currentTrackIdRef: MutableRefObject<string | null>;
  readonly activeProfileRef: MutableRefObject<ListeningProfile>;
  readonly profilesRef: MutableRefObject<readonly ListeningProfile[]>;
  readonly trackOverrideCacheRef: MutableRefObject<Map<string, TrackEqOverride | null>>;
  readonly setProfiles: Dispatch<SetStateAction<readonly ListeningProfile[]>>;
  readonly setActiveProfileId: Dispatch<SetStateAction<string>>;
  readonly setCurrentTrackOverride: Dispatch<SetStateAction<TrackEqOverride | null>>;
  readonly setErrorMessage: Dispatch<SetStateAction<string | null>>;
}

export interface EqualizerPersistenceController {
  readonly isSaving: boolean;
  updateActiveProfileEq(settings: EqSettings): void;
  resetActiveProfileToDefault(): Promise<void>;
  createCustomProfile(name: string, settings: EqSettings): Promise<ListeningProfile>;
  deleteCustomProfile(profileId: string): Promise<void>;
  updateCurrentTrackOverride(settings: EqSettings): void;
  resetCurrentTrackOverride(): Promise<void>;
  flushPendingProfileSave(): void;
  flushPendingTrackSave(): void;
  flushPendingSaves(): void;
  clearPendingTimers(): void;
}

/**
 * Manages debounced persistence, CRUD mutations, and explicit flush/cancel timers
 * for ListeningProfiles and per-track EQ overrides so `useEqualizer` stays focused
 * on audio engine synchronization and lifecycle.
 */
export function useEqualizerPersistence({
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
}: UseEqualizerPersistenceOptions): EqualizerPersistenceController {
  const [pendingSaveCount, setPendingSaveCount] = useState(0);
  const pendingProfileSaveRef = useRef<PendingProfileSave | null>(null);
  const pendingTrackSaveRef = useRef<PendingTrackSave | null>(null);

  const beginSave = useCallback((): void => {
    setPendingSaveCount((count) => count + 1);
  }, []);

  const endSave = useCallback((): void => {
    setPendingSaveCount((count) => Math.max(0, count - 1));
  }, []);

  const persistProfileNow = useCallback(
    (profileId: string, settings: EqSettings): void => {
      if (!canPersistRef.current) {
        return;
      }
      beginSave();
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
          endSave();
        });
    },
    [apiClient, beginSave, canPersistRef, endSave, setErrorMessage, setProfiles],
  );

  const persistTrackOverrideNow = useCallback(
    (trackId: string, settings: EqSettings): void => {
      if (!canPersistRef.current) {
        return;
      }
      beginSave();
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
          endSave();
        });
    },
    [
      apiClient,
      beginSave,
      canPersistRef,
      currentTrackIdRef,
      endSave,
      setCurrentTrackOverride,
      setErrorMessage,
      trackOverrideCacheRef,
    ],
  );

  const scheduleProfileSave = useCallback(
    (profileId: string, settings: EqSettings): void => {
      if (!canPersistRef.current) {
        return;
      }
      if (pendingProfileSaveRef.current) {
        clearTimeout(pendingProfileSaveRef.current.timer);
      }
      const timer = setTimeout(() => {
        pendingProfileSaveRef.current = null;
        persistProfileNow(profileId, settings);
      }, SAVE_DEBOUNCE_MS);
      pendingProfileSaveRef.current = { profileId, settings, timer };
    },
    [canPersistRef, persistProfileNow],
  );

  const scheduleTrackSave = useCallback(
    (trackId: string, settings: EqSettings): void => {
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
      pendingTrackSaveRef.current = { trackId, settings, timer };
    },
    [canPersistRef, persistTrackOverrideNow],
  );

  const cancelPendingProfileSave = useCallback((profileId: string): void => {
    if (pendingProfileSaveRef.current?.profileId === profileId) {
      clearTimeout(pendingProfileSaveRef.current.timer);
      pendingProfileSaveRef.current = null;
    }
  }, []);

  const cancelPendingTrackSave = useCallback((trackId: string): void => {
    if (pendingTrackSaveRef.current?.trackId === trackId) {
      clearTimeout(pendingTrackSaveRef.current.timer);
      pendingTrackSaveRef.current = null;
    }
  }, []);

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

  const clearPendingTimers = useCallback((): void => {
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
  }, []);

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
      scheduleProfileSave(target.id, settings);
    },
    [activeProfileRef, scheduleProfileSave, setErrorMessage, setProfiles],
  );

  const resetActiveProfileToDefault = useCallback(async (): Promise<void> => {
    const target = activeProfileRef.current;
    cancelPendingProfileSave(target.id);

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

    beginSave();
    try {
      const saved = await apiClient.updateListeningProfile(target.id, {
        bands: resetSettings.bands,
        preampDb: resetSettings.preampDb,
      });
      setProfiles((prev) => prev.map((item) => (item.id === saved.id ? saved : item)));
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to reset ListeningProfile");
    } finally {
      endSave();
    }
  }, [
    activeProfileRef,
    apiClient,
    beginSave,
    canPersistRef,
    cancelPendingProfileSave,
    endSave,
    setErrorMessage,
    setProfiles,
  ]);

  const createCustomProfile = useCallback(
    async (name: string, settings: EqSettings): Promise<ListeningProfile> => {
      flushPendingProfileSave();
      setErrorMessage(null);
      beginSave();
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
        endSave();
      }
    },
    [
      apiClient,
      beginSave,
      endSave,
      flushPendingProfileSave,
      setActiveProfileId,
      setErrorMessage,
      setProfiles,
    ],
  );

  const deleteCustomProfile = useCallback(
    async (listeningProfileId: string): Promise<void> => {
      cancelPendingProfileSave(listeningProfileId);
      setErrorMessage(null);
      beginSave();
      try {
        await apiClient.deleteListeningProfile(listeningProfileId);
        const remaining = profilesRef.current.filter((item) => item.id !== listeningProfileId);
        const fallbackId =
          findFlatListeningProfile(remaining)?.id ??
          remaining[0]?.id ??
          DEFAULT_LISTENING_PROFILE_ID;
        setProfiles(remaining);
        setActiveProfileId((prev) => (prev === listeningProfileId ? fallbackId : prev));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Failed to delete ListeningProfile";
        setErrorMessage(message);
        throw err;
      } finally {
        endSave();
      }
    },
    [
      apiClient,
      beginSave,
      cancelPendingProfileSave,
      endSave,
      profilesRef,
      setActiveProfileId,
      setErrorMessage,
      setProfiles,
    ],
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
      scheduleTrackSave(trackId, settings);
    },
    [
      currentTrackIdRef,
      scheduleTrackSave,
      setCurrentTrackOverride,
      setErrorMessage,
      trackOverrideCacheRef,
    ],
  );

  const resetCurrentTrackOverride = useCallback(async (): Promise<void> => {
    const trackId = currentTrackIdRef.current;
    if (!trackId) {
      return;
    }
    cancelPendingTrackSave(trackId);

    setErrorMessage(null);
    trackOverrideCacheRef.current.set(trackId, null);
    setCurrentTrackOverride(null);

    if (!canPersistRef.current) {
      return;
    }

    beginSave();
    try {
      await apiClient.resetTrackEqOverride(trackId);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to reset Track EQ override");
    } finally {
      endSave();
    }
  }, [
    apiClient,
    beginSave,
    canPersistRef,
    cancelPendingTrackSave,
    currentTrackIdRef,
    endSave,
    setCurrentTrackOverride,
    setErrorMessage,
    trackOverrideCacheRef,
  ]);

  return {
    isSaving: pendingSaveCount > 0,
    updateActiveProfileEq,
    resetActiveProfileToDefault,
    createCustomProfile,
    deleteCustomProfile,
    updateCurrentTrackOverride,
    resetCurrentTrackOverride,
    flushPendingProfileSave,
    flushPendingTrackSave,
    flushPendingSaves,
    clearPendingTimers,
  };
}
