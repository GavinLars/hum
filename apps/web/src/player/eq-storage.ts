import {
  BUILT_IN_LISTENING_PROFILES,
  DEFAULT_LISTENING_PROFILE_ID,
  DEFAULT_PROFILE_ID,
  type ListeningProfile,
} from "@hum/domain";
import { z } from "zod";

const FALLBACK_LISTENING_PROFILE_TIMESTAMP = "2026-01-01T00:00:00.000Z";

export function createFallbackListeningProfiles(): readonly ListeningProfile[] {
  return BUILT_IN_LISTENING_PROFILES.map((seed) => ({
    id: seed.id,
    name: seed.name,
    isBuiltIn: true,
    bands: seed.bands,
    preampDb: seed.preampDb,
    createdAt: FALLBACK_LISTENING_PROFILE_TIMESTAMP,
    updatedAt: FALLBACK_LISTENING_PROFILE_TIMESTAMP,
  }));
}

export const DEVICE_EQ_STORAGE_KEY = "hum:eq:device-v1";

export function getDeviceEqStorageKey(profileId: string = DEFAULT_PROFILE_ID): string {
  const normalized = profileId.trim();
  const safeId = normalized.length > 0 ? normalized : DEFAULT_PROFILE_ID;
  return `${DEVICE_EQ_STORAGE_KEY}:${safeId}`;
}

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

export function readDeviceEqPreferences(
  storage?: KeyValueStorageLike | null,
  profileId: string = DEFAULT_PROFILE_ID,
): DeviceEqPreferences {
  const target = resolveStorage(storage);
  if (!target) {
    return DEFAULT_DEVICE_EQ_PREFERENCES;
  }
  try {
    const namespacedKey = getDeviceEqStorageKey(profileId);
    const raw =
      target.getItem(namespacedKey) ??
      (profileId === DEFAULT_PROFILE_ID ? target.getItem(DEVICE_EQ_STORAGE_KEY) : null);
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
  profileId: string = DEFAULT_PROFILE_ID,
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
    target.setItem(getDeviceEqStorageKey(profileId), JSON.stringify(parsed.data));
  } catch {
    // Ignore storage quota / private-browsing errors.
  }
}
