import {
  type LibraryRoot,
  type LibraryRootKind,
  LibraryRootKindSchema,
  type ScanRun,
} from "@hum/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type CreateLibraryRootInput, type HumApiClient, defaultApiClient } from "../api/client";
import {
  type MetadataEnrichmentController,
  useMetadataEnrichment,
} from "./use-metadata-enrichment";

const DEFAULT_SCAN_HISTORY_LIMIT = 20;

export type ScanningTarget =
  | { readonly scope: "all" }
  | { readonly scope: "root"; readonly libraryRootId: string }
  | null;

export interface LibraryRootDraft {
  readonly name: string;
  readonly path: string;
  readonly kind: string;
}

export type LibraryRootDraftValidation =
  | { readonly ok: true; readonly value: CreateLibraryRootInput }
  | { readonly ok: false; readonly message: string };

export function validateLibraryRootDraft(draft: LibraryRootDraft): LibraryRootDraftValidation {
  const name = draft.name.trim();
  if (name.length === 0) {
    return { ok: false, message: "Folder name is required." };
  }
  if (name.length > 200) {
    return { ok: false, message: "Folder name must be 200 characters or fewer." };
  }

  const folderPath = draft.path.trim();
  if (folderPath.length === 0) {
    return { ok: false, message: "Folder path is required." };
  }
  if (folderPath.length > 2000) {
    return { ok: false, message: "Folder path must be 2000 characters or fewer." };
  }

  const parsedKind = LibraryRootKindSchema.safeParse(draft.kind);
  if (!parsedKind.success) {
    return { ok: false, message: 'Kind must be "watched" or "uploads".' };
  }

  return {
    ok: true,
    value: {
      name,
      path: folderPath,
      kind: parsedKind.data satisfies LibraryRootKind,
    },
  };
}

export function mergeScanRuns(
  existing: readonly ScanRun[],
  incoming: readonly ScanRun[],
  maxItems: number = DEFAULT_SCAN_HISTORY_LIMIT,
): readonly ScanRun[] {
  const byId = new Map<string, ScanRun>();
  for (const run of existing) {
    byId.set(run.id, run);
  }
  for (const run of incoming) {
    byId.set(run.id, run);
  }
  return Array.from(byId.values())
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .slice(0, maxItems);
}

export function getLatestScanRunForRoot(
  scanRuns: readonly ScanRun[],
  libraryRootId: string,
): ScanRun | null {
  for (const run of scanRuns) {
    if (run.libraryRootIds.includes(libraryRootId)) {
      return run;
    }
  }
  return null;
}

export interface UseLibraryRootsOptions {
  readonly apiClient?: HumApiClient | undefined;
  readonly isAuthenticated: boolean;
  readonly isOnline: boolean;
  readonly isActiveSection: boolean;
  readonly onLibraryChanged?: (() => void) | undefined;
}

export interface LibraryRootsController {
  readonly libraryRoots: readonly LibraryRoot[];
  readonly scanRuns: readonly ScanRun[];
  readonly isLoading: boolean;
  readonly scanningTarget: ScanningTarget;
  readonly isSubmittingRoot: boolean;
  readonly deletingRootId: string | null;
  readonly errorMessage: string | null;
  readonly enrichment: MetadataEnrichmentController;
  refresh(): Promise<void>;
  createRoot(input: CreateLibraryRootInput): Promise<LibraryRoot>;
  deleteRoot(id: string): Promise<void>;
  scanAll(): Promise<readonly ScanRun[]>;
  scanRoot(libraryRootId: string): Promise<readonly ScanRun[]>;
  clearError(): void;
}

/**
 * Manages registered LibraryRoots, manual scan triggers, and recent ScanRun history.
 */
