import { randomBytes } from "node:crypto";
import { type Dirent, type FSWatcher, watch } from "node:fs";
import { mkdir, readdir, realpath, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  type LibraryRootRepository,
  MAX_PAGE_SIZE,
  type ScanRunRepository,
  type TrackRepository,
} from "@hum/db";
import type { LibraryRoot, ScanRun, Track } from "@hum/domain";
import { computeContentHash } from "./content-hash.js";
import { LibraryIndexerError } from "./errors.js";
import { type AudioMetadataReader, readAudioMetadata } from "./metadata-reader.js";
import {
  type SupportedAudioExtension,
  assertPathContained,
  getAudioExtension,
  isPathContained,
  sanitizeUploadFilename,
  toRelativePosixPath,
  validateUploadSubdirectory,
} from "./path-safety.js";

const DEFAULT_WATCH_DEBOUNCE_MS = 250;
const DEFAULT_MAX_UPLOAD_BYTES = 250 * 1024 * 1024; // 250 MiB
const MAX_COLLISION_ATTEMPTS = 8;
const MAX_ERROR_MESSAGE_LENGTH = 2000;

export interface LibraryIndexerStore {
  readonly tracks: TrackRepository;
  readonly libraryRoots: LibraryRootRepository;
  readonly scanRuns: ScanRunRepository;
}

export interface LibraryIndexerOptions {
  readonly store: LibraryIndexerStore;
  /** Optional metadata reader override (defaults to `music-metadata` read-only parser). */
  readonly readMetadata?: AudioMetadataReader | undefined;
  /** Default debounce delay in milliseconds for `watchRoot`. Defaults to 250ms. */
  readonly watchDebounceMs?: number | undefined;
  /** Maximum upload file size in bytes. Defaults to 250 MiB. */
  readonly maxUploadBytes?: number | undefined;
}

export interface ScanFileError {
  readonly relativePath: string;
  readonly error: unknown;
}

export interface ScanRootOptions {
  readonly onFileError?: ((error: ScanFileError) => void) | undefined;
}

export interface WatchRootOptions {
  readonly debounceMs?: number | undefined;
  readonly onScanComplete?: ((scanRun: ScanRun) => void) | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
}

export interface WatchHandle {
  readonly libraryRootId: string;
  close(): Promise<void>;
}

export interface IngestUploadInput {
  readonly libraryRootId: string;
  readonly originalFilename: string;
  readonly targetSubdirectory?: string | undefined;
  readonly data: Uint8Array;
}

export interface IngestUploadResult {
  readonly track: Track;
  readonly absolutePath: string;
  readonly relativePath: string;
}

export interface LibraryIndexer {
  scanRoot(libraryRootId: string, options?: ScanRootOptions): Promise<ScanRun>;
  watchRoot(libraryRootId: string, options?: WatchRootOptions): Promise<WatchHandle>;
  ingestUpload(input: IngestUploadInput): Promise<IngestUploadResult>;
}

interface DiscoveredAudioFile {
  readonly absolutePath: string;
  readonly relativePath: string;
  readonly extension: SupportedAudioExtension;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
}

function formatErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.slice(0, MAX_ERROR_MESSAGE_LENGTH);
}

function isErrnoWithCode(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === code;
}

