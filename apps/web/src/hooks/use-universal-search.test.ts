import { describe, expect, it } from "vitest";
import {
  MAX_RECENT_SEARCHES,
  RECENT_SEARCHES_STORAGE_KEY,
  appendRecentSearch,
  readRecentSearches,
  writeRecentSearches,
} from "./use-universal-search.js";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length(): number {
      return map.size;
    },
    clear(): void {
      map.clear();
    },
    getItem(key: string): string | null {
      return map.get(key) ?? null;
    },
    key(index: number): string | null {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      map.delete(key);
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
  };
}

describe("use-universal-search recent search storage", () => {
  it("deduplicates case-insensitively, moves latest to front, and caps length", () => {
    let list: readonly string[] = [];
    list = appendRecentSearch(list, "redbone");
    list = appendRecentSearch(list, "drop dead legs");
    list = appendRecentSearch(list, "Redbone");
    expect(list).toEqual(["Redbone", "drop dead legs"]);

    for (let i = 0; i < MAX_RECENT_SEARCHES + 4; i += 1) {
      list = appendRecentSearch(list, `query-${i}`);
    }
    expect(list).toHaveLength(MAX_RECENT_SEARCHES);
    expect(list[0]).toBe(`query-${MAX_RECENT_SEARCHES + 3}`);
  });

  it("round-trips through Storage and ignores corrupt payloads", () => {
    const storage = createMemoryStorage();
    writeRecentSearches(["redbone", "drop dead legs"], storage);
    expect(readRecentSearches(storage)).toEqual(["redbone", "drop dead legs"]);

    writeRecentSearches([], storage);
    expect(storage.getItem(RECENT_SEARCHES_STORAGE_KEY)).toBeNull();
    expect(readRecentSearches(storage)).toEqual([]);

    storage.setItem(RECENT_SEARCHES_STORAGE_KEY, "{not-valid-json");
    expect(readRecentSearches(storage)).toEqual([]);
  });
});
