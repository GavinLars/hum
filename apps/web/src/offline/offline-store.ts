import {
  type Lyrics,
  LyricsSchema,
  MAX_PLAY_EVENT_SECONDS,
  type OfflineBundle,
  OfflineBundleSchema,
  type Preference,
  PreferenceSchema,
  type StreamAudioVariant,
  StreamAudioVariantSchema,
  type StreamProfile,
  StreamProfileSchema,
  type Track,
  TrackSchema,
} from "@hum/domain";
import { z } from "zod";

export const OFFLINE_DB_NAME = "hum-offline-v1";
export const OFFLINE_DB_VERSION = 3;

const BUNDLES_STORE = "bundles";
const TRACKS_STORE = "tracks";
const PENDING_PREFS_STORE = "pendingPreferences";
const LYRICS_STORE = "lyrics";
const PENDING_PLAY_EVENTS_STORE = "pendingPlayEvents";
const INDEXED_DB_OPEN_TIMEOUT_MS = 2500;

export interface CachedTrackRecord {
  readonly id: string;
  readonly track: Track;
  readonly cachedBytes: number;
  readonly streamProfile: StreamProfile;
  readonly audioVariant?: StreamAudioVariant | undefined;
  readonly cachedAt: string;
}

const CachedTrackRecordSchema: z.ZodType<CachedTrackRecord> = z.strictObject({
  id: z.string().min(1),
  track: TrackSchema,
  cachedBytes: z.int().nonnegative(),
  streamProfile: StreamProfileSchema,
  audioVariant: StreamAudioVariantSchema.optional(),
  cachedAt: z.iso.datetime({ offset: true }),
});

export interface PendingPreferenceMutation {
  readonly trackId: string;
  readonly preference: Preference;
  readonly queuedAt: string;
  readonly profileId?: string | undefined;
}

const PendingPreferenceMutationSchema: z.ZodType<PendingPreferenceMutation> = z.strictObject({
  trackId: z.string().min(1),
  preference: PreferenceSchema,
  queuedAt: z.iso.datetime({ offset: true }),
  profileId: z.string().trim().min(1).max(200).optional(),
});

export interface PendingPlayEvent {
  readonly id: string;
  readonly trackId: string;
  readonly listenedSeconds: number;
  readonly completed: boolean;
  readonly playedAt: string;
  readonly profileId?: string | undefined;
}

const PendingPlayEventSchema: z.ZodType<PendingPlayEvent> = z.strictObject({
  id: z.string().min(1),
  trackId: z.string().min(1),
  listenedSeconds: z.number().finite().positive().max(MAX_PLAY_EVENT_SECONDS),
  completed: z.boolean(),
  playedAt: z.iso.datetime({ offset: true }),
  profileId: z.string().trim().min(1).max(200).optional(),
});

export interface OfflineMetadataStore {
  listBundles(): Promise<readonly OfflineBundle[]>;
  getBundle(id: string): Promise<OfflineBundle | null>;
  putBundle(bundle: OfflineBundle): Promise<void>;
  deleteBundle(id: string): Promise<void>;

  listCachedTracks(): Promise<readonly CachedTrackRecord[]>;
  getCachedTrack(trackId: string): Promise<CachedTrackRecord | null>;
  putCachedTrack(record: CachedTrackRecord): Promise<void>;
  deleteCachedTrack(trackId: string): Promise<void>;

  listPendingPreferences(): Promise<readonly PendingPreferenceMutation[]>;
  putPendingPreference(mutation: PendingPreferenceMutation): Promise<void>;
  deletePendingPreference(trackId: string): Promise<void>;

  getCachedLyrics(trackId: string): Promise<Lyrics | null>;
  putCachedLyrics(lyrics: Lyrics): Promise<void>;
  deleteCachedLyrics(trackId: string): Promise<void>;

  listPendingPlayEvents(): Promise<readonly PendingPlayEvent[]>;
  putPendingPlayEvent(event: PendingPlayEvent): Promise<void>;
  deletePendingPlayEvent(id: string): Promise<void>;
}

function idbRequestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function idbTransactionComplete(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function openOfflineDatabase(
  indexedDb: IDBFactory,
  onVersionChange?: () => void,
): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error("Timed out opening IndexedDB offline store"));
      }
    }, INDEXED_DB_OPEN_TIMEOUT_MS);

    const finishResolve = (db: IDBDatabase): void => {
      if (settled) {
        db.close();
        return;
      }
      settled = true;
      clearTimeout(timer);
      db.onversionchange = () => {
        db.close();
        onVersionChange?.();
      };
      resolve(db);
    };

    const finishReject = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      reject(err);
    };

    const request = indexedDb.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(BUNDLES_STORE)) {
        db.createObjectStore(BUNDLES_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(TRACKS_STORE)) {
        db.createObjectStore(TRACKS_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(PENDING_PREFS_STORE)) {
        db.createObjectStore(PENDING_PREFS_STORE, { keyPath: "trackId" });
      }
      if (!db.objectStoreNames.contains(LYRICS_STORE)) {
        db.createObjectStore(LYRICS_STORE, { keyPath: "trackId" });
      }
      if (!db.objectStoreNames.contains(PENDING_PLAY_EVENTS_STORE)) {
        db.createObjectStore(PENDING_PLAY_EVENTS_STORE, { keyPath: "id" });
      }
    };
    request.onblocked = () => {
      finishReject(new Error("IndexedDB upgrade is blocked by another open tab"));
    };
    request.onsuccess = () => finishResolve(request.result);
    request.onerror = () => finishReject(request.error ?? new Error("Unable to open IndexedDB"));
  });
}

function parseValidRecords<T>(rawList: readonly unknown[], schema: z.ZodType<T>): T[] {
  const valid: T[] = [];
  for (const raw of rawList) {
    const parsed = schema.safeParse(raw);
    if (parsed.success) {
      valid.push(parsed.data);
    }
  }
  return valid;
}