async function resolveRootDirectory(root: LibraryRoot): Promise<string> {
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

function loadExistingTracksForRoot(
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

async function walkRootAudioFiles(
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

export function createLibraryIndexer(options: LibraryIndexerOptions): LibraryIndexer {
  const { store } = options;
  const readMetadata = options.readMetadata ?? readAudioMetadata;
  const defaultWatchDebounceMs = options.watchDebounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS;
  const maxUploadBytes = options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;

  if (!Number.isFinite(defaultWatchDebounceMs) || defaultWatchDebounceMs < 0) {
    throw new LibraryIndexerError(
      "VALIDATION_ERROR",
      "watchDebounceMs must be a non-negative finite number",
    );
  }
  if (!Number.isInteger(maxUploadBytes) || maxUploadBytes <= 0) {
    throw new LibraryIndexerError("VALIDATION_ERROR", "maxUploadBytes must be a positive integer");
  }

  function requireLibraryRoot(libraryRootId: string): LibraryRoot {
    if (libraryRootId.trim().length === 0) {
      throw new LibraryIndexerError("VALIDATION_ERROR", "libraryRootId must not be empty");
    }
    const root = store.libraryRoots.getById(libraryRootId);
    if (!root) {
      throw new LibraryIndexerError("ROOT_NOT_FOUND", `LibraryRoot "${libraryRootId}" not found`);
    }
    return root;
  }

  async function scanRoot(libraryRootId: string, scanOptions?: ScanRootOptions): Promise<ScanRun> {
    const root = requireLibraryRoot(libraryRootId);
    const scanRun = store.scanRuns.create({ libraryRootIds: [root.id] });

    let addedCount = 0;
    let updatedCount = 0;
    let missingCount = 0;
    let errorCount = 0;
    let firstErrorMessage: string | null = null;

    const recordFileError = (relativePath: string, err: unknown): void => {
      errorCount += 1;
      if (firstErrorMessage === null) {
        firstErrorMessage = `${relativePath}: ${formatErrorMessage(err)}`.slice(
          0,
          MAX_ERROR_MESSAGE_LENGTH,
        );
      }
      scanOptions?.onFileError?.({ relativePath, error: err });
    };

    try {
      const rootRealPath = await resolveRootDirectory(root);
      const existingByPath = loadExistingTracksForRoot(store.tracks, root.id);
      const discoveredFiles = await walkRootAudioFiles(rootRealPath, recordFileError);

      const seenPaths = new Set<string>(discoveredFiles.map((file) => file.relativePath));
      const claimedMovedTrackIds = new Set<string>();

      for (const file of discoveredFiles) {
        const existing = existingByPath.get(file.relativePath);

        // Incremental skip: avoid hashing or reading audio tags when size and mtimeMs match.
        if (
          existing !== undefined &&
          !existing.missing &&
          existing.sizeBytes === file.sizeBytes &&
          existing.mtimeMs === file.mtimeMs
        ) {
          continue;
        }

        try {
          const contentHash = await computeContentHash(file.absolutePath, file.sizeBytes);
          const audioInfo = await readMetadata(file.absolutePath, {
            relativePath: file.relativePath,
            extension: file.extension,
          });

          if (existing !== undefined) {
            store.tracks.upsertTrack({
              libraryRootId: root.id,
              relativePath: file.relativePath,
              contentHash,
              codec: audioInfo.codec,
              bitrateKbps: audioInfo.bitrateKbps,
              durationSeconds: audioInfo.durationSeconds,
              sizeBytes: file.sizeBytes,
              mtimeMs: file.mtimeMs,
              metadata: audioInfo.metadata,
              missing: false,
            });
            updatedCount += 1;
            continue;
          }

          // Detect moved/renamed files by contentHash to preserve Preference, Tags, and edited TrackMetadata.
          const hashMatches = store.tracks.findByContentHash(contentHash);
          const movedFrom = hashMatches.find(
            (candidate) =>
              !claimedMovedTrackIds.has(candidate.id) &&
              (candidate.missing ||
                (candidate.libraryRootId === root.id && !seenPaths.has(candidate.relativePath))),
          );

          if (movedFrom !== undefined) {
            claimedMovedTrackIds.add(movedFrom.id);
            store.tracks.upsertTrack({
              libraryRootId: root.id,
              relativePath: file.relativePath,
              contentHash,
              codec: audioInfo.codec,
              bitrateKbps: audioInfo.bitrateKbps,
              durationSeconds: audioInfo.durationSeconds,
              sizeBytes: file.sizeBytes,
              mtimeMs: file.mtimeMs,
              metadata: movedFrom.metadata,
              preference: movedFrom.preference,
              tags: movedFrom.tags,
              playCount: movedFrom.playCount,
              addedAt: movedFrom.addedAt,
              missing: false,
            });
            if (!movedFrom.missing) {
              store.tracks.setMissing(movedFrom.id, true);
            }
            updatedCount += 1;
          } else {
            store.tracks.upsertTrack({
              libraryRootId: root.id,
              relativePath: file.relativePath,
              contentHash,
              codec: audioInfo.codec,
              bitrateKbps: audioInfo.bitrateKbps,
              durationSeconds: audioInfo.durationSeconds,
              sizeBytes: file.sizeBytes,
              mtimeMs: file.mtimeMs,
              metadata: audioInfo.metadata,
              missing: false,
            });
            addedCount += 1;
          }
        } catch (err) {
          recordFileError(file.relativePath, err);
        }
      }

      for (const existingTrack of existingByPath.values()) {
        if (
          !seenPaths.has(existingTrack.relativePath) &&
          !existingTrack.missing &&
          !claimedMovedTrackIds.has(existingTrack.id)
        ) {
          store.tracks.setMissing(existingTrack.id, true);
          missingCount += 1;
        }
      }

      const finished = store.scanRuns.finish(scanRun.id, {
        status: "completed",
        addedCount,
        updatedCount,
        missingCount,
        errorCount,
        errorMessage: firstErrorMessage,
      });

      if (!finished) {
        throw new LibraryIndexerError("IO_ERROR", `ScanRun "${scanRun.id}" could not be finalized`);
      }

      return finished;
    } catch (err) {
      store.scanRuns.finish(scanRun.id, {
        status: "failed",
        addedCount,
        updatedCount,
        missingCount,
        errorCount: errorCount + 1,
        errorMessage: firstErrorMessage ?? formatErrorMessage(err),
      });
      throw err;
    }
  }

  async function watchRoot(
    libraryRootId: string,
    watchOptions?: WatchRootOptions,
  ): Promise<WatchHandle> {
    const root = requireLibraryRoot(libraryRootId);
    const rootRealPath = await resolveRootDirectory(root);
    const debounceMs = watchOptions?.debounceMs ?? defaultWatchDebounceMs;

    if (!Number.isFinite(debounceMs) || debounceMs < 0) {
      throw new LibraryIndexerError(
        "VALIDATION_ERROR",
        "debounceMs must be a non-negative finite number",
      );
    }

    let closed = false;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let activeScan: Promise<void> | null = null;
    let rescanPending = false;

    const triggerScan = (): void => {
      if (closed) {
        return;
      }
      if (activeScan !== null) {
        rescanPending = true;
        return;
      }

      activeScan = (async () => {
        try {
          const run = await scanRoot(root.id);
          if (!closed) {
            watchOptions?.onScanComplete?.(run);
          }
        } catch (err) {
          if (!closed) {
            watchOptions?.onError?.(err);
          }
        } finally {
          activeScan = null;
          if (rescanPending && !closed) {
            rescanPending = false;
            triggerScan();
          }
        }
      })();
    };

    const scheduleScan = (): void => {
      if (closed) {
        return;
      }
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        triggerScan();
      }, debounceMs);
    };

    let watcher: FSWatcher;
    try {
      watcher = watch(rootRealPath, { recursive: true }, () => {
        scheduleScan();
      });
    } catch (err) {
      throw new LibraryIndexerError(
        "IO_ERROR",
        `Failed to watch LibraryRoot "${root.id}" at "${rootRealPath}"`,
        { cause: err },
      );
    }

    watcher.on("error", (err) => {
      if (!closed) {
        watchOptions?.onError?.(err);
      }
    });

    return {
      libraryRootId: root.id,
      async close(): Promise<void> {
        if (closed) {
          return;
        }
        closed = true;
        rescanPending = false;
        if (debounceTimer !== null) {
          clearTimeout(debounceTimer);
          debounceTimer = null;
        }
        watcher.close();
        if (activeScan !== null) {
          await activeScan;
        }
      },
    };
  }

  async function ingestUpload(input: IngestUploadInput): Promise<IngestUploadResult> {
    const root = requireLibraryRoot(input.libraryRootId);
    if (root.kind !== "uploads") {
      throw new LibraryIndexerError(
        "INVALID_ROOT_KIND",
        `Uploads are only allowed into a LibraryRoot with kind "uploads" (got "${root.kind}")`,
      );
    }

    if (input.data.byteLength === 0) {
      throw new LibraryIndexerError("VALIDATION_ERROR", "Uploaded audio payload must not be empty");
    }
    if (input.data.byteLength > maxUploadBytes) {
      throw new LibraryIndexerError(
        "VALIDATION_ERROR",
        `Uploaded file exceeds maximum size of ${maxUploadBytes} bytes`,
      );
    }

    const { sanitizedName, stem, extension } = sanitizeUploadFilename(input.originalFilename);
    const subSegments = validateUploadSubdirectory(input.targetSubdirectory);

    const rootRealPath = await resolveRootDirectory(root);
    let currentDirRealPath = rootRealPath;

    for (const segment of subSegments) {
      const nextDir = assertPathContained(
        rootRealPath,
        path.join(currentDirRealPath, segment),
        false,
      );
      await mkdir(nextDir, { recursive: true });
      currentDirRealPath = await realpath(nextDir);
      assertPathContained(rootRealPath, currentDirRealPath, false);
    }

    const targetDirRealPath = currentDirRealPath;

    let destinationPath: string | null = null;
    for (let attempt = 0; attempt < MAX_COLLISION_ATTEMPTS; attempt += 1) {
      const candidateName =
        attempt === 0 ? sanitizedName : `${stem}-${randomBytes(4).toString("hex")}${extension}`;
      const candidatePath = assertPathContained(
        rootRealPath,
        path.join(targetDirRealPath, candidateName),
        false,
      );

      try {
        await writeFile(candidatePath, input.data, { flag: "wx" });
        destinationPath = candidatePath;
        break;
      } catch (err) {
        if (isErrnoWithCode(err, "EEXIST")) {
          continue;
        }
        throw new LibraryIndexerError(
          "IO_ERROR",
          `Failed to write upload to "${candidateName}": ${formatErrorMessage(err)}`,
          { cause: err },
        );
      }
    }

    if (destinationPath === null) {
      throw new LibraryIndexerError(
        "IO_ERROR",
        `Could not allocate a unique filename for upload "${sanitizedName}"`,
      );
    }

    try {
      const fileStats = await stat(destinationPath);
      const relativePath = toRelativePosixPath(rootRealPath, destinationPath);
      const sizeBytes = Math.trunc(fileStats.size);
      const contentHash = await computeContentHash(destinationPath, sizeBytes);
      const audioInfo = await readMetadata(destinationPath, {
        relativePath,
        extension,
      });

      const track = store.tracks.upsertTrack({
        libraryRootId: root.id,
        relativePath,
        contentHash,
        codec: audioInfo.codec,
        bitrateKbps: audioInfo.bitrateKbps,
        durationSeconds: audioInfo.durationSeconds,
        sizeBytes,
        mtimeMs: fileStats.mtimeMs,
        metadata: audioInfo.metadata,
        missing: false,
      });

      return {
        track,
        absolutePath: destinationPath,
        relativePath,
      };
    } catch (err) {
      await unlink(destinationPath).catch(() => undefined);
      throw err;
    }
  }

  return {
    scanRoot,
    watchRoot,
    ingestUpload,
  };
}
