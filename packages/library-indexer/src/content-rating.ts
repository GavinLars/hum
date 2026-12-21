import { type ContentRating, hasCleanVersionMarker, hasExplicitVersionMarker } from "@hum/domain";
import type { NativeTagEntry } from "./metadata-reader.js";

export interface ContentRatingTagSource {
  readonly title?: string | null | undefined;
  readonly album?: string | null | undefined;
  readonly native?: Readonly<Record<string, readonly NativeTagEntry[] | undefined>> | undefined;
}

/**
 * Known audio container tag IDs storing Parental Advisory / Explicit flags across
 * Vorbis/Opus, MP4/iTunes (`rtng`), ID3v2 (`TXXX:ITUNESADVISORY`, `TXXX:EXPLICIT`),
 * and ASF (`WM/ParentalRating`).
 */
const ADVISORY_TAG_IDS: ReadonlySet<string> = new Set([
  "itunesadvisory",
  "itunes_advisory",
  "rtng",
  "advisory",
  "explicit",
  "explicitness",
  "contentrating",
  "content_rating",
  "parentalrating",
  "wm/parentalrating",
  "rating",
  "txxx:itunesadvisory",
  "txxx:explicit",
  "txxx:advisory",
  "txxx:contentrating",
  "----:com.apple.itunes:itunesadvisory",
]);

function parseNumericAdvisory(num: number): ContentRating {
  // iTunes / MP4 `rtng` & Vorbis `ITUNESADVISORY` standard:
  // 1 or 4 = Explicit, 2 = Clean, 0 = None/Unknown
  if (num === 1 || num === 4) {
    return "explicit";
  }
  if (num === 2) {
    return "clean";
  }
  return "unknown";
}

function parseAdvisoryValue(tagId: string, raw: unknown): ContentRating {
  if (typeof raw === "number" && Number.isInteger(raw)) {
    // Avoid misinterpreting 1-5 star user `rating` tags as iTunes advisory codes.
    if (tagId === "rating") {
      return "unknown";
    }
    return parseNumericAdvisory(raw);
  }

  if (typeof raw === "boolean") {
    if (tagId.includes("explicit")) {
      return raw ? "explicit" : "clean";
    }
    return "unknown";
  }

  if (typeof raw === "object" && raw !== null) {
    if ("text" in raw) {
      return parseAdvisoryValue(tagId, raw.text);
    }
    if ("value" in raw) {
      return parseAdvisoryValue(tagId, raw.value);
    }
    return "unknown";
  }

  if (typeof raw !== "string") {
    return "unknown";
  }

  const normalized = raw.trim().toLowerCase();
  if (normalized.length === 0) {
    return "unknown";
  }

  if (/^\d+$/.test(normalized) && tagId !== "rating") {
    return parseNumericAdvisory(Number.parseInt(normalized, 10));
  }

  if (
    normalized === "explicit" ||
    normalized === "explicit lyrics" ||
    normalized === "explicit content" ||
    normalized === "parental advisory" ||
    normalized === "dirty" ||
    normalized === "e" ||
    normalized === "pa"
  ) {
    return "explicit";
  }

  if (
    normalized === "clean" ||
    normalized === "clean lyrics" ||
    normalized === "clean version" ||
    normalized === "not explicit" ||
    normalized === "notexplicit" ||
    normalized === "edited" ||
    normalized === "censored" ||
    normalized === "radio edit"
  ) {
    return "clean";
  }

  if (tagId.includes("explicit")) {
    if (normalized === "yes" || normalized === "true") {
      return "explicit";
    }
    if (normalized === "no" || normalized === "false") {
      return "clean";
    }
  }

  return "unknown";
}

function extractTxxxDescriptionAndValue(entry: NativeTagEntry): {
  readonly normalizedId: string;
  readonly value: unknown;
} {
  const baseId = entry.id.trim().toLowerCase();
  if (
    baseId === "txxx" &&
    typeof entry.value === "object" &&
    entry.value !== null &&
    "description" in entry.value &&
    typeof entry.value.description === "string"
  ) {
    const desc = entry.value.description.trim().toLowerCase();
    const textVal = "text" in entry.value ? entry.value.text : undefined;
    return {
      normalizedId: `txxx:${desc}`,
      value: textVal,
    };
  }
  return {
    normalizedId: baseId,
    value: entry.value,
  };
}

/**
 * Extracts advisory ContentRating (`'explicit' | 'clean' | 'unknown'`) read-only from
 * container metadata tags (`ITUNESADVISORY`, `rtng`, `EXPLICIT`, `RATING`, etc.),
 * falling back to explicit/clean version markers in the Track title or album.
 */
export function extractContentRatingFromTags(source: ContentRatingTagSource): ContentRating {
  if (source.native) {
    for (const entries of Object.values(source.native)) {
      if (!entries) {
        continue;
      }
      for (const entry of entries) {
        const { normalizedId, value } = extractTxxxDescriptionAndValue(entry);
        if (!ADVISORY_TAG_IDS.has(normalizedId)) {
          continue;
        }
        const parsed = parseAdvisoryValue(normalizedId, value);
        if (parsed !== "unknown") {
          return parsed;
        }
      }
    }
  }

  const title = source.title ?? "";
  const album = source.album ?? null;
  if (hasExplicitVersionMarker(title, album)) {
    return "explicit";
  }
  if (hasCleanVersionMarker(title, album)) {
    return "clean";
  }

  return "unknown";
}
