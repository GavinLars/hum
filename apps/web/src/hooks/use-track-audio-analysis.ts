import type { AudioAnalysisBatchStatus, TrackAudioAnalysis } from "@hum/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { HumApiClient } from "../api/client";

const BATCH_STATUS_POLL_INTERVAL_MS = 2000;

function hasCompletedLoudnessAnalysis(analysis: TrackAudioAnalysis): boolean {
  return analysis.loudnessAnalyzed !== false;
}

export interface UseTrackAudioAnalysisOptions {
  readonly apiClient: HumApiClient;
  readonly canSync: boolean;
  readonly canAnalyze?: boolean | undefined;
  readonly currentTrackId: string | null;
  readonly shouldAutoAnalyze: boolean;
  readonly onError: (message: string) => void;
}

export interface TrackAudioAnalysisController {
  readonly currentTrackAnalysis: TrackAudioAnalysis | null;
  readonly isAnalyzingCurrentTrack: boolean;
  readonly libraryAnalysisStatus: AudioAnalysisBatchStatus | null;
  readonly isStartingLibraryAnalysis: boolean;
  refreshLibraryAnalysisStatus(): Promise<void>;
  startLibraryAnalysis(): Promise<void>;
}

/**
 * Manages per-track cached TrackAudioAnalysis lookup, lazy background FFmpeg analysis
 * when an unanalyzed Track starts playing online, and bounded library batch analysis polling.
 */
