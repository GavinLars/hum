import path from "node:path";
import type { ContentRating, TrackMetadata } from "@hum/domain";
import { parseFile } from "music-metadata";
import {
  DEFAULT_MAX_ARTWORK_BYTES,
  type ExtractedArtwork,
  validateExtractedArtwork,
} from "./artwork-cache.js";
import { extractContentRatingFromTags } from "./content-rating.js";
import { LibraryIndexerError } from "./errors.js";
import type { SupportedAudioExtension } from "./path-safety.js";

export interface AudioFileMetadata {
  readonly codec: string;
  readonly bitrateKbps: number | null;
  readonly durationSeconds: number;
  readonly metadata: TrackMetadata;
  readonly artwork?: ExtractedArtwork | null | undefined;
  readonly contentRating?: ContentRating | undefined;
}

export interface AudioMetadataReadContext {
  readonly relativePath: string;
  readonly extension: SupportedAudioExtension;
}

export type AudioMetadataReader = (
  filePath: string,
  context: AudioMetadataReadContext,
) => Promise<AudioFileMetadata>;

const MAX_TEXT_LENGTH = 500;
const MAX_GENRE_LENGTH = 100;
const MAX_GENRES = 50;
const MIN_TRACK_NUMBER = 1;
const MAX_TRACK_NUMBER = 9999;
const MIN_DISC_NUMBER = 1;
const MAX_DISC_NUMBER = 999;

const TRACK_NUMBER_STRING_PATTERN = /^0*(\d{1,4})(?:\s*(?:\/|of)\s*\d+)?$/i;

const NATIVE_TRACK_NUMBER_TAG_IDS: readonly string[] = [
  "tracknumber",
  "track",
  "trck",
  "trk",
  "trkn",
  "wm/tracknumber",
  "track_number",
  "track number",
  "track:part_number",
];

const NATIVE_DISC_NUMBER_TAG_IDS: readonly string[] = [
  "discnumber",
  "disc",
  "disk",
  "tpos",
  "wm/partofset",
  "disc_number",
  "disc number",
  "part_number",
  "album:part_number",
];

/**
 * Parses a raw track number value from `music-metadata` common or native tags.
 * Supports positive integers, numeric strings (`"3"`, `"03"`), fraction strings
 * (`"3/12"`, `"03/12"`, `"3 of 12"`), and `{ no }` objects.
 */
export function parseTrackNumberValue(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= MIN_TRACK_NUMBER && raw <= MAX_TRACK_NUMBER ? raw : null;
  }

  if (typeof raw === "string") {
    const trimmed = raw.trim();
    const match = TRACK_NUMBER_STRING_PATTERN.exec(trimmed);
    if (!match?.[1]) {
      return null;
    }
    const parsed = Number.parseInt(match[1], 10);
    return Number.isInteger(parsed) && parsed >= MIN_TRACK_NUMBER && parsed <= MAX_TRACK_NUMBER
      ? parsed
      : null;
  }

  if (typeof raw === "object" && raw !== null && "no" in raw) {
    return parseTrackNumberValue(raw.no);
  }

  return null;
}

export function parseDiscNumberValue(raw: unknown): number | null {
  const parsed = parseTrackNumberValue(raw);
  if (parsed === null) {
    return null;
  }
  return parsed >= MIN_DISC_NUMBER && parsed <= MAX_DISC_NUMBER ? parsed : null;
}

export interface NativeTagEntry {
  readonly id: string;
  readonly value: unknown;
}

export interface TrackNumberTagSource {
  readonly common: {
    readonly trackNumber?: unknown;
    readonly track?: unknown;
    readonly discNumber?: unknown;
    readonly disk?: unknown;
  };
  readonly native?: Readonly<Record<string, readonly NativeTagEntry[] | undefined>> | undefined;
}

function flattenNativeEntries(
  native: Readonly<Record<string, readonly NativeTagEntry[] | undefined>> | undefined,
): NativeTagEntry[] {
  if (!native) {
    return [];
  }
  const allEntries: NativeTagEntry[] = [];
  for (const entries of Object.values(native)) {
    if (entries) {
      for (const entry of entries) {
        allEntries.push(entry);
      }
    }
  }
  return allEntries;
}

/**
 * Extracts a positive integer track number from `music-metadata` common fields,
 * falling back to native Vorbis (`TRACKNUMBER`), ID3 (`TRCK`), iTunes (`trkn`),
 * Matroska, and ASF tags when `common.trackNumber` is absent.
 */
export function extractTrackNumberFromTags(source: TrackNumberTagSource): number | null {
  const fromCommon =
    parseTrackNumberValue(source.common.trackNumber) ?? parseTrackNumberValue(source.common.track);
  if (fromCommon !== null) {
    return fromCommon;
  }

  const allEntries = flattenNativeEntries(source.native);
  for (const preferredId of NATIVE_TRACK_NUMBER_TAG_IDS) {
    for (const entry of allEntries) {
      if (entry.id.trim().toLowerCase() === preferredId) {
        const parsed = parseTrackNumberValue(entry.value);
        if (parsed !== null) {
          return parsed;
        }
      }
    }
  }

  return null;
}

