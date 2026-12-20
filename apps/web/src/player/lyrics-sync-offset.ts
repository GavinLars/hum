import { z } from "zod";
import type { KeyValueStorageLike } from "./eq-storage";

export const LYRICS_SYNC_OFFSET_STORAGE_KEY = "hum:lyrics-sync-offset:v1";
export const LYRICS_SYNC_OFFSET_STEP_MS = 250;
export const MIN_LYRICS_SYNC_OFFSET_MS = -5000;
export const MAX_LYRICS_SYNC_OFFSET_MS = 5000;
const MAX_STORED_TRACK_OFFSETS = 500;

const StoredTrackOffsetsSchema = z.record(
  z.string().min(1).max(200),
  z.number().int().min(MIN_LYRICS_SYNC_OFFSET_MS).max(MAX_LYRICS_SYNC_OFFSET_MS),
);

function resolveStorage(explicit?: KeyValueStorageLike | null): KeyValueStorageLike | null {
  if (explicit !== undefined) {
    return explicit;
  }
  if (typeof globalThis.localStorage === "undefined") {
    return null;
  }
  return globalThis.localStorage;
}

export function clampLyricsSyncOffsetMs(offsetMs: number): number {
  if (!Number.isFinite(offsetMs)) {
    return 0;
  }
  const rounded = Math.round(offsetMs);
  return Math.max(MIN_LYRICS_SYNC_OFFSET_MS, Math.min(MAX_LYRICS_SYNC_OFFSET_MS, rounded));
}

export function formatLyricsSyncOffset(offsetMs: number): string {
  const clamped = clampLyricsSyncOffsetMs(offsetMs);
  if (clamped === 0) {
    return "0.0s";
  }
  const sign = clamped > 0 ? "+" : "-";
  const absMs = Math.abs(clamped);
  const seconds = absMs / 1000;
  const formatted = absMs % 500 === 0 ? seconds.toFixed(1) : seconds.toFixed(2);
  return `${sign}${formatted}s`;
}

function readAllOffsets(target: KeyValueStorageLike): Record<string, number> {
  try {
    const raw = target.getItem(LYRICS_SYNC_OFFSET_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsedJson: unknown = JSON.parse(raw);
    const parsed = StoredTrackOffsetsSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return {};
    }
    return { ...parsed.data };
  } catch {
    return {};
  }
}

export function readTrackLyricsSyncOffsetMs(
  trackId: string,
  storage?: KeyValueStorageLike | null,
): number {
  if (trackId.trim().length === 0) {
    return 0;
  }
  const target = resolveStorage(storage);
  if (!target) {
    return 0;
  }
  const offsets = readAllOffsets(target);
  const value = offsets[trackId];
  return value !== undefined ? clampLyricsSyncOffsetMs(value) : 0;
}

export function writeTrackLyricsSyncOffsetMs(
  trackId: string,
  offsetMs: number,
  storage?: KeyValueStorageLike | null,
): void {
  if (trackId.trim().length === 0) {
    return;
  }
  const target = resolveStorage(storage);
  if (!target) {
    return;
  }
  const clamped = clampLyricsSyncOffsetMs(offsetMs);
  const offsets = readAllOffsets(target);
  if (clamped === 0) {
    delete offsets[trackId];
  } else {
    // Re-insert so the most recently adjusted track stays at the tail for bounded eviction.
    delete offsets[trackId];
    offsets[trackId] = clamped;
    const keys = Object.keys(offsets);
    if (keys.length > MAX_STORED_TRACK_OFFSETS) {
      const overflow = keys.length - MAX_STORED_TRACK_OFFSETS;
      for (let i = 0; i < overflow; i += 1) {
        const oldest = keys[i];
        if (oldest !== undefined) {
          delete offsets[oldest];
        }
      }
    }
  }
  try {
    target.setItem(LYRICS_SYNC_OFFSET_STORAGE_KEY, JSON.stringify(offsets));
  } catch {
    // Ignore storage quota / private-browsing errors.
  }
}
