import type { MetadataEnrichmentStatus } from "@hum/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type HumApiClient,
  type StartMetadataEnrichmentRequestOptions,
  defaultApiClient,
} from "../api/client";

const ENRICHMENT_POLL_INTERVAL_MS = 1500;

export interface UseMetadataEnrichmentOptions {
  readonly apiClient?: HumApiClient | undefined;
  readonly isAuthenticated: boolean;
  readonly isOnline: boolean;
  readonly isActiveSection: boolean;
  readonly onLibraryChanged?: (() => void) | undefined;
}

export interface MetadataEnrichmentController {
  readonly status: MetadataEnrichmentStatus | null;
  readonly isStarting: boolean;
  readonly errorMessage: string | null;
  start(options?: StartMetadataEnrichmentRequestOptions): Promise<MetadataEnrichmentStatus | null>;
  refresh(signal?: AbortSignal): Promise<void>;
  clearError(): void;
}

export function computeEnrichmentProgressPercent(status: MetadataEnrichmentStatus | null): number {
  if (!status) {
    return 0;
  }
  if (status.totalAlbums <= 0) {
    return status.state === "completed" ? 100 : 0;
  }
  return Math.min(
    100,
    Math.max(0, Math.round((status.processedAlbums / status.totalAlbums) * 100)),
  );
}

/**
 * Manages triggering and polling the background MusicBrainz metadata enrichment batch job.
 */
export function useMetadataEnrichment(
  options: UseMetadataEnrichmentOptions,
): MetadataEnrichmentController {
  const apiClient = options.apiClient ?? defaultApiClient;
  const { isAuthenticated, isOnline, isActiveSection, onLibraryChanged } = options;

  const [status, setStatus] = useState<MetadataEnrichmentStatus | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isMountedRef = useRef(true);
  const previousStateRef = useRef<MetadataEnrichmentStatus["state"] | null>(null);
  const onLibraryChangedRef = useRef(onLibraryChanged);
  onLibraryChangedRef.current = onLibraryChanged;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const applyNextStatus = useCallback((next: MetadataEnrichmentStatus): void => {
    const prevState = previousStateRef.current;
    previousStateRef.current = next.state;
    setStatus(next);
    if (prevState === "running" && next.state === "completed" && next.updatedTracks > 0) {
      onLibraryChangedRef.current?.();
    }
  }, []);

  const refresh = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      if (!isAuthenticated || !isOnline) {
        return;
      }
      try {
        const next = await apiClient.getMetadataEnrichmentStatus(signal);
        if (signal?.aborted || !isMountedRef.current) {
          return;
        }
        applyNextStatus(next);
      } catch (err: unknown) {
        if (signal?.aborted || !isMountedRef.current) {
          return;
        }
        setErrorMessage(
          err instanceof Error ? err.message : "Failed to load MusicBrainz enrichment status",
        );
      }
    },
    [apiClient, applyNextStatus, isAuthenticated, isOnline],
  );

  // Fetch current enrichment status whenever the Folders view is opened.
  useEffect(() => {
    if (!isAuthenticated || !isOnline || !isActiveSection) {
      return;
    }
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => {
      controller.abort();
    };
  }, [isActiveSection, isAuthenticated, isOnline, refresh]);

  const isRunning = status?.state === "running";

  // Poll live progress while the background MusicBrainz job is running.
  useEffect(() => {
    if (!isAuthenticated || !isOnline || !isRunning) {
      return;
    }
    const controller = new AbortController();
    const timer = setInterval(() => {
      void apiClient
        .getMetadataEnrichmentStatus(controller.signal)
        .then((next) => {
          if (controller.signal.aborted || !isMountedRef.current) {
            return;
          }
          applyNextStatus(next);
        })
        .catch(() => {
          // Leave previous status intact on transient polling failures.
        });
    }, ENRICHMENT_POLL_INTERVAL_MS);

    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [apiClient, applyNextStatus, isAuthenticated, isOnline, isRunning]);

  const start = useCallback(
    async (
      requestOptions?: StartMetadataEnrichmentRequestOptions,
    ): Promise<MetadataEnrichmentStatus | null> => {
      if (!isAuthenticated || !isOnline) {
        return null;
      }
      setIsStarting(true);
      setErrorMessage(null);
      try {
        const next = await apiClient.startMetadataEnrichment(requestOptions);
        if (isMountedRef.current) {
          applyNextStatus(next);
        }
        return next;
      } catch (err: unknown) {
        if (isMountedRef.current) {
          setErrorMessage(
            err instanceof Error ? err.message : "Failed to start MusicBrainz enrichment",
          );
        }
        return null;
      } finally {
        if (isMountedRef.current) {
          setIsStarting(false);
        }
      }
    },
    [apiClient, applyNextStatus, isAuthenticated, isOnline],
  );

  const clearError = useCallback((): void => {
    setErrorMessage(null);
  }, []);

  return useMemo(
    () => ({
      status,
      isStarting,
      errorMessage,
      start,
      refresh,
      clearError,
    }),
    [clearError, errorMessage, isStarting, refresh, start, status],
  );
}
