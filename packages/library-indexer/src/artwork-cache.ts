import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { link, mkdir, realpath, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import {
  type Artwork,
  ArtworkHashSchema,
  type ArtworkMimeType,
  ArtworkMimeTypeSchema,
} from "@hum/domain";
import { LibraryIndexerError } from "./errors.js";
import { assertPathContained } from "./path-safety.js";

export const DEFAULT_MAX_ARTWORK_BYTES = 10 * 1024 * 1024; // 10 MiB

const PNG_MAGIC_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

export interface ExtractedArtwork {
  readonly mimeType: ArtworkMimeType;
  readonly data: Uint8Array;
}

export interface StoredArtwork {
  readonly hash: string;
  readonly mimeType: ArtworkMimeType;
  readonly sizeBytes: number;
  readonly deduplicated: boolean;
}

export interface OpenedArtwork {
  readonly hash: string;
  readonly mimeType: ArtworkMimeType;
  readonly sizeBytes: number;
  readonly stream: Readable;
}

export interface ResolvedArtworkFile {
  readonly hash: string;
  readonly mimeType: ArtworkMimeType;
  readonly sizeBytes: number;
  readonly cacheDirRealPath: string;
  readonly fileRealPath: string;
}

export interface ArtworkCacheOptions {
  readonly cacheDir: string;
  readonly maxArtworkBytes?: number | undefined;
}

export interface ArtworkCache {
  readonly cacheDir: string;
  readonly maxArtworkBytes: number;
  store(artwork: ExtractedArtwork): Promise<StoredArtwork | null>;
  open(artwork: Pick<Artwork, "hash" | "mimeType">): Promise<OpenedArtwork | null>;
  resolveFile(artwork: Pick<Artwork, "hash" | "mimeType">): Promise<ResolvedArtworkFile | null>;
}

function isErrnoWithCode(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === code;
}

async function safeUnlink(filePath: string): Promise<void> {
  try {
    await unlink(filePath);
  } catch {
    // Best-effort cleanup of temp cache files.
  }
}

/**
 * Maps a raw embedded picture MIME string to the strict safe allowlist
 * (`image/jpeg`, `image/png`, `image/webp`), accepting common legacy `image/jpg`.
 */
export function normalizeArtworkMimeType(rawMimeType: string | undefined): ArtworkMimeType | null {
  if (rawMimeType === undefined) {
    return null;
  }
  const normalized = rawMimeType.trim().toLowerCase();
  if (normalized === "image/jpg" || normalized === "image/jpeg") {
    return "image/jpeg";
  }
  if (normalized === "image/png") {
    return "image/png";
  }
  if (normalized === "image/webp") {
    return "image/webp";
  }
  return null;
}

/**
 * Verifies actual image file magic bytes so non-image payloads (e.g. HTML/SVG disguised
 * with an `image/jpeg` tag format) are never stored or served.
 */
export function detectArtworkMimeTypeFromBytes(data: Uint8Array): ArtworkMimeType | null {
  if (data.byteLength >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    data.byteLength >= PNG_MAGIC_BYTES.length &&
    PNG_MAGIC_BYTES.every((byte, idx) => data[idx] === byte)
  ) {
    return "image/png";
  }
  if (
    data.byteLength >= 12 &&
    data[0] === 0x52 &&
    data[1] === 0x49 &&
    data[2] === 0x46 &&
    data[3] === 0x46 &&
    data[8] === 0x57 &&
    data[9] === 0x45 &&
    data[10] === 0x42 &&
    data[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

export function validateExtractedArtwork(
  rawMimeType: string | undefined,
  data: Uint8Array,
  maxBytes: number = DEFAULT_MAX_ARTWORK_BYTES,
): ExtractedArtwork | null {
  if (data.byteLength === 0 || data.byteLength > maxBytes) {
    return null;
  }
  if (normalizeArtworkMimeType(rawMimeType) === null) {
    return null;
  }
  const detectedMimeType = detectArtworkMimeTypeFromBytes(data);
  if (detectedMimeType === null) {
    return null;
  }
  return {
    mimeType: detectedMimeType,
    data,
  };
}

function extensionForArtworkMimeType(mimeType: ArtworkMimeType): "jpg" | "png" | "webp" {
  switch (mimeType) {
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
  }
}

function getArtworkFileName(hash: string, mimeType: ArtworkMimeType): string {
  return `${hash}.${extensionForArtworkMimeType(mimeType)}`;
}

export function createArtworkCache(options: ArtworkCacheOptions): ArtworkCache {
  if (options.cacheDir.trim().length === 0 || options.cacheDir.includes("\0")) {
    throw new LibraryIndexerError(
      "VALIDATION_ERROR",
      "artworkCacheDir must be a non-empty valid path",
    );
  }
  const maxArtworkBytes = options.maxArtworkBytes ?? DEFAULT_MAX_ARTWORK_BYTES;
  if (!Number.isSafeInteger(maxArtworkBytes) || maxArtworkBytes <= 0) {
    throw new LibraryIndexerError(
      "VALIDATION_ERROR",
      "maxArtworkBytes must be a positive safe integer",
    );
  }

  const cacheDir = options.cacheDir;

  async function ensureCacheRoot(): Promise<string> {
    try {
      await mkdir(cacheDir, { recursive: true });
      const rootRealPath = await realpath(cacheDir);
      const rootStats = await stat(rootRealPath);
      if (!rootStats.isDirectory()) {
        throw new LibraryIndexerError(
          "VALIDATION_ERROR",
          `artworkCacheDir is not a directory: "${rootRealPath}"`,
        );
      }
      return rootRealPath;
    } catch (err) {
      if (err instanceof LibraryIndexerError) {
        throw err;
      }
      throw new LibraryIndexerError(
        "IO_ERROR",
        `Failed to prepare artworkCacheDir "${cacheDir}": ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
  }

  async function resolveExistingCacheRoot(): Promise<string | null> {
    try {
      const rootRealPath = await realpath(cacheDir);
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
        `Failed to access artworkCacheDir "${cacheDir}": ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
  }

  async function verifyContainedExistingFile(
    cacheRootRealPath: string,
    candidatePath: string,
    expectedSizeBytes?: number,
  ): Promise<{ readonly realPath: string; readonly sizeBytes: number } | null> {
    let resolvedRealPath: string;
    try {
      resolvedRealPath = await realpath(candidatePath);
    } catch (err) {
      if (isErrnoWithCode(err, "ENOENT")) {
        return null;
      }
      throw new LibraryIndexerError(
        "IO_ERROR",
        `Failed to resolve cached artwork path: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }

    assertPathContained(cacheRootRealPath, resolvedRealPath, false);

    let fileStats: Awaited<ReturnType<typeof stat>>;
    try {
      fileStats = await stat(resolvedRealPath);
    } catch (err) {
      if (isErrnoWithCode(err, "ENOENT")) {
        return null;
      }
      throw new LibraryIndexerError(
        "IO_ERROR",
        `Failed to stat cached artwork file: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }

    if (!fileStats.isFile()) {
      return null;
    }
    if (expectedSizeBytes !== undefined && fileStats.size !== expectedSizeBytes) {
      return null;
    }
    return { realPath: resolvedRealPath, sizeBytes: fileStats.size };
  }

  async function resolveContainedArtworkFile(
    artwork: Pick<Artwork, "hash" | "mimeType">,
  ): Promise<ResolvedArtworkFile | null> {
    const parsedHash = ArtworkHashSchema.safeParse(artwork.hash);
    if (!parsedHash.success) {
      throw new LibraryIndexerError(
        "VALIDATION_ERROR",
        `Invalid artwork hash: ${parsedHash.error.issues.map((i) => i.message).join("; ")}`,
      );
    }
    const parsedMime = ArtworkMimeTypeSchema.safeParse(artwork.mimeType);
    if (!parsedMime.success) {
      throw new LibraryIndexerError(
        "VALIDATION_ERROR",
        `Invalid artwork MIME type: ${parsedMime.error.issues.map((i) => i.message).join("; ")}`,
      );
    }

    const cacheRootRealPath = await resolveExistingCacheRoot();
    if (cacheRootRealPath === null) {
      return null;
    }

    const fileName = getArtworkFileName(parsedHash.data, parsedMime.data);
    const candidatePath = assertPathContained(
      cacheRootRealPath,
      path.join(cacheRootRealPath, fileName),
      false,
    );

    const verified = await verifyContainedExistingFile(cacheRootRealPath, candidatePath);
    if (verified === null) {
      return null;
    }

    return {
      hash: parsedHash.data,
      mimeType: parsedMime.data,
      sizeBytes: verified.sizeBytes,
      cacheDirRealPath: cacheRootRealPath,
      fileRealPath: verified.realPath,
    };
  }

  return {
    cacheDir,
    maxArtworkBytes,

    async store(artwork: ExtractedArtwork): Promise<StoredArtwork | null> {
      const validated = validateExtractedArtwork(artwork.mimeType, artwork.data, maxArtworkBytes);
      if (validated === null) {
        return null;
      }

      const hash = createHash("sha256").update(validated.data).digest("hex");
      const sizeBytes = validated.data.byteLength;
      const cacheRootRealPath = await ensureCacheRoot();
      const fileName = getArtworkFileName(hash, validated.mimeType);
      const finalPath = assertPathContained(
        cacheRootRealPath,
        path.join(cacheRootRealPath, fileName),
        false,
      );

      // Deduplicate: never overwrite an existing content-addressed artwork file.
      const alreadyCached = await verifyContainedExistingFile(
        cacheRootRealPath,
        finalPath,
        sizeBytes,
      );
      if (alreadyCached !== null) {
        return {
          hash,
          mimeType: validated.mimeType,
          sizeBytes,
          deduplicated: true,
        };
      }

      const tempFileName = `.${hash}.${randomBytes(6).toString("hex")}.tmp`;
      const tempPath = assertPathContained(
        cacheRootRealPath,
        path.join(cacheRootRealPath, tempFileName),
        false,
      );

      let deduplicated = false;
      try {
        await writeFile(tempPath, validated.data, { flag: "wx" });
        try {
          await link(tempPath, finalPath);
        } catch (linkErr) {
          if (isErrnoWithCode(linkErr, "EEXIST")) {
            deduplicated = true;
          } else if (
            isErrnoWithCode(linkErr, "EPERM") ||
            isErrnoWithCode(linkErr, "ENOTSUP") ||
            isErrnoWithCode(linkErr, "EXDEV")
          ) {
            try {
              await writeFile(finalPath, validated.data, { flag: "wx" });
            } catch (writeErr) {
              if (isErrnoWithCode(writeErr, "EEXIST")) {
                deduplicated = true;
              } else {
                throw writeErr;
              }
            }
          } else {
            throw linkErr;
          }
        }
      } catch (err) {
        if (err instanceof LibraryIndexerError) {
          throw err;
        }
        throw new LibraryIndexerError(
          "IO_ERROR",
          `Failed to write cached artwork "${fileName}": ${err instanceof Error ? err.message : String(err)}`,
          { cause: err },
        );
      } finally {
        await safeUnlink(tempPath);
      }

      const verified = await verifyContainedExistingFile(cacheRootRealPath, finalPath);
      if (verified === null) {
        throw new LibraryIndexerError(
          "IO_ERROR",
          `Cached artwork "${fileName}" disappeared after write`,
        );
      }

      return {
        hash,
        mimeType: validated.mimeType,
        sizeBytes,
        deduplicated,
      };
    },

    async open(artwork: Pick<Artwork, "hash" | "mimeType">): Promise<OpenedArtwork | null> {
      const resolved = await resolveContainedArtworkFile(artwork);
      if (resolved === null) {
        return null;
      }

      return {
        hash: resolved.hash,
        mimeType: resolved.mimeType,
        sizeBytes: resolved.sizeBytes,
        stream: createReadStream(resolved.fileRealPath),
      };
    },

    resolveFile(artwork: Pick<Artwork, "hash" | "mimeType">): Promise<ResolvedArtworkFile | null> {
      return resolveContainedArtworkFile(artwork);
    },
  };
}