export function useLibraryRoots(options: UseLibraryRootsOptions): LibraryRootsController {
  const apiClient = options.apiClient ?? defaultApiClient;
  const { isAuthenticated, isOnline, isActiveSection, onLibraryChanged } = options;

  const [libraryRoots, setLibraryRoots] = useState<readonly LibraryRoot[]>([]);
  const [scanRuns, setScanRuns] = useState<readonly ScanRun[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [scanningTarget, setScanningTarget] = useState<ScanningTarget>(null);
  const [isSubmittingRoot, setIsSubmittingRoot] = useState(false);
  const [deletingRootId, setDeletingRootId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const onLibraryChangedRef = useRef(onLibraryChanged);
  onLibraryChangedRef.current = onLibraryChanged;

  const handleEnrichmentLibraryChanged = useCallback((): void => {
    onLibraryChangedRef.current?.();
  }, []);

  const enrichment = useMetadataEnrichment({
    apiClient,
    isAuthenticated,
    isOnline,
    isActiveSection,
    onLibraryChanged: handleEnrichmentLibraryChanged,
  });
  const refreshEnrichment = enrichment.refresh;

  const loadData = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      if (!isAuthenticated || !isOnline) {
        return;
      }
      setIsLoading(true);
      setErrorMessage(null);
      try {
        const [roots, runs] = await Promise.all([
          apiClient.listLibraryRoots(signal),
          apiClient.listScanRuns(DEFAULT_SCAN_HISTORY_LIMIT, signal),
        ]);
        if (signal?.aborted) {
          return;
        }
        setLibraryRoots(roots);
        setScanRuns(runs);
      } catch (err: unknown) {
        if (signal?.aborted) {
          return;
        }
        setErrorMessage(
          err instanceof Error ? err.message : "Failed to load Library Roots and scan history",
        );
      } finally {
        if (!signal?.aborted) {
          setIsLoading(false);
        }
      }
    },
    [apiClient, isAuthenticated, isOnline],
  );

  // Load initial LibraryRoot count once authenticated so the Sidebar badge stays accurate.
  useEffect(() => {
    if (!isAuthenticated || !isOnline) {
      return;
    }
    const controller = new AbortController();
    void apiClient
      .listLibraryRoots(controller.signal)
      .then((roots) => {
        if (!controller.signal.aborted) {
          setLibraryRoots(roots);
        }
      })
      .catch(() => {
        // Non-fatal; full load retries when opening the Library Folders view.
      });
    return () => {
      controller.abort();
    };
  }, [apiClient, isAuthenticated, isOnline]);

  // Refresh both LibraryRoots and recent ScanRuns whenever the Folders view is opened.
  useEffect(() => {
    if (!isAuthenticated || !isOnline || !isActiveSection) {
      return;
    }
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => {
      controller.abort();
    };
  }, [isActiveSection, isAuthenticated, isOnline, loadData]);

  const refresh = useCallback(async (): Promise<void> => {
    await Promise.all([loadData(), refreshEnrichment()]);
  }, [loadData, refreshEnrichment]);

  const createRoot = useCallback(
    async (input: CreateLibraryRootInput): Promise<LibraryRoot> => {
      setIsSubmittingRoot(true);
      setErrorMessage(null);
      try {
        const created = await apiClient.createLibraryRoot(input);
        setLibraryRoots((prev) => [...prev, created]);
        // Refresh scan runs because newly added watched roots may trigger a background scan.
        void apiClient
          .listScanRuns(DEFAULT_SCAN_HISTORY_LIMIT)
          .then((runs) => setScanRuns(runs))
          .catch(() => undefined);
        onLibraryChangedRef.current?.();
        return created;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Failed to add Library Root";
        setErrorMessage(message);
        throw err;
      } finally {
        setIsSubmittingRoot(false);
      }
    },
    [apiClient],
  );

  const deleteRoot = useCallback(
    async (id: string): Promise<void> => {
      setDeletingRootId(id);
      setErrorMessage(null);
      try {
        await apiClient.deleteLibraryRoot(id);
        setLibraryRoots((prev) => prev.filter((root) => root.id !== id));
        onLibraryChangedRef.current?.();
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Failed to remove Library Root";
        setErrorMessage(message);
        throw err;
      } finally {
        setDeletingRootId(null);
      }
    },
    [apiClient],
  );

  const scanAll = useCallback(async (): Promise<readonly ScanRun[]> => {
    setScanningTarget({ scope: "all" });
    setErrorMessage(null);
    try {
      const completed = await apiClient.triggerScan();
      setScanRuns((prev) => mergeScanRuns(prev, completed));
      const latestRuns = await apiClient.listScanRuns(DEFAULT_SCAN_HISTORY_LIMIT).catch(() => null);
      if (latestRuns) {
        setScanRuns(latestRuns);
      }
      onLibraryChangedRef.current?.();
      return completed;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to scan Library Roots";
      setErrorMessage(message);
      throw err;
    } finally {
      setScanningTarget(null);
    }
  }, [apiClient]);

  const scanRoot = useCallback(
    async (libraryRootId: string): Promise<readonly ScanRun[]> => {
      setScanningTarget({ scope: "root", libraryRootId });
      setErrorMessage(null);
      try {
        const completed = await apiClient.triggerScan(libraryRootId);
        setScanRuns((prev) => mergeScanRuns(prev, completed));
        const latestRuns = await apiClient
          .listScanRuns(DEFAULT_SCAN_HISTORY_LIMIT)
          .catch(() => null);
        if (latestRuns) {
          setScanRuns(latestRuns);
        }
        onLibraryChangedRef.current?.();
        return completed;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Failed to rescan Library Root";
        setErrorMessage(message);
        throw err;
      } finally {
        setScanningTarget(null);
      }
    },
    [apiClient],
  );

  const clearError = useCallback((): void => {
    setErrorMessage(null);
  }, []);

  return useMemo(
    () => ({
      libraryRoots,
      scanRuns,
      isLoading,
      scanningTarget,
      isSubmittingRoot,
      deletingRootId,
      errorMessage,
      enrichment,
      refresh,
      createRoot,
      deleteRoot,
      scanAll,
      scanRoot,
      clearError,
    }),
    [
      clearError,
      createRoot,
      deleteRoot,
      deletingRootId,
      enrichment,
      errorMessage,
      isLoading,
      isSubmittingRoot,
      libraryRoots,
      refresh,
      scanAll,
      scanRoot,
      scanRuns,
      scanningTarget,
    ],
  );
}
