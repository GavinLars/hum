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
  it("defaults to bypassed Flat profile with Auto-EQ and Loudness Normalization off when storage is empty or invalid", () => {
    const storage = createMemoryStorage();
    expect(readDeviceEqPreferences(storage)).toEqual(DEFAULT_DEVICE_EQ_PREFERENCES);
    expect(readDeviceEqPreferences(storage)).toEqual({
      enabled: false,
      activeProfileId: DEFAULT_LISTENING_PROFILE_ID,
      autoEqEnabled: false,
      loudnessNormalizationEnabled: false,
    });

    storage.setItem(DEVICE_EQ_STORAGE_KEY, "{not-valid-json");
    expect(readDeviceEqPreferences(storage)).toEqual(DEFAULT_DEVICE_EQ_PREFERENCES);

    storage.setItem(DEVICE_EQ_STORAGE_KEY, JSON.stringify({ enabled: "yes", activeProfileId: "" }));
    expect(readDeviceEqPreferences(storage)).toEqual(DEFAULT_DEVICE_EQ_PREFERENCES);
  });

  it("upgrades legacy v1 localStorage preferences cleanly with Auto-EQ and Loudness Normalization defaulting to false", () => {
    const storage = createMemoryStorage();
    storage.setItem(
      DEVICE_EQ_STORAGE_KEY,
      JSON.stringify({ enabled: true, activeProfileId: "builtin-car" }),
    );
    expect(readDeviceEqPreferences(storage)).toEqual({
      enabled: true,
      activeProfileId: "builtin-car",
      autoEqEnabled: false,
      loudnessNormalizationEnabled: false,
    });
  });

  it("round-trips per-device enabled state, active ListeningProfile id, Auto-EQ, and Loudness Normalization toggles", () => {
    const storage = createMemoryStorage();
    writeDeviceEqPreferences(
      {
        enabled: true,
        activeProfileId: "builtin-car",
        autoEqEnabled: true,
        loudnessNormalizationEnabled: false,
      },
      storage,
    );
    expect(readDeviceEqPreferences(storage)).toEqual({
      enabled: true,
      activeProfileId: "builtin-car",
      autoEqEnabled: true,
      loudnessNormalizationEnabled: false,
    });

    writeDeviceEqPreferences(
      {
        enabled: false,
        activeProfileId: "builtin-desktop",
        autoEqEnabled: false,
        loudnessNormalizationEnabled: true,
      },
      storage,
    );
    expect(readDeviceEqPreferences(storage)).toEqual({
      enabled: false,
      activeProfileId: "builtin-desktop",
      autoEqEnabled: false,
      loudnessNormalizationEnabled: true,
    });
  });

  it("namespaces device EQ preferences per Profile without cross-profile bleed", () => {
    const storage = createMemoryStorage();
    writeDeviceEqPreferences(
      {
        enabled: true,
        activeProfileId: "builtin-car",
        autoEqEnabled: true,
        loudnessNormalizationEnabled: true,
      },
      storage,
      "default",
    );
    writeDeviceEqPreferences(
      {
        enabled: false,
        activeProfileId: "brother:builtin-flat",
        autoEqEnabled: false,
        loudnessNormalizationEnabled: false,
      },
      storage,
      "brother-1",
    );

    expect(readDeviceEqPreferences(storage, "default").activeProfileId).toBe("builtin-car");
    expect(readDeviceEqPreferences(storage, "brother-1").activeProfileId).toBe(
      "brother:builtin-flat",
    );
    expect(readDeviceEqPreferences(storage, "other-profile")).toEqual(
      DEFAULT_DEVICE_EQ_PREFERENCES,
    );
  });
});
