import type {
  CleanVariantInput,
  ContentRating,
  LyricsProfanityScanResult,
  Track,
} from "@hum/domain";
import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";
import type { LibrarySettingsController } from "./use-library-settings";

export const FamilyModeContext = createContext<boolean>(false);

export function useFamilyModeActive(): boolean {
  return useContext(FamilyModeContext);
}

export interface UseFamilyModeOptions {
  readonly apiClient?: HumApiClient | undefined;
  readonly isAuthenticated: boolean;
  readonly isOnline: boolean;
  readonly librarySettings: LibrarySettingsController;
  readonly onTrackUpdated: (track: Track) => void;
  readonly onLibraryChanged: () => void;
}

export interface FamilyModeController {
  readonly enabled: boolean;
  readonly explicitTrackCount: number;
  readonly cleanedTrackCount: number;
  readonly uncleanedExplicitTrackCount: number;
  readonly isUpdating: boolean;
  readonly isScanningLyrics: boolean;
  readonly drawerOpen: boolean;
  readonly lastScanResult: LyricsProfanityScanResult | null;
  readonly errorMessage: string | null;
  setEnabled(enabled: boolean): Promise<void>;
  openDrawer(): void;
  closeDrawer(): void;
  scanLyrics(): Promise<LyricsProfanityScanResult | null>;
  setTrackContentRating(trackId: string, contentRating: ContentRating): Promise<Track | null>;
  linkCleanVariant(trackId: string, input: CleanVariantInput): Promise<Track | null>;
  unlinkCleanVariant(trackId: string): Promise<Track | null>;
  clearError(): void;
}

export function useFamilyMode(options: UseFamilyModeOptions): FamilyModeController {
  const apiClient = options.apiClient ?? defaultApiClient;
  const { isAuthenticated, isOnline, librarySettings } = options;
  const onTrackUpdatedRef = useRef(options.onTrackUpdated);
  onTrackUpdatedRef.current = options.onTrackUpdated;
  const onLibraryChangedRef = useRef(options.onLibraryChanged);
  onLibraryChangedRef.current = options.onLibraryChanged;

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isScanningLyrics, setIsScanningLyrics] = useState(false);
  const [isMutatingTrack, setIsMutatingTrack] = useState(false);
  const [lastScanResult, setLastScanResult] = useState<LyricsProfanityScanResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const setEnabled = useCallback(
    async (enabled: boolean): Promise<void> => {
      setErrorMessage(null);
      await librarySettings.setFamilyMode(enabled);
    },
    [librarySettings],
  );

  const openDrawer = useCallback((): void => {
    setDrawerOpen(true);
  }, []);

  const closeDrawer = useCallback((): void => {
    setDrawerOpen(false);
  }, []);

  const scanLyrics = useCallback(async (): Promise<LyricsProfanityScanResult | null> => {
    if (!isAuthenticated || !isOnline) {
      return null;
    }
    setIsScanningLyrics(true);
    setErrorMessage(null);
    try {
      const result = await apiClient.scanLyricsForExplicit();
      setLastScanResult(result);
      librarySettings.refresh();
      onLibraryChangedRef.current();
      return result;
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to scan lyrics for explicit words",
      );
      return null;
    } finally {
      setIsScanningLyrics(false);
    }
  }, [apiClient, isAuthenticated, isOnline, librarySettings]);

  const setTrackContentRating = useCallback(
    async (trackId: string, contentRating: ContentRating): Promise<Track | null> => {
      if (!isAuthenticated || !isOnline) {
        return null;
      }
      setIsMutatingTrack(true);
      setErrorMessage(null);
      try {
        const updated = await apiClient.setTrackContentRating(trackId, contentRating);
        onTrackUpdatedRef.current(updated);
        librarySettings.refresh();
        onLibraryChangedRef.current();
        return updated;
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to update content rating");
        return null;
      } finally {
        setIsMutatingTrack(false);
      }
    },
    [apiClient, isAuthenticated, isOnline, librarySettings],
  );

  const linkCleanVariant = useCallback(
    async (trackId: string, input: CleanVariantInput): Promise<Track | null> => {
      if (!isAuthenticated || !isOnline) {
        return null;
      }
      setIsMutatingTrack(true);
      setErrorMessage(null);
      try {
        const result = await apiClient.setTrackCleanVariant(trackId, input);
        onTrackUpdatedRef.current(result.track);
        librarySettings.refresh();
        onLibraryChangedRef.current();
        return result.track;
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to link clean version");
        return null;
      } finally {
        setIsMutatingTrack(false);
      }
    },
    [apiClient, isAuthenticated, isOnline, librarySettings],
  );

  const unlinkCleanVariant = useCallback(
    async (trackId: string): Promise<Track | null> => {
      if (!isAuthenticated || !isOnline) {
        return null;
      }
      setIsMutatingTrack(true);
      setErrorMessage(null);
      try {
        const updated = await apiClient.deleteTrackCleanVariant(trackId);
        onTrackUpdatedRef.current(updated);
        librarySettings.refresh();
        onLibraryChangedRef.current();
        return updated;
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to remove clean version");
        return null;
      } finally {
        setIsMutatingTrack(false);
      }
    },
    [apiClient, isAuthenticated, isOnline, librarySettings],
  );

  const clearError = useCallback((): void => {
    setErrorMessage(null);
  }, []);

  return useMemo(
    () => ({
      enabled: librarySettings.familyMode,
      explicitTrackCount: librarySettings.explicitTrackCount,
      cleanedTrackCount: librarySettings.cleanedTrackCount,
      uncleanedExplicitTrackCount: librarySettings.uncleanedExplicitTrackCount,
      isUpdating: librarySettings.isUpdating || isMutatingTrack,
      isScanningLyrics,
      drawerOpen,
      lastScanResult,
      errorMessage: errorMessage ?? librarySettings.errorMessage,
      setEnabled,
      openDrawer,
      closeDrawer,
      scanLyrics,
      setTrackContentRating,
      linkCleanVariant,
      unlinkCleanVariant,
      clearError,
    }),
    [
      clearError,
      closeDrawer,
      drawerOpen,
      errorMessage,
      isMutatingTrack,
      isScanningLyrics,
      lastScanResult,
      librarySettings.cleanedTrackCount,
      librarySettings.errorMessage,
      librarySettings.explicitTrackCount,
      librarySettings.familyMode,
      librarySettings.isUpdating,
      librarySettings.uncleanedExplicitTrackCount,
      linkCleanVariant,
      openDrawer,
      scanLyrics,
      setEnabled,
      setTrackContentRating,
      unlinkCleanVariant,
    ],
  );
}
