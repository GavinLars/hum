import { describe, expect, it } from "vitest";
import type { KeyValueStorageLike } from "./eq-storage";
import {
  DEFAULT_EXPANDED_PLAYER_LAYOUT,
  EXPANDED_PLAYER_LAYOUT_STORAGE_KEY,
  readExpandedPlayerLayout,
  writeExpandedPlayerLayout,
} from "./expanded-player-layout";

function createMemoryStorage(): KeyValueStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe("expanded-player-layout", () => {
  it("returns default layout when storage is missing or empty", () => {
    expect(readExpandedPlayerLayout(null)).toEqual(DEFAULT_EXPANDED_PLAYER_LAYOUT);
    expect(readExpandedPlayerLayout(createMemoryStorage())).toEqual(DEFAULT_EXPANDED_PLAYER_LAYOUT);
  });

  it("persists and restores all 4 toggle combinations", () => {
    const storage = createMemoryStorage();
    const states = [
      { showLyrics: false, showQueue: false },
      { showLyrics: true, showQueue: false },
      { showLyrics: false, showQueue: true },
      { showLyrics: true, showQueue: true },
    ] as const;

    for (const state of states) {
      writeExpandedPlayerLayout(state, storage);
      expect(readExpandedPlayerLayout(storage)).toEqual(state);
    }
  });

  it("falls back to defaults on corrupt or extra-field JSON", () => {
    const storage = createMemoryStorage();
    storage.setItem(EXPANDED_PLAYER_LAYOUT_STORAGE_KEY, "{not-json");
    expect(readExpandedPlayerLayout(storage)).toEqual(DEFAULT_EXPANDED_PLAYER_LAYOUT);

    storage.setItem(
      EXPANDED_PLAYER_LAYOUT_STORAGE_KEY,
      JSON.stringify({ showLyrics: true, showQueue: false, extra: 123 }),
    );
    expect(readExpandedPlayerLayout(storage)).toEqual(DEFAULT_EXPANDED_PLAYER_LAYOUT);
  });

  it("swallows storage quota errors gracefully", () => {
    const throwingStorage: KeyValueStorageLike = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
    };
    expect(() =>
      writeExpandedPlayerLayout({ showLyrics: false, showQueue: true }, throwingStorage),
    ).not.toThrow();
    expect(readExpandedPlayerLayout(throwingStorage)).toEqual(DEFAULT_EXPANDED_PLAYER_LAYOUT);
  });
});
