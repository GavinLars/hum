import { afterEach, describe, expect, it } from "vitest";
import {
  AUTOPLAY_STORAGE_KEY,
  readAutoplayEnabled,
  writeAutoplayEnabled,
} from "./autoplay-storage";

describe("autoplay-storage", () => {
  afterEach(() => {
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(AUTOPLAY_STORAGE_KEY);
    }
  });

  it("defaults to true when storage is absent and persists toggles", () => {
    if (typeof window === "undefined") {
      expect(readAutoplayEnabled()).toBe(true);
      return;
    }
    window.localStorage.removeItem(AUTOPLAY_STORAGE_KEY);
    expect(readAutoplayEnabled()).toBe(true);

    writeAutoplayEnabled(false);
    expect(readAutoplayEnabled()).toBe(false);

    writeAutoplayEnabled(true);
    expect(readAutoplayEnabled()).toBe(true);
  });
});
