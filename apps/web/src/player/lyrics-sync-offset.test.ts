import { describe, expect, it } from "vitest";
import type { KeyValueStorageLike } from "./eq-storage";
import {
  LYRICS_SYNC_OFFSET_STORAGE_KEY,
  MAX_LYRICS_SYNC_OFFSET_MS,
  MIN_LYRICS_SYNC_OFFSET_MS,
  clampLyricsSyncOffsetMs,
  formatLyricsSyncOffset,
  readTrackLyricsSyncOffsetMs,
  writeTrackLyricsSyncOffsetMs,
} from "./lyrics-sync-offset";

function createMemoryStorage(): KeyValueStorageLike & { readonly data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem(key: string): string | null {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      data.set(key, value);
    },
  };
}

describe("lyrics-sync-offset storage", () => {
  it("clamps and formats sync offsets cleanly", () => {
    expect(clampLyricsSyncOffsetMs(Number.NaN)).toBe(0);
    expect(clampLyricsSyncOffsetMs(99_999)).toBe(MAX_LYRICS_SYNC_OFFSET_MS);
    expect(clampLyricsSyncOffsetMs(-99_999)).toBe(MIN_LYRICS_SYNC_OFFSET_MS);
    expect(formatLyricsSyncOffset(0)).toBe("0.0s");
    expect(formatLyricsSyncOffset(250)).toBe("+0.25s");
    expect(formatLyricsSyncOffset(-250)).toBe("-0.25s");
    expect(formatLyricsSyncOffset(500)).toBe("+0.5s");
    expect(formatLyricsSyncOffset(-1000)).toBe("-1.0s");
  });

  it("persists per-track offsets independently and deletes entries when reset to zero", () => {
    const storage = createMemoryStorage();
    expect(readTrackLyricsSyncOffsetMs("trk-1", storage)).toBe(0);

    writeTrackLyricsSyncOffsetMs("trk-1", 250, storage);
    writeTrackLyricsSyncOffsetMs("trk-2", -500, storage);
    expect(readTrackLyricsSyncOffsetMs("trk-1", storage)).toBe(250);
    expect(readTrackLyricsSyncOffsetMs("trk-2", storage)).toBe(-500);

    writeTrackLyricsSyncOffsetMs("trk-1", 0, storage);
    expect(readTrackLyricsSyncOffsetMs("trk-1", storage)).toBe(0);
    expect(readTrackLyricsSyncOffsetMs("trk-2", storage)).toBe(-500);

    const raw = storage.data.get(LYRICS_SYNC_OFFSET_STORAGE_KEY);
    expect(raw).toBeDefined();
    expect(JSON.parse(raw ?? "{}")).toEqual({ "trk-2": -500 });
  });

  it("recovers safely from corrupted or out-of-range storage payloads", () => {
    const storage = createMemoryStorage();
    storage.setItem(LYRICS_SYNC_OFFSET_STORAGE_KEY, "{not-json");
    expect(readTrackLyricsSyncOffsetMs("trk-1", storage)).toBe(0);

    storage.setItem(LYRICS_SYNC_OFFSET_STORAGE_KEY, JSON.stringify({ "trk-1": 999_999 }));
    expect(readTrackLyricsSyncOffsetMs("trk-1", storage)).toBe(0);
  });
});
