import path from "node:path";
import { hasPathControlCharacters, isWindowsReservedPathSegment } from "@hum/domain";
import { LibraryIndexerError } from "./errors.js";

export const SUPPORTED_AUDIO_EXTENSIONS = [
  ".mp3",
  ".m4a",
  ".flac",
  ".ogg",
  ".wav",
  ".opus",
] as const;

export type SupportedAudioExtension = (typeof SUPPORTED_AUDIO_EXTENSIONS)[number];

const MAX_STEM_LENGTH = 180;

export function getAudioExtension(filePath: string): SupportedAudioExtension | null {
  const ext = path.extname(filePath).toLowerCase();
  for (const supported of SUPPORTED_AUDIO_EXTENSIONS) {
    if (supported === ext) {
      return supported;
    }
  }
  return null;
}

export function isSupportedAudioExtension(filePath: string): boolean {
  return getAudioExtension(filePath) !== null;
}

/**
 * Checks whether `candidatePath` resides strictly inside `rootRealPath` (or equals it when
 * `allowRootItself` is true). Handles POSIX and Windows drive-letter edge cases.
 */
export function isPathContained(
  rootRealPath: string,
  candidatePath: string,
  allowRootItself = false,
): boolean {
  const normalizedRoot = path.resolve(rootRealPath);
  const normalizedCandidate = path.resolve(candidatePath);
  const relative = path.relative(normalizedRoot, normalizedCandidate);

  if (relative === "") {
    return allowRootItself;
  }
  if (path.isAbsolute(relative)) {
    return false;
  }
  const segments = relative.split(/[/\\]/);
  return segments.every((segment) => segment.length > 0 && segment !== ".." && segment !== ".");
}

export function assertPathContained(
  rootRealPath: string,
  candidatePath: string,
  allowRootItself = false,
): string {
  const resolved = path.resolve(candidatePath);
  if (!isPathContained(rootRealPath, resolved, allowRootItself)) {
    throw new LibraryIndexerError(
      "PATH_TRAVERSAL",
      `Path escapes LibraryRoot boundary: "${candidatePath}"`,
    );
  }
  return resolved;
}

/**
 * Converts a contained absolute path to a normalized POSIX-style relative path suitable for SQLite.
 */
export function toRelativePosixPath(rootRealPath: string, filePath: string): string {
  const contained = assertPathContained(rootRealPath, filePath, false);
  const rel = path.relative(path.resolve(rootRealPath), contained);
  return rel.split(path.sep).join("/");
}

/**
 * Validates and sanitizes an untrusted upload filename.
 * Rejects any path traversal attempt (separators, `..`, null bytes, drive prefixes)
 * and any unsupported audio extension.
 */
export function sanitizeUploadFilename(originalFilename: string): {
  readonly sanitizedName: string;
  readonly stem: string;
  readonly extension: SupportedAudioExtension;
} {
  if (originalFilename.length === 0 || originalFilename.trim().length === 0) {
    throw new LibraryIndexerError("VALIDATION_ERROR", "Upload filename must not be empty");
  }

  if (
    originalFilename.includes("\0") ||
    originalFilename.includes("/") ||
    originalFilename.includes("\\") ||
    originalFilename.includes("..") ||
    /^[a-zA-Z]:/.test(originalFilename)
  ) {
    throw new LibraryIndexerError(
      "PATH_TRAVERSAL",
      `Upload filename contains forbidden path characters: "${originalFilename}"`,
    );
  }

  const trimmed = originalFilename.trim();
  if (trimmed === "." || trimmed === "..") {
    throw new LibraryIndexerError(
      "PATH_TRAVERSAL",
      `Upload filename must not be a relative directory segment: "${originalFilename}"`,
    );
  }

  const extension = getAudioExtension(trimmed);
  if (extension === null) {
    throw new LibraryIndexerError(
      "UNSUPPORTED_FORMAT",
      `Unsupported audio file extension in "${originalFilename}". Supported: ${SUPPORTED_AUDIO_EXTENSIONS.join(", ")}`,
    );
  }

  const rawStem = trimmed.slice(0, trimmed.length - extension.length);
  let stem = "";
  for (const ch of rawStem) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) {
      continue;
    }
    if ('<>:"|?*'.includes(ch)) {
      stem += "_";
    } else {
      stem += ch;
    }
  }

  stem = stem
    .replace(/\s+/g, " ")
    .replace(/_+/g, "_")
    .replace(/^[.\s]+|[.\s]+$/g, "");

  if (stem.length === 0) {
    stem = "upload";
  }

  if (isWindowsReservedPathSegment(stem)) {
    stem = `_${stem}`;
  }

  if (stem.length > MAX_STEM_LENGTH) {
    stem = stem.slice(0, MAX_STEM_LENGTH).replace(/[.\s]+$/g, "") || "upload";
  }

  return {
    sanitizedName: `${stem}${extension}`,
    stem,
    extension,
  };
}

/**
 * Validates an optional relative upload subdirectory (e.g. "2026/ambient") against traversal.
 * Returns normalized path segments or an empty array if undefined/blank.
 */
export function validateUploadSubdirectory(subdirectory: string | undefined): readonly string[] {
  if (subdirectory === undefined) {
    return [];
  }
  const trimmed = subdirectory.trim();
  if (trimmed.length === 0) {
    return [];
  }
  if (
    trimmed.includes("\0") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\") ||
    /^[a-zA-Z]:/.test(trimmed)
  ) {
    throw new LibraryIndexerError(
      "PATH_TRAVERSAL",
      `Upload subdirectory must be a safe relative path: "${subdirectory}"`,
    );
  }

  const segments = trimmed.split(/[/\\]/);
  const sanitizedSegments: string[] = [];

  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === ".." || segment.includes("..")) {
      throw new LibraryIndexerError(
        "PATH_TRAVERSAL",
        `Upload subdirectory contains forbidden segment: "${subdirectory}"`,
      );
    }
    if (/[<>:"|?*]/.test(segment)) {
      throw new LibraryIndexerError(
        "VALIDATION_ERROR",
        `Upload subdirectory contains forbidden characters: "${subdirectory}"`,
      );
    }
    if (hasPathControlCharacters(segment)) {
      throw new LibraryIndexerError(
        "VALIDATION_ERROR",
        `Upload subdirectory contains control characters: "${subdirectory}"`,
      );
    }
    if (isWindowsReservedPathSegment(segment)) {
      throw new LibraryIndexerError(
        "VALIDATION_ERROR",
        `Upload subdirectory contains reserved name: "${segment}"`,
      );
    }
    sanitizedSegments.push(segment);
  }

  return sanitizedSegments;
}
