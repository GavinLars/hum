import { DEFAULT_LISTENING_PROFILE_ID } from "@hum/domain";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_DEVICE_EQ_PREFERENCES,
  DEVICE_EQ_STORAGE_KEY,
  type KeyValueStorageLike,
  readDeviceEqPreferences,
  writeDeviceEqPreferences,
} from "./eq-storage.js";

function createMemoryStorage(): KeyValueStorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem(key: string): string | null {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
  };
}

describe("@hum/web device EQ localStorage persistence", () => {
  it("defaults to bypassed Flat profile when storage is empty or invalid", () => {
    const storage = createMemoryStorage();
    expect(readDeviceEqPreferences(storage)).toEqual(DEFAULT_DEVICE_EQ_PREFERENCES);
    expect(readDeviceEqPreferences(storage)).toEqual({
      enabled: false,
      activeProfileId: DEFAULT_LISTENING_PROFILE_ID,
    });

    storage.setItem(DEVICE_EQ_STORAGE_KEY, "{not-valid-json");
    expect(readDeviceEqPreferences(storage)).toEqual(DEFAULT_DEVICE_EQ_PREFERENCES);

    storage.setItem(DEVICE_EQ_STORAGE_KEY, JSON.stringify({ enabled: "yes", activeProfileId: "" }));
    expect(readDeviceEqPreferences(storage)).toEqual(DEFAULT_DEVICE_EQ_PREFERENCES);
  });

  it("round-trips per-device enabled state and active ListeningProfile id", () => {
    const storage = createMemoryStorage();
    writeDeviceEqPreferences({ enabled: true, activeProfileId: "builtin-car" }, storage);
    expect(readDeviceEqPreferences(storage)).toEqual({
      enabled: true,
      activeProfileId: "builtin-car",
    });

    writeDeviceEqPreferences({ enabled: false, activeProfileId: "builtin-desktop" }, storage);
    expect(readDeviceEqPreferences(storage)).toEqual({
      enabled: false,
      activeProfileId: "builtin-desktop",
    });
  });
});
