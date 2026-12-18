import { lstat, readlink, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { LibraryRoot } from "@hum/domain";
import { MediaStreamerError } from "./errors.js";

const WINDOWS_RESERVED_BASENAMES = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

export interface ContainedTrackFile {
  readonly rootRealPath: string;
  readonly fileRealPath: string;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
}

function isErrnoWithCode(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === code;
}

function isWindowsReservedSegment(segment: string): boolean {
  const trimmedEnd = segment.replace(/[. ]+$/, "");
  const leading = trimmedEnd.split(".")[0]?.toLowerCase() ?? "";
  return WINDOWS_RESERVED_BASENAMES.has(leading);
}

/**
 * Checks whether `candidatePath` resides strictly inside `rootRealPath` (or equals it when
 * `allowRootItself` is true). Handles POSIX, Windows drive letters, and sibling prefix traps.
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
    throw new MediaStreamerError("PATH_TRAVERSAL", `Path escapes boundary: "${candidatePath}"`);
  }
  return resolved;
}

/**
 * Validates an untrusted relative track path and splits it into safe path segments.
 * Rejects empty paths, null bytes, leading slashes, Windows drive prefixes,
 * traversal segments, control characters, and Windows reserved device names.
 */
export function parseSafeRelativeTrackSegments(relativePath: string): readonly string[] {
  if (
    relativePath.length === 0 ||
    relativePath.includes("\0") ||
    relativePath.startsWith("/") ||
    relativePath.startsWith("\\") ||
    /^[a-zA-Z]:/.test(relativePath)
  ) {
    throw new MediaStreamerError(
      "PATH_TRAVERSAL",
      `Invalid or unsafe Track relativePath: "${relativePath}"`,
    );
  }

  const segments = relativePath.split(/[/\\]/);
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      throw new MediaStreamerError(
        "PATH_TRAVERSAL",
        `Track relativePath contains forbidden segment: "${relativePath}"`,
      );
    }
    for (const ch of segment) {
      const code = ch.charCodeAt(0);
      if (code < 0x20 || code === 0x7f) {
        throw new MediaStreamerError(
          "PATH_TRAVERSAL",
          `Track relativePath contains control characters: "${relativePath}"`,
        );
      }
    }
    if (process.platform === "win32" && segment.includes(":")) {
      throw new MediaStreamerError(
        "PATH_TRAVERSAL",
        `Track relativePath contains forbidden colon in segment: "${relativePath}"`,
      );
    }
    if (isWindowsReservedSegment(segment)) {
      throw new MediaStreamerError(
        "PATH_TRAVERSAL",
        `Track relativePath contains reserved Windows device name: "${segment}"`,
      );
    }
  }

  return segments;
}

async function resolveRootDirectory(root: LibraryRoot): Promise<string> {
  let rootRealPath: string;
  try {
    rootRealPath = await realpath(root.path);
  } catch (err) {
    throw new MediaStreamerError(
      "ROOT_NOT_FOUND",
      `LibraryRoot "${root.id}" path does not exist or is inaccessible: "${root.path}"`,
      { cause: err },
    );
  }

  let rootStat: Awaited<ReturnType<typeof stat>>;
  try {
    rootStat = await stat(rootRealPath);
  } catch (err) {
    throw new MediaStreamerError(
      "IO_ERROR",
      `Failed to stat LibraryRoot "${root.id}" at "${rootRealPath}"`,
      { cause: err },
    );
  }

  if (!rootStat.isDirectory()) {
    throw new MediaStreamerError(
      "VALIDATION_ERROR",
      `LibraryRoot "${root.id}" is not a directory: "${rootRealPath}"`,
    );
  }

  return rootRealPath;
}

/**
 * Verifies that every existing ancestor directory of `lexicalCandidate` up to `rootRealPath`
 * stays strictly within `rootRealPath`. Prevents symlink-escape existence oracles when the
 * target file does not exist.
 */
async function assertAncestorsContained(
  rootRealPath: string,
  segments: readonly string[],
): Promise<void> {
  let currentPath = rootRealPath;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const segment = segments[i];
    if (segment === undefined) {
      continue;
    }
    currentPath = path.join(currentPath, segment);
    try {
      const ancestorRealPath = await realpath(currentPath);
      assertPathContained(rootRealPath, ancestorRealPath, false);
    } catch (err) {
      if (err instanceof MediaStreamerError) {
        throw err;
      }
      if (isErrnoWithCode(err, "ENOENT") || isErrnoWithCode(err, "ENOTDIR")) {
        break;
      }
      throw new MediaStreamerError(
        "IO_ERROR",
        `Failed to resolve ancestor path for "${currentPath}"`,
        { cause: err },
      );
    }
  }
}

/**
 * Canonicalizes and validates that a Track's audio file is a regular file strictly
 * contained within its registered LibraryRoot (blocking traversal and symlink escapes).
 */
export async function resolveContainedTrackFile(
  root: LibraryRoot,
  relativePath: string,
): Promise<ContainedTrackFile> {
  const segments = parseSafeRelativeTrackSegments(relativePath);
  const rootRealPath = await resolveRootDirectory(root);

  const lexicalCandidate = assertPathContained(
    rootRealPath,
    path.resolve(rootRealPath, ...segments),
    false,
  );

  // Verify intermediate directory symlinks/junctions before touching the leaf file.
  await assertAncestorsContained(rootRealPath, segments);

  let fileRealPath: string;
  try {
    fileRealPath = await realpath(lexicalCandidate);
  } catch (err) {
    if (isErrnoWithCode(err, "ENOENT") || isErrnoWithCode(err, "ENOTDIR")) {
      // Check for a dangling symlink at the leaf that points outside the LibraryRoot.
      try {
        const linkInfo = await lstat(lexicalCandidate);
        if (linkInfo.isSymbolicLink()) {
          const linkTarget = await readlink(lexicalCandidate);
          const resolvedTarget = path.resolve(path.dirname(lexicalCandidate), linkTarget);
          assertPathContained(rootRealPath, resolvedTarget, false);
        }
      } catch (linkErr) {
        if (linkErr instanceof MediaStreamerError) {
          throw linkErr;
        }
      }
      throw new MediaStreamerError(
        "TRACK_FILE_NOT_FOUND",
        `Track file does not exist in LibraryRoot "${root.id}": "${relativePath}"`,
        { cause: err },
      );
    }
    throw new MediaStreamerError(
      "IO_ERROR",
      `Failed to canonicalize Track file "${relativePath}" in LibraryRoot "${root.id}"`,
      { cause: err },
    );
  }

  assertPathContained(rootRealPath, fileRealPath, false);

  let fileStat: Awaited<ReturnType<typeof stat>>;
  try {
    fileStat = await stat(fileRealPath);
  } catch (err) {
    if (isErrnoWithCode(err, "ENOENT")) {
      throw new MediaStreamerError(
        "TRACK_FILE_NOT_FOUND",
        `Track file disappeared in LibraryRoot "${root.id}": "${relativePath}"`,
        { cause: err },
      );
    }
    throw new MediaStreamerError(
      "IO_ERROR",
      `Failed to stat Track file "${relativePath}" in LibraryRoot "${root.id}"`,
      { cause: err },
    );
  }

  if (!fileStat.isFile()) {
    throw new MediaStreamerError(
      "VALIDATION_ERROR",
      `Track path is not a regular file: "${relativePath}"`,
    );
  }

  return {
    rootRealPath,
    fileRealPath,
    sizeBytes: fileStat.size,
    mtimeMs: fileStat.mtimeMs,
  };
}
