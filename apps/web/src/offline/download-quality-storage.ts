import { type OfflineDownloadQuality, OfflineDownloadQualitySchema } from "@hum/domain";

export const OFFLINE_DOWNLOAD_QUALITY_STORAGE_KEY = "hum.offline.default-quality.v1";

export function readDefaultOfflineDownloadQuality(storage?: Storage): OfflineDownloadQuality {
  const target = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
  if (!target) {
    return "mobile-compact";
  }
  try {
    const raw = target.getItem(OFFLINE_DOWNLOAD_QUALITY_STORAGE_KEY);
    if (!raw) {
      return "mobile-compact";
    }
    const parsed = OfflineDownloadQualitySchema.safeParse(raw);
    return parsed.success ? parsed.data : "mobile-compact";
  } catch {
    return "mobile-compact";
  }
}

export function writeDefaultOfflineDownloadQuality(
  quality: OfflineDownloadQuality,
  storage?: Storage,
): void {
  const target = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
  if (!target) {
    return;
  }
  try {
    target.setItem(OFFLINE_DOWNLOAD_QUALITY_STORAGE_KEY, quality);
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}
