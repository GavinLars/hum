import type { HumDatabase } from "@hum/db";
import type { LibraryRoot, ScanRun } from "@hum/domain";
import type { LibraryIndexer, WatchHandle } from "@hum/library-indexer";

export interface WatcherManagerOptions {
  readonly db: HumDatabase;
  readonly indexer: LibraryIndexer;
  readonly debounceMs?: number | undefined;
  readonly onScanComplete?: ((rootId: string, scanRun: ScanRun) => void) | undefined;
  readonly onError?: ((rootId: string, error: unknown) => void) | undefined;
}

export interface WatcherManager {
  startAll(): Promise<void>;
  watchAndScanRoot(root: LibraryRoot): Promise<void>;
  unwatchRoot(libraryRootId: string): Promise<void>;
  listWatchedRootIds(): readonly string[];
  close(): Promise<void>;
}

const DEFAULT_DEBOUNCE_MS = 1000;

export function createWatcherManager(options: WatcherManagerOptions): WatcherManager {
  const handles = new Map<string, WatchHandle>();
  const starting = new Set<string>();
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  let closed = false;

  const reportError = (rootId: string, error: unknown): void => {
    if (options.onError) {
      options.onError(rootId, error);
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[hum watcher] LibraryRoot "${rootId}" error: ${message}`);
  };

  async function watchAndScanRoot(root: LibraryRoot): Promise<void> {
    if (closed || root.kind !== "watched") {
      return;
    }
    if (handles.has(root.id) || starting.has(root.id)) {
      return;
    }

    starting.add(root.id);
    try {
      const handle = await options.indexer.watchRoot(root.id, {
        debounceMs,
        onScanComplete: (scanRun) => {
          options.onScanComplete?.(root.id, scanRun);
        },
        onError: (err) => {
          reportError(root.id, err);
        },
      });

      if (closed) {
        await handle.close();
        return;
      }
      handles.set(root.id, handle);

      const initialScan = await options.indexer.scanRoot(root.id);
      if (!closed) {
        options.onScanComplete?.(root.id, initialScan);
      }
    } catch (err) {
      reportError(root.id, err);
    } finally {
      starting.delete(root.id);
    }
  }

  async function startAll(): Promise<void> {
    if (closed) {
      return;
    }
    const roots = options.db.libraryRoots.list().filter((root) => root.kind === "watched");
    await Promise.all(roots.map((root) => watchAndScanRoot(root)));
  }

  async function unwatchRoot(libraryRootId: string): Promise<void> {
    const handle = handles.get(libraryRootId);
    if (!handle) {
      return;
    }
    handles.delete(libraryRootId);
    await handle.close();
  }

  function listWatchedRootIds(): readonly string[] {
    return Array.from(handles.keys());
  }

  async function close(): Promise<void> {
    closed = true;
    const active = Array.from(handles.values());
    handles.clear();
    await Promise.all(active.map((handle) => handle.close()));
  }

  return {
    startAll,
    watchAndScanRoot,
    unwatchRoot,
    listWatchedRootIds,
    close,
  };
}