export function createIndexedDbOfflineStore(
  indexedDb: IDBFactory = globalThis.indexedDB,
): OfflineMetadataStore {
  let dbPromise: Promise<IDBDatabase> | null = null;

  function getDb(): Promise<IDBDatabase> {
    if (!dbPromise) {
      dbPromise = openOfflineDatabase(indexedDb, () => {
        dbPromise = null;
      }).catch((err: unknown) => {
        dbPromise = null;
        throw err;
      });
    }
    return dbPromise;
  }

  return {
    async listBundles(): Promise<readonly OfflineBundle[]> {
      const db = await getDb();
      const tx = db.transaction(BUNDLES_STORE, "readonly");
      const raw: unknown[] = await idbRequestToPromise(tx.objectStore(BUNDLES_STORE).getAll());
      return parseValidRecords(raw, OfflineBundleSchema).sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt),
      );
    },

    async getBundle(id: string): Promise<OfflineBundle | null> {
      const db = await getDb();
      const tx = db.transaction(BUNDLES_STORE, "readonly");
      const raw: unknown = await idbRequestToPromise(tx.objectStore(BUNDLES_STORE).get(id));
      const parsed = OfflineBundleSchema.safeParse(raw);
      return parsed.success ? parsed.data : null;
    },

    async putBundle(bundle: OfflineBundle): Promise<void> {
      const validated = OfflineBundleSchema.parse(bundle);
      const db = await getDb();
      const tx = db.transaction(BUNDLES_STORE, "readwrite");
      tx.objectStore(BUNDLES_STORE).put(validated);
      await idbTransactionComplete(tx);
    },

    async deleteBundle(id: string): Promise<void> {
      const db = await getDb();
      const tx = db.transaction(BUNDLES_STORE, "readwrite");
      tx.objectStore(BUNDLES_STORE).delete(id);
      await idbTransactionComplete(tx);
    },

    async listCachedTracks(): Promise<readonly CachedTrackRecord[]> {
      const db = await getDb();
      const tx = db.transaction(TRACKS_STORE, "readonly");
      const raw: unknown[] = await idbRequestToPromise(tx.objectStore(TRACKS_STORE).getAll());
      return parseValidRecords(raw, CachedTrackRecordSchema);
    },

    async getCachedTrack(trackId: string): Promise<CachedTrackRecord | null> {
      const db = await getDb();
      const tx = db.transaction(TRACKS_STORE, "readonly");
      const raw: unknown = await idbRequestToPromise(tx.objectStore(TRACKS_STORE).get(trackId));
      const parsed = CachedTrackRecordSchema.safeParse(raw);
      return parsed.success ? parsed.data : null;
    },

    async putCachedTrack(record: CachedTrackRecord): Promise<void> {
      const validated = CachedTrackRecordSchema.parse(record);
      const db = await getDb();
      const tx = db.transaction(TRACKS_STORE, "readwrite");
      tx.objectStore(TRACKS_STORE).put(validated);
      await idbTransactionComplete(tx);
    },

    async deleteCachedTrack(trackId: string): Promise<void> {
      const db = await getDb();
      const tx = db.transaction(TRACKS_STORE, "readwrite");
      tx.objectStore(TRACKS_STORE).delete(trackId);
      await idbTransactionComplete(tx);
    },

    async listPendingPreferences(): Promise<readonly PendingPreferenceMutation[]> {
      const db = await getDb();
      const tx = db.transaction(PENDING_PREFS_STORE, "readonly");
      const raw: unknown[] = await idbRequestToPromise(
        tx.objectStore(PENDING_PREFS_STORE).getAll(),
      );
      return parseValidRecords(raw, PendingPreferenceMutationSchema).sort((a, b) =>
        a.queuedAt.localeCompare(b.queuedAt),
      );
    },

    async putPendingPreference(mutation: PendingPreferenceMutation): Promise<void> {
      const validated = PendingPreferenceMutationSchema.parse(mutation);
      const db = await getDb();
      const tx = db.transaction(PENDING_PREFS_STORE, "readwrite");
      tx.objectStore(PENDING_PREFS_STORE).put(validated);
      await idbTransactionComplete(tx);
    },

    async deletePendingPreference(trackId: string): Promise<void> {
      const db = await getDb();
      const tx = db.transaction(PENDING_PREFS_STORE, "readwrite");
      tx.objectStore(PENDING_PREFS_STORE).delete(trackId);
      await idbTransactionComplete(tx);
    },

    async getCachedLyrics(trackId: string): Promise<Lyrics | null> {
      const db = await getDb();
      const tx = db.transaction(LYRICS_STORE, "readonly");
      const raw: unknown = await idbRequestToPromise(tx.objectStore(LYRICS_STORE).get(trackId));
      const parsed = LyricsSchema.safeParse(raw);
      return parsed.success ? parsed.data : null;
    },

    async putCachedLyrics(lyrics: Lyrics): Promise<void> {
      const validated = LyricsSchema.parse(lyrics);
      const db = await getDb();
      const tx = db.transaction(LYRICS_STORE, "readwrite");
      tx.objectStore(LYRICS_STORE).put(validated);
      await idbTransactionComplete(tx);
    },

    async deleteCachedLyrics(trackId: string): Promise<void> {
      const db = await getDb();
      const tx = db.transaction(LYRICS_STORE, "readwrite");
      tx.objectStore(LYRICS_STORE).delete(trackId);
      await idbTransactionComplete(tx);
    },

    async listPendingPlayEvents(): Promise<readonly PendingPlayEvent[]> {
      const db = await getDb();
      const tx = db.transaction(PENDING_PLAY_EVENTS_STORE, "readonly");
      const raw: unknown[] = await idbRequestToPromise(
        tx.objectStore(PENDING_PLAY_EVENTS_STORE).getAll(),
      );
      return parseValidRecords(raw, PendingPlayEventSchema).sort((a, b) =>
        a.playedAt.localeCompare(b.playedAt),
      );
    },

    async putPendingPlayEvent(event: PendingPlayEvent): Promise<void> {
      const validated = PendingPlayEventSchema.parse(event);
      const db = await getDb();
      const tx = db.transaction(PENDING_PLAY_EVENTS_STORE, "readwrite");
      tx.objectStore(PENDING_PLAY_EVENTS_STORE).put(validated);
      await idbTransactionComplete(tx);
    },

    async deletePendingPlayEvent(id: string): Promise<void> {
      const db = await getDb();
      const tx = db.transaction(PENDING_PLAY_EVENTS_STORE, "readwrite");
      tx.objectStore(PENDING_PLAY_EVENTS_STORE).delete(id);
      await idbTransactionComplete(tx);
    },
  };
}

