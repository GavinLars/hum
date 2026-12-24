import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import {
  type ArtistMediaAssetKind,
  type ArtistMediaVideoMimeType,
  type ArtworkMimeType,
  MAX_ARTIST_HERO_VIDEO_BYTES,
  MAX_ARTIST_IMAGE_BYTES,
  normalizeArtistKey,
  parseSafeRelativePathSegments,
} from "@hum/domain";
import { detectArtworkMimeTypeFromBytes, normalizeArtworkMimeType } from "./artwork-cache.js";
import { LibraryIndexerError } from "./errors.js";
import { assertPathContained } from "./path-safety.js";

export type ArtistMediaFileMimeType = ArtworkMimeType | ArtistMediaVideoMimeType;

const ALLOWED_MP4_MAJOR_BRANDS = new Set([
  "isom",
  "iso2",
  "iso3",
  "iso4",
  "iso5",
  "iso6",
  "mp41",
  "mp42",
  "avc1",
  "M4V ",
  "M4VH",
  "M4VP",
  "hev1",
  "hvc1",
  "dash",
  "msnv",
  "qt  ",
]);

export interface StoredArtistMediaFile {
  readonly relativePath: string;
  readonly mimeType: ArtistMediaFileMimeType;
  readonly sizeBytes: number;
  readonly contentHash: string;
}

export interface ResolvedArtistMediaFile {
  readonly relativePath: string;
  readonly realPath: string;
  readonly mimeType: ArtistMediaFileMimeType;
  readonly sizeBytes: number;
  readonly etag: string;
}

export interface ArtistMediaStoreOptions {
  readonly mediaDir: string;
  readonly maxImageBytes?: number | undefined;
  readonly maxVideoBytes?: number | undefined;
}

export interface ArtistMediaStore {
  readonly mediaDir: string;
  readonly maxImageBytes: number;
  readonly maxVideoBytes: number;
  storeImage(params: {
    readonly artistKey: string;
    readonly kind: Exclude<ArtistMediaAssetKind, "hero_video">;
    readonly rawMimeType?: string | undefined;
    readonly data: Uint8Array;
  }): Promise<StoredArtistMediaFile | null>;
  storeHeroVideo(params: {
    readonly artistKey: string;
    readonly rawMimeType?: string | undefined;
    readonly data: Uint8Array;
  }): Promise<StoredArtistMediaFile | null>;
  resolveFile(relativePath: string): Promise<ResolvedArtistMediaFile | null>;
  openStream(
    resolved: ResolvedArtistMediaFile,
    range?: { readonly start: number; readonly end: number },
  ): Readable;
  deleteFile(relativePath: string): Promise<void>;
}

function isErrnoWithCode(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === code;
}

async function safeUnlink(filePath: string): Promise<void> {
  try {
    await unlink(filePath);
  } catch {
    // Best-effort cleanup of temp/superseded files.
  }
}

function stripMimeParameters(rawMimeType: string | undefined): string | undefined {
  if (rawMimeType === undefined) {
    return undefined;
  }
  const semiIdx = rawMimeType.indexOf(";");
  const base = semiIdx === -1 ? rawMimeType : rawMimeType.slice(0, semiIdx);
  return base.trim().toLowerCase();
}

/**
 * Validates raw image bytes against `maxBytes`, optional declared MIME type, and actual
 * JPEG/PNG/WebP magic bytes so disguised HTML/SVG payloads are always rejected.
 */
export function validateArtistImageBytes(
  rawMimeType: string | undefined,
  data: Uint8Array,
  maxBytes: number = MAX_ARTIST_IMAGE_BYTES,
): { readonly mimeType: ArtworkMimeType; readonly data: Uint8Array } | null {
  if (data.byteLength === 0 || data.byteLength > maxBytes) {
    return null;
  }
  const strippedMime = stripMimeParameters(rawMimeType);
  if (strippedMime !== undefined && strippedMime.length > 0) {
    if (normalizeArtworkMimeType(strippedMime) === null) {
      return null;
    }
  }
  const detectedMime = detectArtworkMimeTypeFromBytes(data);
  if (detectedMime === null) {
    return null;
  }
  return {
    mimeType: detectedMime,
    data,
  };
}

/**
 * Verifies ISO BMFF `ftyp` header magic bytes for MP4 hero video loops so non-MP4
 * uploads are never stored or served.
 */
export function detectMp4VideoMagicBytes(data: Uint8Array): boolean {
  if (data.byteLength < 12) {
    return false;
  }
  // Box type at bytes 4..7 must be ASCII "ftyp".
  if (data[4] !== 0x66 || data[5] !== 0x74 || data[6] !== 0x79 || data[7] !== 0x70) {
    return false;
  }
  const b0 = data[0] ?? 0;
  const b1 = data[1] ?? 0;
  const b2 = data[2] ?? 0;
  const b3 = data[3] ?? 0;
  const boxSize = ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
  if (boxSize < 12 || boxSize > Math.min(data.byteLength, 4096)) {
    return false;
  }
  const majorBrand = String.fromCharCode(data[8] ?? 0, data[9] ?? 0, data[10] ?? 0, data[11] ?? 0);
  return ALLOWED_MP4_MAJOR_BRANDS.has(majorBrand);
}