export function useTrackAudioAnalysis({
  apiClient,
  canSync,
  canAnalyze = false,
  currentTrackId,
  shouldAutoAnalyze,
  onError,
}: UseTrackAudioAnalysisOptions): TrackAudioAnalysisController {
  const [currentTrackAnalysis, setCurrentTrackAnalysis] = useState<TrackAudioAnalysis | null>(null);
  const [isAnalyzingCurrentTrack, setIsAnalyzingCurrentTrack] = useState(false);
  const [libraryAnalysisStatus, setLibraryAnalysisStatus] =
    useState<AudioAnalysisBatchStatus | null>(null);
  const [isStartingLibraryAnalysis, setIsStartingLibraryAnalysis] = useState(false);

  const analysisCacheRef = useRef<Map<string, TrackAudioAnalysis>>(new Map());
  const inFlightTrackIdsRef = useRef<Set<string>>(new Set());
  const attemptedFailedTrackIdsRef = useRef<Set<string>>(new Set());
  const currentTrackIdRef = useRef<string | null>(currentTrackId);
  currentTrackIdRef.current = currentTrackId;

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Load cached analysis for currentTrackId and lazily trigger background analysis when missing.
  useEffect(() => {
    if (!currentTrackId) {
      setCurrentTrackAnalysis(null);
      setIsAnalyzingCurrentTrack(false);
      return;
    }

    const cached = analysisCacheRef.current.get(currentTrackId);
    if (cached) {
      setCurrentTrackAnalysis(cached);
      setIsAnalyzingCurrentTrack(false);
      return;
    }

    setCurrentTrackAnalysis(null);

    if (!canSync) {
      setIsAnalyzingCurrentTrack(false);
      return;
    }

    const controller = new AbortController();
    const targetTrackId = currentTrackId;

    void apiClient
      .getTrackAudioAnalysis(targetTrackId, controller.signal)
      .then((existing) => {
        if (controller.signal.aborted || !isMountedRef.current) {
          return;
        }
        if (existing !== null) {
          if (hasCompletedLoudnessAnalysis(existing)) {
            analysisCacheRef.current.set(targetTrackId, existing);
            if (currentTrackIdRef.current === targetTrackId) {
              setCurrentTrackAnalysis(existing);
              setIsAnalyzingCurrentTrack(false);
            }
            return;
          }
          if (currentTrackIdRef.current === targetTrackId) {
            setCurrentTrackAnalysis(existing);
          }
        }

        if (inFlightTrackIdsRef.current.has(targetTrackId)) {
          if (currentTrackIdRef.current === targetTrackId) {
            setIsAnalyzingCurrentTrack(true);
          }
          return;
        }

        if (
          !canAnalyze ||
          !shouldAutoAnalyze ||
          attemptedFailedTrackIdsRef.current.has(targetTrackId)
        ) {
          return;
        }

        inFlightTrackIdsRef.current.add(targetTrackId);
        if (currentTrackIdRef.current === targetTrackId) {
          setIsAnalyzingCurrentTrack(true);
        }

        void apiClient
          .analyzeTrackAudio(targetTrackId)
          .then((computed) => {
            analysisCacheRef.current.set(targetTrackId, computed);
            if (isMountedRef.current && currentTrackIdRef.current === targetTrackId) {
              setCurrentTrackAnalysis(computed);
            }
          })
          .catch(() => {
            attemptedFailedTrackIdsRef.current.add(targetTrackId);
          })
          .finally(() => {
            inFlightTrackIdsRef.current.delete(targetTrackId);
            if (isMountedRef.current && currentTrackIdRef.current === targetTrackId) {
              setIsAnalyzingCurrentTrack(false);
            }
          });
      })
      .catch(() => {
        // Ignore transient or aborted lookup errors during track switches.
      });

    return () => {
      controller.abort();
    };
  }, [apiClient, canAnalyze, canSync, currentTrackId, shouldAutoAnalyze]);

  const refreshLibraryAnalysisStatus = useCallback(async (): Promise<void> => {
    if (!canAnalyze) {
      return;
    }
    try {
      const status = await apiClient.getLibraryAudioAnalysisStatus();
      if (isMountedRef.current) {
        setLibraryAnalysisStatus(status);
      }
    } catch {
      // Leave previous status intact on transient polling failures.
    }
  }, [apiClient, canAnalyze]);

  const startLibraryAnalysis = useCallback(async (): Promise<void> => {
    if (!canAnalyze) {
      return;
    }
    setIsStartingLibraryAnalysis(true);
    try {
      const status = await apiClient.startLibraryAudioAnalysis();
      if (isMountedRef.current) {
        setLibraryAnalysisStatus(status);
      }
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : "Failed to start library audio analysis");
    } finally {
      if (isMountedRef.current) {
        setIsStartingLibraryAnalysis(false);
      }
    }
  }, [apiClient, canAnalyze, onError]);

  const isBatchRunning = libraryAnalysisStatus?.state === "running";

  // Poll library batch analysis status while a background run is active.
  useEffect(() => {
    if (!canAnalyze || !isBatchRunning) {
      return;
    }

    const controller = new AbortController();
    const timer = setInterval(() => {
      void apiClient
        .getLibraryAudioAnalysisStatus(controller.signal)
        .then((nextStatus) => {
          if (controller.signal.aborted || !isMountedRef.current) {
            return;
          }
          setLibraryAnalysisStatus(nextStatus);

          // If the currently playing track was analyzed during the batch, hydrate it smoothly.
          const activeId = currentTrackIdRef.current;
          if (activeId && !analysisCacheRef.current.has(activeId)) {
            void apiClient
              .getTrackAudioAnalysis(activeId, controller.signal)
              .then((found) => {
                if (
                  found !== null &&
                  hasCompletedLoudnessAnalysis(found) &&
                  isMountedRef.current &&
                  currentTrackIdRef.current === activeId
                ) {
                  analysisCacheRef.current.set(activeId, found);
                  setCurrentTrackAnalysis(found);
                }
              })
              .catch(() => undefined);
          }
        })
        .catch(() => undefined);
    }, BATCH_STATUS_POLL_INTERVAL_MS);

    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [apiClient, canAnalyze, isBatchRunning]);

  return useMemo(
    () => ({
      currentTrackAnalysis,
      isAnalyzingCurrentTrack,
      libraryAnalysisStatus,
      isStartingLibraryAnalysis,
      refreshLibraryAnalysisStatus,
      startLibraryAnalysis,
    }),
    [
      currentTrackAnalysis,
      isAnalyzingCurrentTrack,
      isStartingLibraryAnalysis,
      libraryAnalysisStatus,
      refreshLibraryAnalysisStatus,
      startLibraryAnalysis,
    ],
  );
}