/**
 * In-memory OfflineMetadataStore adapter used in Vitest and environments without IndexedDB.
 */
export function createMemoryOfflineStore(): OfflineMetadataStore {
  const bundles = new Map<string, OfflineBundle>();
  const tracks = new Map<string, CachedTrackRecord>();
  const pendingPrefs = new Map<string, PendingPreferenceMutation>();
  const lyricsMap = new Map<string, Lyrics>();
  const pendingPlayEvents = new Map<string, PendingPlayEvent>();

  return {
    async listBundles(): Promise<readonly OfflineBundle[]> {
      return Array.from(bundles.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },

    async getBundle(id: string): Promise<OfflineBundle | null> {
      return bundles.get(id) ?? null;
    },

    async putBundle(bundle: OfflineBundle): Promise<void> {
      const validated = OfflineBundleSchema.parse(bundle);
      bundles.set(validated.id, validated);
    },

    async deleteBundle(id: string): Promise<void> {
      bundles.delete(id);
    },

    async listCachedTracks(): Promise<readonly CachedTrackRecord[]> {
      return Array.from(tracks.values());
    },

    async getCachedTrack(trackId: string): Promise<CachedTrackRecord | null> {
      return tracks.get(trackId) ?? null;
    },

    async putCachedTrack(record: CachedTrackRecord): Promise<void> {
      const validated = CachedTrackRecordSchema.parse(record);
      tracks.set(validated.id, validated);
    },

    async deleteCachedTrack(trackId: string): Promise<void> {
      tracks.delete(trackId);
    },

    async listPendingPreferences(): Promise<readonly PendingPreferenceMutation[]> {
      return Array.from(pendingPrefs.values()).sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
    },

    async putPendingPreference(mutation: PendingPreferenceMutation): Promise<void> {
      const validated = PendingPreferenceMutationSchema.parse(mutation);
      pendingPrefs.set(validated.trackId, validated);
    },

    async deletePendingPreference(trackId: string): Promise<void> {
      pendingPrefs.delete(trackId);
    },

    async getCachedLyrics(trackId: string): Promise<Lyrics | null> {
      return lyricsMap.get(trackId) ?? null;
    },

    async putCachedLyrics(lyrics: Lyrics): Promise<void> {
      const validated = LyricsSchema.parse(lyrics);
      lyricsMap.set(validated.trackId, validated);
    },

    async deleteCachedLyrics(trackId: string): Promise<void> {
      lyricsMap.delete(trackId);
    },

    async listPendingPlayEvents(): Promise<readonly PendingPlayEvent[]> {
      return Array.from(pendingPlayEvents.values()).sort((a, b) =>
        a.playedAt.localeCompare(b.playedAt),
      );
    },

    async putPendingPlayEvent(event: PendingPlayEvent): Promise<void> {
      const validated = PendingPlayEventSchema.parse(event);
      pendingPlayEvents.set(validated.id, validated);
    },

    async deletePendingPlayEvent(id: string): Promise<void> {
      pendingPlayEvents.delete(id);
    },
  };
}