export function validateArtistHeroVideoBytes(
  rawMimeType: string | undefined,
  data: Uint8Array,
  maxBytes: number = MAX_ARTIST_HERO_VIDEO_BYTES,
): { readonly mimeType: ArtistMediaVideoMimeType; readonly data: Uint8Array } | null {
  if (data.byteLength < 12 || data.byteLength > maxBytes) {
    return null;
  }
  const strippedMime = stripMimeParameters(rawMimeType);
  if (strippedMime !== undefined && strippedMime.length > 0 && strippedMime !== "video/mp4") {
    return null;
  }
  if (!detectMp4VideoMagicBytes(data)) {
    return null;
  }
  return {
    mimeType: "video/mp4",
    data,
  };
}

function extensionForMimeType(mimeType: ArtistMediaFileMimeType): "jpg" | "png" | "webp" | "mp4" {
  switch (mimeType) {
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    case "video/mp4":
      return "mp4";
  }
}

function mimeTypeForExtension(filePath: string): ArtistMediaFileMimeType | null {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".png":
      return "image/png";
    case ".webp":
      return "image/webp";
    case ".mp4":
      return "video/mp4";
    default:
      return null;
  }
}

export function computeArtistMediaDirSlug(artistKey: string): string {
  const normalized = normalizeArtistKey(artistKey);
  if (normalized.length === 0) {
    throw new LibraryIndexerError("VALIDATION_ERROR", "artistKey must not normalize to empty");
  }
  return createHash("sha256").update(normalized).digest("hex").slice(0, 24);
}

export function extractArtistMediaVersionTag(
  relativePath: string | null | undefined,
): string | null {
  if (!relativePath) {
    return null;
  }
  const match = /-([0-9a-f]{8,64})\.[a-z0-9]+$/i.exec(relativePath.trim());
  return match?.[1] ?? null;
}

