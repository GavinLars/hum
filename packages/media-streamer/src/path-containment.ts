import { lstat, readlink, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { type LibraryRoot, parseSafeRelativePathSegments } from "@hum/domain";
import { MediaStreamerError } from "./errors.js";

export interface ContainedTrackFile {
  readonly rootRealPath: string;
  readonly fileRealPath: string;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
}

function isErrnoWithCode(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === code;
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
  const segments = parseSafeRelativePathSegments(relativePath, {
    rejectColon: process.platform === "win32",
  });
  if (segments === null) {
    throw new MediaStreamerError(
      "PATH_TRAVERSAL",
      `Invalid or unsafe Track relativePath: "${relativePath}"`,
    );
  }
  return segments;
}

async function resolveDirectoryBoundary(dirPath: string, label: string): Promise<string> {
  let rootRealPath: string;
  try {
    rootRealPath = await realpath(dirPath);
  } catch (err) {
    throw new MediaStreamerError(
      "ROOT_NOT_FOUND",
      `${label} path does not exist or is inaccessible: "${dirPath}"`,
      { cause: err },
    );
  }

  let rootStat: Awaited<ReturnType<typeof stat>>;
  try {
    rootStat = await stat(rootRealPath);
  } catch (err) {
    throw new MediaStreamerError("IO_ERROR", `Failed to stat ${label} at "${rootRealPath}"`, {
      cause: err,
    });
  }

  if (!rootStat.isDirectory()) {
    throw new MediaStreamerError(
      "VALIDATION_ERROR",
      `${label} is not a directory: "${rootRealPath}"`,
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

async function resolveContainedFileInBoundary(
  boundaryDirPath: string,
  boundaryLabel: string,
  relativePath: string,
): Promise<ContainedTrackFile> {
  const segments = parseSafeRelativeTrackSegments(relativePath);
  const rootRealPath = await resolveDirectoryBoundary(boundaryDirPath, boundaryLabel);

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
      // Check for a dangling symlink at the leaf that points outside the boundary.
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
        `Audio file does not exist in ${boundaryLabel}: "${relativePath}"`,
        { cause: err },
      );
    }
    throw new MediaStreamerError(
      "IO_ERROR",
      `Failed to canonicalize audio file "${relativePath}" in ${boundaryLabel}`,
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
        `Audio file disappeared in ${boundaryLabel}: "${relativePath}"`,
        { cause: err },
      );
    }
    throw new MediaStreamerError(
      "IO_ERROR",
      `Failed to stat audio file "${relativePath}" in ${boundaryLabel}`,
      { cause: err },
    );
  }

  if (!fileStat.isFile()) {
    throw new MediaStreamerError(
      "VALIDATION_ERROR",
      `Audio path is not a regular file: "${relativePath}"`,
    );
  }

  return {
    rootRealPath,
    fileRealPath,
    sizeBytes: fileStat.size,
    mtimeMs: fileStat.mtimeMs,
  };
}

/**
 * Canonicalizes and validates that a Track's audio file is a regular file strictly
 * contained within its registered LibraryRoot (blocking traversal and symlink escapes).
 */
export async function resolveContainedTrackFile(
  root: LibraryRoot,
  relativePath: string,
): Promise<ContainedTrackFile> {
  return resolveContainedFileInBoundary(root.path, `LibraryRoot "${root.id}"`, relativePath);
}

/**
 * Canonicalizes and validates that a generated CleanVariant audio file is a regular file
 * strictly contained within the app-managed `data/clean-variants/` directory.
 */
export async function resolveContainedCleanVariantFile(
  cleanVariantsDir: string,
  generatedAudioPath: string,
): Promise<ContainedTrackFile> {
  return resolveContainedFileInBoundary(
    cleanVariantsDir,
    "CleanVariants directory",
    generatedAudioPath,
  );
}
