import { DEFAULT_LISTENING_PROFILE_ID } from "@hum/domain";
import { z } from "zod";

export const DEVICE_EQ_STORAGE_KEY = "hum:eq:device-v1";

export interface DeviceEqPreferences {
  readonly enabled: boolean;
  readonly activeProfileId: string;
  readonly autoEqEnabled: boolean;
  readonly loudnessNormalizationEnabled: boolean;
}

const StoredDeviceEqPreferencesSchema = z.strictObject({
  enabled: z.boolean(),
  activeProfileId: z.string().trim().min(1).max(200),
  autoEqEnabled: z.boolean().optional(),
  loudnessNormalizationEnabled: z.boolean().optional(),
});

const DeviceEqPreferencesSchema: z.ZodType<DeviceEqPreferences> = z.strictObject({
  enabled: z.boolean(),
  activeProfileId: z.string().trim().min(1).max(200),
  autoEqEnabled: z.boolean(),
  loudnessNormalizationEnabled: z.boolean(),
});

export const DEFAULT_DEVICE_EQ_PREFERENCES: DeviceEqPreferences = {
  enabled: false,
  activeProfileId: DEFAULT_LISTENING_PROFILE_ID,
  autoEqEnabled: false,
  loudnessNormalizationEnabled: false,
};

export interface KeyValueStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function resolveStorage(explicit?: KeyValueStorageLike | null): KeyValueStorageLike | null {
  if (explicit !== undefined) {
    return explicit;
  }
  if (typeof globalThis.localStorage === "undefined") {
    return null;
  }
  return globalThis.localStorage;
}

export function readDeviceEqPreferences(storage?: KeyValueStorageLike | null): DeviceEqPreferences {
  const target = resolveStorage(storage);
  if (!target) {
    return DEFAULT_DEVICE_EQ_PREFERENCES;
  }
  try {
    const raw = target.getItem(DEVICE_EQ_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_DEVICE_EQ_PREFERENCES;
    }
    const parsedJson: unknown = JSON.parse(raw);
    const parsed = StoredDeviceEqPreferencesSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return DEFAULT_DEVICE_EQ_PREFERENCES;
    }
    return {
      enabled: parsed.data.enabled,
      activeProfileId: parsed.data.activeProfileId,
      autoEqEnabled: parsed.data.autoEqEnabled ?? DEFAULT_DEVICE_EQ_PREFERENCES.autoEqEnabled,
      loudnessNormalizationEnabled:
        parsed.data.loudnessNormalizationEnabled ??
        DEFAULT_DEVICE_EQ_PREFERENCES.loudnessNormalizationEnabled,
    };
  } catch {
    return DEFAULT_DEVICE_EQ_PREFERENCES;
  }
}

export function writeDeviceEqPreferences(
  preferences: DeviceEqPreferences,
  storage?: KeyValueStorageLike | null,
): void {
  const target = resolveStorage(storage);
  if (!target) {
    return;
  }
  const parsed = DeviceEqPreferencesSchema.safeParse(preferences);
  if (!parsed.success) {
    return;
  }
  try {
    target.setItem(DEVICE_EQ_STORAGE_KEY, JSON.stringify(parsed.data));
  } catch {
    // Ignore storage quota / private-browsing errors.
  }
}