export function createArtistMediaStore(options: ArtistMediaStoreOptions): ArtistMediaStore {
  if (options.mediaDir.trim().length === 0 || options.mediaDir.includes("\0")) {
    throw new LibraryIndexerError(
      "VALIDATION_ERROR",
      "artistMediaDir must be a non-empty valid path",
    );
  }
  const maxImageBytes = options.maxImageBytes ?? MAX_ARTIST_IMAGE_BYTES;
  const maxVideoBytes = options.maxVideoBytes ?? MAX_ARTIST_HERO_VIDEO_BYTES;
  if (!Number.isSafeInteger(maxImageBytes) || maxImageBytes <= 0) {
    throw new LibraryIndexerError(
      "VALIDATION_ERROR",
      "maxImageBytes must be a positive safe integer",
    );
  }
  if (!Number.isSafeInteger(maxVideoBytes) || maxVideoBytes <= 0) {
    throw new LibraryIndexerError(
      "VALIDATION_ERROR",
      "maxVideoBytes must be a positive safe integer",
    );
  }

  const mediaDir = options.mediaDir;

  async function ensureMediaRoot(): Promise<string> {
    try {
      await mkdir(mediaDir, { recursive: true });
      const rootRealPath = await realpath(mediaDir);
      const rootStats = await stat(rootRealPath);
      if (!rootStats.isDirectory()) {
        throw new LibraryIndexerError(
          "VALIDATION_ERROR",
          `artistMediaDir is not a directory: "${rootRealPath}"`,
        );
      }
      return rootRealPath;
    } catch (err) {
      if (err instanceof LibraryIndexerError) {
        throw err;
      }
      throw new LibraryIndexerError(
        "IO_ERROR",
        `Failed to prepare artistMediaDir "${mediaDir}": ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
  }

  async function resolveExistingMediaRoot(): Promise<string | null> {
    try {
      const rootRealPath = await realpath(mediaDir);
      const rootStats = await stat(rootRealPath);
      if (!rootStats.isDirectory()) {
        return null;
      }
      return rootRealPath;
    } catch (err) {
      if (isErrnoWithCode(err, "ENOENT")) {
        return null;
      }
      throw new LibraryIndexerError(
        "IO_ERROR",
        `Failed to access artistMediaDir "${mediaDir}": ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
  }

  async function writeAssetAtomically(params: {
    readonly artistKey: string;
    readonly kind: ArtistMediaAssetKind;
    readonly mimeType: ArtistMediaFileMimeType;
    readonly data: Uint8Array;
  }): Promise<StoredArtistMediaFile> {
    const dirSlug = computeArtistMediaDirSlug(params.artistKey);
    const contentHash = createHash("sha256").update(params.data).digest("hex");
    const ext = extensionForMimeType(params.mimeType);
    const fileName = `${params.kind}-${contentHash.slice(0, 16)}.${ext}`;
    const relativePath = `${dirSlug}/${fileName}`;

    const rootRealPath = await ensureMediaRoot();
    const artistSubdir = assertPathContained(rootRealPath, path.join(rootRealPath, dirSlug), false);
    await mkdir(artistSubdir, { recursive: true });
    const artistSubdirRealPath = await realpath(artistSubdir);
    assertPathContained(rootRealPath, artistSubdirRealPath, false);

    const finalPath = assertPathContained(
      artistSubdirRealPath,
      path.join(artistSubdirRealPath, fileName),
      false,
    );
    const tempFileName = `.${params.kind}.${randomBytes(6).toString("hex")}.tmp`;
    const tempPath = assertPathContained(
      artistSubdirRealPath,
      path.join(artistSubdirRealPath, tempFileName),
      false,
    );

    try {
      await writeFile(tempPath, params.data, { flag: "wx" });
      await rename(tempPath, finalPath);
    } catch (err) {
      await safeUnlink(tempPath);
      if (err instanceof LibraryIndexerError) {
        throw err;
      }
      throw new LibraryIndexerError(
        "IO_ERROR",
        `Failed to store ArtistMedia asset "${relativePath}": ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }

    const finalRealPath = await realpath(finalPath);
    assertPathContained(rootRealPath, finalRealPath, false);

    return {
      relativePath,
      mimeType: params.mimeType,
      sizeBytes: params.data.byteLength,
      contentHash,
    };
  }

  async function resolveContainedFile(
    relativePath: string,
  ): Promise<ResolvedArtistMediaFile | null> {
    const segments = parseSafeRelativePathSegments(relativePath);
    if (segments === null) {
      throw new LibraryIndexerError(
        "PATH_TRAVERSAL",
        `Invalid ArtistMedia relative path: "${relativePath}"`,
      );
    }

    const mimeType = mimeTypeForExtension(segments[segments.length - 1] ?? "");
    if (mimeType === null) {
      throw new LibraryIndexerError(
        "UNSUPPORTED_FORMAT",
        `Unsupported ArtistMedia file extension in "${relativePath}"`,
      );
    }

    const rootRealPath = await resolveExistingMediaRoot();
    if (rootRealPath === null) {
      return null;
    }

    const candidatePath = assertPathContained(
      rootRealPath,
      path.join(rootRealPath, ...segments),
      false,
    );

    let fileRealPath: string;
    try {
      fileRealPath = await realpath(candidatePath);
    } catch (err) {
      if (isErrnoWithCode(err, "ENOENT")) {
        return null;
      }
      throw new LibraryIndexerError(
        "IO_ERROR",
        `Failed to resolve ArtistMedia file: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }

    assertPathContained(rootRealPath, fileRealPath, false);

    let fileStats: Awaited<ReturnType<typeof stat>>;
    try {
      fileStats = await stat(fileRealPath);
    } catch (err) {
      if (isErrnoWithCode(err, "ENOENT")) {
        return null;
      }
      throw new LibraryIndexerError(
        "IO_ERROR",
        `Failed to stat ArtistMedia file: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }

    if (!fileStats.isFile() || fileStats.size <= 0) {
      return null;
    }

    const etagHash = createHash("sha256")
      .update(`${segments.join("/")}:${fileStats.size}:${Math.trunc(fileStats.mtimeMs)}`)
      .digest("hex")
      .slice(0, 24);

    return {
      relativePath: segments.join("/"),
      realPath: fileRealPath,
      mimeType,
      sizeBytes: fileStats.size,
      etag: `"${etagHash}"`,
    };
  }

  return {
    mediaDir,
    maxImageBytes,
    maxVideoBytes,

    async storeImage(params): Promise<StoredArtistMediaFile | null> {
      const validated = validateArtistImageBytes(params.rawMimeType, params.data, maxImageBytes);
      if (validated === null) {
        return null;
      }
      return writeAssetAtomically({
        artistKey: params.artistKey,
        kind: params.kind,
        mimeType: validated.mimeType,
        data: validated.data,
      });
    },

    async storeHeroVideo(params): Promise<StoredArtistMediaFile | null> {
      const validated = validateArtistHeroVideoBytes(
        params.rawMimeType,
        params.data,
        maxVideoBytes,
      );
      if (validated === null) {
        return null;
      }
      return writeAssetAtomically({
        artistKey: params.artistKey,
        kind: "hero_video",
        mimeType: validated.mimeType,
        data: validated.data,
      });
    },

    resolveFile(relativePath: string): Promise<ResolvedArtistMediaFile | null> {
      return resolveContainedFile(relativePath);
    },

    openStream(
      resolved: ResolvedArtistMediaFile,
      range?: { readonly start: number; readonly end: number },
    ): Readable {
      if (range) {
        return createReadStream(resolved.realPath, {
          start: range.start,
          end: range.end,
        });
      }
      return createReadStream(resolved.realPath);
    },

    async deleteFile(relativePath: string): Promise<void> {
      const resolved = await resolveContainedFile(relativePath);
      if (resolved === null) {
        return;
      }
      await safeUnlink(resolved.realPath);
    },
  };
}
