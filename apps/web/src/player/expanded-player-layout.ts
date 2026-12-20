import { z } from "zod";
import type { KeyValueStorageLike } from "./eq-storage";

export const EXPANDED_PLAYER_LAYOUT_STORAGE_KEY = "hum:expanded-player-layout:v1";

export interface ExpandedPlayerLayout {
  readonly showLyrics: boolean;
  readonly showQueue: boolean;
}

export const DEFAULT_EXPANDED_PLAYER_LAYOUT: ExpandedPlayerLayout = {
  showLyrics: true,
  showQueue: true,
};

const ExpandedPlayerLayoutSchema: z.ZodType<ExpandedPlayerLayout> = z.strictObject({
  showLyrics: z.boolean(),
  showQueue: z.boolean(),
});

function resolveStorage(explicit?: KeyValueStorageLike | null): KeyValueStorageLike | null {
  if (explicit !== undefined) {
    return explicit;
  }
  if (typeof globalThis.localStorage === "undefined") {
    return null;
  }
  return globalThis.localStorage;
}

export function readExpandedPlayerLayout(
  storage?: KeyValueStorageLike | null,
): ExpandedPlayerLayout {
  const target = resolveStorage(storage);
  if (!target) {
    return DEFAULT_EXPANDED_PLAYER_LAYOUT;
  }
  try {
    const raw = target.getItem(EXPANDED_PLAYER_LAYOUT_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_EXPANDED_PLAYER_LAYOUT;
    }
    const parsedJson: unknown = JSON.parse(raw);
    const parsed = ExpandedPlayerLayoutSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return DEFAULT_EXPANDED_PLAYER_LAYOUT;
    }
    return parsed.data;
  } catch {
    return DEFAULT_EXPANDED_PLAYER_LAYOUT;
  }
}

export function writeExpandedPlayerLayout(
  layout: ExpandedPlayerLayout,
  storage?: KeyValueStorageLike | null,
): void {
  const target = resolveStorage(storage);
  if (!target) {
    return;
  }
  const parsed = ExpandedPlayerLayoutSchema.safeParse(layout);
  if (!parsed.success) {
    return;
  }
  try {
    target.setItem(EXPANDED_PLAYER_LAYOUT_STORAGE_KEY, JSON.stringify(parsed.data));
  } catch {
    // Ignore storage quota / private-browsing errors.
  }
}
