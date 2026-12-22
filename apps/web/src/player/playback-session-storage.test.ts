import type { Track } from "@hum/domain";
import { describe, expect, it } from "vitest";
import { createEmptyPlaybackQueueState, createPlaybackQueueStateFromParts } from "./playback-queue";
import {
  PLAYBACK_SESSION_STORAGE_KEY,
  clearPlaybackSession,
  getPlaybackSessionStorageKey,
  readPlaybackSession,
  writePlaybackSession,
} from "./playback-session-storage";

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      store.set(key, value);
    },
    removeItem(key: string): void {
      store.delete(key);
    },
  };
}

function makeTrack(id: string, title: string): Track {
  return {
    id,
    libraryRootId: "root-1",
    relativePath: `${id}.opus`,
    contentHash: `hash-${id}`,
    codec: "opus",
    bitrateKbps: 160,
    durationSeconds: 210,
    sizeBytes: 4_200_000,
    mtimeMs: 1_700_000_000_000,
    artworkHash: null,
    metadata: {
      title,
      artist: "Test Artist",
      album: "Test Album",
      albumArtist: "Test Artist",
      trackNumber: 1,
      year: 2024,
      genres: ["Electronic"],
    },
    preference: "neutral",
    tags: [],
    playCount: 0,
    addedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    missing: false,
  };
}

describe("playback-session-storage", () => {
  it("round-trips structured PlaybackQueue sections, contextSource, shuffle/repeat mode, and resume time", () => {
    const storage = createMemoryStorage();
    const t1 = makeTrack("t1", "Track One");
    const t2 = makeTrack("t2", "Track Two");
    const m1 = makeTrack("m1", "Manual Track");
    const t3 = makeTrack("t3", "Track Three");
    const tracksById = new Map<string, Track>([
      [t1.id, t1],
      [t2.id, t2],
      [m1.id, m1],
      [t3.id, t3],
    ]);

    const state = createPlaybackQueueStateFromParts({
      historyTrackIds: ["t1"],
      currentTrackId: "t2",
      manualTrackIds: ["m1"],
      contextTrackIds: ["t3"],
      originalContextTrackIds: ["t1", "t2", "t3"],
      contextSource: { kind: "album", label: "Test Album" },
      shuffled: true,
      repeatMode: "all",
    });

    writePlaybackSession(state, tracksById, 74.35, storage);

    const restored = readPlaybackSession(storage);
    expect(restored).not.toBeNull();
    expect(restored?.queueState.queue).toEqual({
      trackIds: ["t1", "t2", "m1", "t3"],
      currentIndex: 1,
      shuffled: true,
      repeatMode: "all",
    });
    expect(restored?.queueState.historyTrackIds).toEqual(["t1"]);
    expect(restored?.queueState.manualTrackIds).toEqual(["m1"]);
    expect(restored?.queueState.contextTrackIds).toEqual(["t3"]);
    expect(restored?.queueState.originalContextTrackIds).toEqual(["t1", "t2", "t3"]);
    expect(restored?.queueState.contextSource).toEqual({ kind: "album", label: "Test Album" });
    expect(restored?.currentTime).toBe(74.35);
    expect(restored?.tracks.map((t) => t.id)).toEqual(["t1", "t2", "m1", "t3"]);
  });

  it("hydrates legacy v1 sessions without structured section fields cleanly", () => {
    const storage = createMemoryStorage();
    const t1 = makeTrack("t1", "Track One");
    const t2 = makeTrack("t2", "Track Two");
    storage.setItem(
      PLAYBACK_SESSION_STORAGE_KEY,
      JSON.stringify({
        trackIds: ["t1", "t2"],
        originalTrackIds: ["t1", "t2"],
        currentIndex: 0,
        shuffled: false,
        repeatMode: "off",
        currentTime: 30,
        tracks: [t1, t2],
      }),
    );

    const restored = readPlaybackSession(storage);
    expect(restored).not.toBeNull();
    expect(restored?.queueState.historyTrackIds).toEqual([]);
    expect(restored?.queueState.manualTrackIds).toEqual([]);
    expect(restored?.queueState.contextTrackIds).toEqual(["t2"]);
    expect(restored?.queueState.contextSource).toBeNull();
  });

  it("clears persisted session when queue is empty and ignores corrupt JSON", () => {
    const storage = createMemoryStorage();
    storage.setItem(PLAYBACK_SESSION_STORAGE_KEY, "{not-valid-json");
    expect(readPlaybackSession(storage)).toBeNull();

    writePlaybackSession(createEmptyPlaybackQueueState(), new Map(), 0, storage);
    expect(storage.getItem(PLAYBACK_SESSION_STORAGE_KEY)).toBeNull();

    storage.setItem(PLAYBACK_SESSION_STORAGE_KEY, JSON.stringify({ bogus: true }));
    expect(readPlaybackSession(storage)).toBeNull();

    clearPlaybackSession(storage);
    expect(storage.getItem(PLAYBACK_SESSION_STORAGE_KEY)).toBeNull();
  });

  it("namespaces playback sessions per Profile without cross-profile bleed", () => {
    const storage = createMemoryStorage();
    const t1 = makeTrack("t1", "Gavin Track");
    const t2 = makeTrack("t2", "Brother Track");

    const gavinState = createPlaybackQueueStateFromParts({
      historyTrackIds: [],
      currentTrackId: t1.id,
      manualTrackIds: [],
      contextTrackIds: [],
      originalContextTrackIds: [t1.id],
      contextSource: { kind: "library", label: "Library" },
      shuffled: false,
      repeatMode: "off",
    });
    const brotherState = createPlaybackQueueStateFromParts({
      historyTrackIds: [],
      currentTrackId: t2.id,
      manualTrackIds: [],
      contextTrackIds: [],
      originalContextTrackIds: [t2.id],
      contextSource: { kind: "library", label: "Library" },
      shuffled: true,
      repeatMode: "all",
    });

    writePlaybackSession(gavinState, new Map([[t1.id, t1]]), 42, storage, "default");
    writePlaybackSession(brotherState, new Map([[t2.id, t2]]), 99, storage, "brother-1");

    expect(storage.getItem(getPlaybackSessionStorageKey("default"))).not.toBeNull();
    expect(storage.getItem(getPlaybackSessionStorageKey("brother-1"))).not.toBeNull();

    const gavinRestored = readPlaybackSession(storage, "default");
    const brotherRestored = readPlaybackSession(storage, "brother-1");
    expect(gavinRestored?.tracks.map((t) => t.id)).toEqual(["t1"]);
    expect(gavinRestored?.currentTime).toBe(42);
    expect(brotherRestored?.tracks.map((t) => t.id)).toEqual(["t2"]);
    expect(brotherRestored?.currentTime).toBe(99);
    expect(readPlaybackSession(storage, "other-profile")).toBeNull();

    clearPlaybackSession(storage, "brother-1");
    expect(readPlaybackSession(storage, "brother-1")).toBeNull();
    expect(readPlaybackSession(storage, "default")?.tracks.map((t) => t.id)).toEqual(["t1"]);
  });
});
