import type { Track } from "@hum/domain";
import { HumApiError } from "../api/client";
import type { OfflineMetadataStore } from "./offline-store";

export interface AlbumBundleTarget {
  readonly album: string;
  readonly artist: string | null;
}

export function formatAlbumBundleName(albumSummary: AlbumBundleTarget): string {
  const albumTitle = albumSummary.album.trim() || "Unknown Album";
  const artistName = albumSummary.artist?.trim() ?? "";
  const combined =
    artistName && artistName.toLowerCase() !== "unknown artist"
      ? `${albumTitle} — ${artistName}`
      : albumTitle;
  return combined.length > 200 ? `${combined.slice(0, 199)}…` : combined;
}

export function isQuotaExceededError(err: unknown): boolean {
  if (err instanceof DOMException) {
    return err.name === "QuotaExceededError" || err.name === "NS_ERROR_DOM_QUOTA_REACHED";
  }
  return err instanceof Error && err.name === "QuotaExceededError";
}

export function isPermanentClientSyncError(err: unknown): boolean {
  if (!(err instanceof HumApiError)) {
    return false;
  }
  return (
    err.status >= 400 &&
    err.status < 500 &&
    err.status !== 401 &&
    err.status !== 408 &&
    err.status !== 429
  );
}

export async function updateCachedTrackSnapshot(
  store: OfflineMetadataStore,
  saved: Track,
): Promise<void> {
  const cached = await store.getCachedTrack(saved.id);
  if (!cached) {
    return;
  }
  await store.putCachedTrack({
    ...cached,
    track: saved,
  });
}

export interface FlushPendingQueueConfig<TItem> {
  readonly store: OfflineMetadataStore;
  readonly listPending: () => Promise<readonly TItem[]>;
  readonly getKey: (item: TItem) => string;
  readonly send: (item: TItem) => Promise<Track>;
  readonly remove: (key: string) => Promise<void>;
}

export interface FlushPendingQueueResult {
  readonly syncedTracks: readonly Track[];
  readonly remainingCount: number;
  readonly failedKeys: readonly string[];
  readonly droppedKeys: readonly string[];
}

export async function flushPendingQueue<TItem>(
  config: FlushPendingQueueConfig<TItem>,
): Promise<FlushPendingQueueResult> {
  const pending = await config.listPending();
  const syncedTracks: Track[] = [];
  const failedKeys: string[] = [];
  const droppedKeys: string[] = [];

  for (const item of pending) {
    const key = config.getKey(item);
    try {
      const saved = await config.send(item);
      await config.remove(key);
      syncedTracks.push(saved);
      await updateCachedTrackSnapshot(config.store, saved);
    } catch (err: unknown) {
      if (isPermanentClientSyncError(err)) {
        await config.remove(key);
        droppedKeys.push(key);
      } else {
        failedKeys.push(key);
      }
    }
  }

  const remaining = await config.listPending();
  return {
    syncedTracks,
    remainingCount: remaining.length,
    failedKeys,
    droppedKeys,
  };
}
