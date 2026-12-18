import type { Dirent } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { MAX_PAGE_SIZE, type TrackRepository } from "@hum/db";
import type { LibraryRoot, Track } from "@hum/domain";
import { LibraryIndexerError } from "./errors.js";
import {
  type SupportedAudioExtension,
  getAudioExtension,
  isPathContained,
  toRelativePosixPath,
} from "./path-safety.js";

export interface DiscoveredAudioFile {
  readonly absolutePath: string;
  readonly relativePath: string;
  readonly extension: SupportedAudioExtension;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
}

export async function resolveRootDirectory(root: LibraryRoot): Promise<string> {
  let rootRealPath: string;
  try {
    rootRealPath = await realpath(root.path);
  } catch (err) {
    throw new LibraryIndexerError(
      "IO_ERROR",
      `LibraryRoot "${root.id}" path does not exist or is inaccessible: "${root.path}"`,
      { cause: err },
    );
  }

  let stats: Awaited<ReturnType<typeof stat>>;
  try {
    stats = await stat(rootRealPath);
  } catch (err) {
    throw new LibraryIndexerError(
      "IO_ERROR",
      `Failed to stat LibraryRoot "${root.id}" at "${rootRealPath}"`,
      { cause: err },
    );
  }

  if (!stats.isDirectory()) {
    throw new LibraryIndexerError(
      "VALIDATION_ERROR",
      `LibraryRoot "${root.id}" path is not a directory: "${rootRealPath}"`,
    );
  }

  return rootRealPath;
}

export function loadExistingTracksForRoot(
  tracksRepo: TrackRepository,
  libraryRootId: string,
): Map<string, Track> {
  const byPath = new Map<string, Track>();
  let cursor: string | undefined;

  for (;;) {
    const page = tracksRepo.list({
      libraryRootId,
      includeMissing: true,
      limit: MAX_PAGE_SIZE,
      ...(cursor !== undefined ? { cursor } : {}),
    });

    for (const track of page.items) {
      byPath.set(track.relativePath, track);
    }

    if (page.nextCursor === null) {
      break;
    }
    cursor = page.nextCursor;
  }

  return byPath;
}

export async function walkRootAudioFiles(
  rootRealPath: string,
  onError: (relativePath: string, err: unknown) => void,
): Promise<readonly DiscoveredAudioFile[]> {
  const discovered: DiscoveredAudioFile[] = [];
  const visitedDirs = new Set<string>([rootRealPath]);

  async function walkDir(currentDir: string): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await readdir(currentDir, { withFileTypes: true, encoding: "utf8" });
    } catch (err) {
      const rel = path.relative(rootRealPath, currentDir).split(path.sep).join("/") || ".";
      onError(rel, err);
      return;
    }

    for (const entry of entries) {
      const entryPath = path.join(currentDir, entry.name);
      const relDisplay = path.relative(rootRealPath, entryPath).split(path.sep).join("/");

      try {
        if (entry.isSymbolicLink()) {
          const targetRealPath = await realpath(entryPath);
          if (!isPathContained(rootRealPath, targetRealPath, false)) {
            // Never follow symlinks that escape the LibraryRoot boundary.
            continue;
          }
          const targetStats = await stat(targetRealPath);
          if (targetStats.isDirectory()) {
            if (!visitedDirs.has(targetRealPath)) {
              visitedDirs.add(targetRealPath);
              await walkDir(entryPath);
            }
          } else if (targetStats.isFile()) {
            const extension = getAudioExtension(entry.name);
            if (extension !== null) {
              discovered.push({
                absolutePath: entryPath,
                relativePath: toRelativePosixPath(rootRealPath, entryPath),
                extension,
                sizeBytes: Math.trunc(targetStats.size),
                mtimeMs: targetStats.mtimeMs,
              });
            }
          }
          continue;
        }

        if (entry.isDirectory()) {
          const dirRealPath = await realpath(entryPath);
          if (isPathContained(rootRealPath, dirRealPath, false) && !visitedDirs.has(dirRealPath)) {
            visitedDirs.add(dirRealPath);
            await walkDir(entryPath);
          }
          continue;
        }

        if (entry.isFile()) {
          const extension = getAudioExtension(entry.name);
          if (extension === null) {
            continue;
          }
          const fileStats = await stat(entryPath);
          discovered.push({
            absolutePath: entryPath,
            relativePath: toRelativePosixPath(rootRealPath, entryPath),
            extension,
            sizeBytes: Math.trunc(fileStats.size),
            mtimeMs: fileStats.mtimeMs,
          });
        }
      } catch (err) {
        onError(relDisplay, err);
      }
    }
  }

  await walkDir(rootRealPath);
  return discovered;
}
