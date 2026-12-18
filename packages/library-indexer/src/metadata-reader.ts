import path from "node:path";
import type { TrackMetadata } from "@hum/domain";
import { parseFile } from "music-metadata";
import {
  DEFAULT_MAX_ARTWORK_BYTES,
  type ExtractedArtwork,
  validateExtractedArtwork,
} from "./artwork-cache.js";
import { LibraryIndexerError } from "./errors.js";
import type { SupportedAudioExtension } from "./path-safety.js";

export interface AudioFileMetadata {
  readonly codec: string;
  readonly bitrateKbps: number | null;
  readonly durationSeconds: number;
  readonly metadata: TrackMetadata;
  readonly artwork?: ExtractedArtwork | null | undefined;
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

    const rawTrackNo = common.trackNumber;
    const trackNumber =
      typeof rawTrackNo === "number" &&
      Number.isInteger(rawTrackNo) &&
      rawTrackNo >= 1 &&
      rawTrackNo <= 9999
        ? rawTrackNo
        : null;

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

    return {
      codec: normalizeCodec(format.codec, format.container, context.extension),
      bitrateKbps,
      durationSeconds,
      metadata: {
        title,
        artist,
        album,
        albumArtist,
        trackNumber,
        year,
        genres: cleanGenres(common.genres),
      },
      artwork,
    };
  } catch (err) {
    throw new LibraryIndexerError(
      "IO_ERROR",
      `Failed to read audio metadata for "${context.relativePath}": ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
}