/**
 * Extracts a positive integer disc number from `music-metadata` common fields,
 * falling back to native Vorbis (`DISCNUMBER`), ID3 (`TPOS`), iTunes (`disk`),
 * and ASF (`WM/PartOfSet`) tags when `common.disk` is absent.
 */
export function extractDiscNumberFromTags(source: TrackNumberTagSource): number | null {
  const fromCommon =
    parseDiscNumberValue(source.common.discNumber) ?? parseDiscNumberValue(source.common.disk);
  if (fromCommon !== null) {
    return fromCommon;
  }

  const allEntries = flattenNativeEntries(source.native);
  for (const preferredId of NATIVE_DISC_NUMBER_TAG_IDS) {
    for (const entry of allEntries) {
      if (entry.id.trim().toLowerCase() === preferredId) {
        const parsed = parseDiscNumberValue(entry.value);
        if (parsed !== null) {
          return parsed;
        }
      }
    }
  }

  return null;
}

function cleanOptionalText(value: string | undefined, maxLength = MAX_TEXT_LENGTH): string | null {
  if (value === undefined) {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return trimmed.slice(0, maxLength);
}

function cleanGenres(rawGenres: readonly string[] | undefined): readonly string[] {
  if (!rawGenres || rawGenres.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of rawGenres) {
    const trimmed = raw.trim().slice(0, MAX_GENRE_LENGTH);
    if (trimmed.length === 0) {
      continue;
    }
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) {
      continue;
    }
    seen.add(lower);
    result.push(trimmed);
    if (result.length >= MAX_GENRES) {
      break;
    }
  }
  return result;
}

function normalizeCodec(
  rawCodec: string | undefined,
  rawContainer: string | undefined,
  extension: SupportedAudioExtension,
): string {
  const candidate = (rawCodec ?? rawContainer ?? extension.slice(1)).trim();
  if (candidate.length === 0) {
    return extension.slice(1);
  }
  return candidate.slice(0, 50);
}

function fallbackTitleFromPath(relativePath: string): string {
  const base = path.posix.basename(relativePath);
  const ext = path.posix.extname(base);
  const stem = base.slice(0, base.length - ext.length).trim();
  if (stem.length === 0) {
    return "Untitled Track";
  }
  return stem.slice(0, MAX_TEXT_LENGTH);
}

/**
 * Reads audio technical info and descriptive tags using `music-metadata`.
 * Strictly read-only: never modifies the source audio file on disk.
 */
export async function readAudioMetadata(
  filePath: string,
  context: AudioMetadataReadContext,
): Promise<AudioFileMetadata> {
  try {
    const parsed = await parseFile(filePath, {
      duration: true,
      skipCovers: false,
    });

    const { common, format } = parsed;
    const primaryPicture = common.picture?.[0];
    const artwork =
      primaryPicture !== undefined
        ? validateExtractedArtwork(
            primaryPicture.format,
            primaryPicture.data,
            DEFAULT_MAX_ARTWORK_BYTES,
          )
        : null;
    const title = cleanOptionalText(common.title) ?? fallbackTitleFromPath(context.relativePath);
    const artist = cleanOptionalText(common.getArtist());
    const album = cleanOptionalText(common.album);
    const albumArtist = cleanOptionalText(common.albumArtist);

    const trackNumber = extractTrackNumberFromTags({
      common,
      native: parsed.native,
    });
    const discNumber = extractDiscNumberFromTags({
      common,
      native: parsed.native,
    });

    const rawYear = common.year;
    const year =
      typeof rawYear === "number" && Number.isInteger(rawYear) && rawYear >= 1000 && rawYear <= 9999
        ? rawYear
        : null;

    const bitrateKbps =
      typeof format.bitrate === "number" && Number.isFinite(format.bitrate) && format.bitrate >= 0
        ? Math.round(format.bitrate / 1000)
        : null;

    const durationSeconds =
      typeof format.duration === "number" &&
      Number.isFinite(format.duration) &&
      format.duration >= 0
        ? format.duration
        : 0;

    const contentRating = extractContentRatingFromTags({
      title,
      album,
      native: parsed.native,
    });

    return {
      codec: normalizeCodec(format.codec, format.container, context.extension),
      bitrateKbps,
      durationSeconds,
      metadata: {
        title,
        artist,
        album,
        albumArtist,
        discNumber,
        trackNumber,
        year,
        genres: cleanGenres(common.genres),
      },
      artwork,
      contentRating,
    };
  } catch (err) {
    throw new LibraryIndexerError(
      "IO_ERROR",
      `Failed to read audio metadata for "${context.relativePath}": ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
}
