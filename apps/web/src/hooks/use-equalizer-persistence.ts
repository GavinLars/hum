import type { EqSettings, ListeningProfile, TrackEqOverride } from "@hum/domain";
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
  readonly trackOverrideCacheRef: MutableRefObject<Map<string, TrackEqOverride | null>>;
  readonly setProfiles: Dispatch<SetStateAction<readonly ListeningProfile[]>>;
  readonly setCurrentTrackOverride: Dispatch<SetStateAction<TrackEqOverride | null>>;
  readonly setErrorMessage: Dispatch<SetStateAction<string | null>>;
}

export interface EqualizerPersistenceController {
  readonly isSaving: boolean;
  scheduleProfileSave(profileId: string, settings: EqSettings): void;
  scheduleTrackSave(trackId: string, settings: EqSettings): void;
  cancelPendingProfileSave(profileId: string): void;
  cancelPendingTrackSave(trackId: string): void;
  flushPendingProfileSave(): void;
  flushPendingTrackSave(): void;
  flushPendingSaves(): void;
  clearPendingTimers(): void;
  beginSave(): void;
  endSave(): void;
}

/**
 * Manages debounced persistence and explicit flush/cancel timers for ListeningProfile
 * and per-track EQ overrides so `useEqualizer` stays focused on audio state and lifecycle.
 */
export function useEqualizerPersistence({
  apiClient,
  canPersistRef,
  currentTrackIdRef,
  trackOverrideCacheRef,
  setProfiles,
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

  return {
    isSaving: pendingSaveCount > 0,
    scheduleProfileSave,
    scheduleTrackSave,
    cancelPendingProfileSave,
    cancelPendingTrackSave,
    flushPendingProfileSave,
    flushPendingTrackSave,
    flushPendingSaves,
    clearPendingTimers,
    beginSave,
    endSave,
  };
}
