import { randomBytes } from "node:crypto";
import { type FSWatcher, watch } from "node:fs";
import { mkdir, realpath, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  ArtworkRepository,
  LibraryRootRepository,
  ScanRunRepository,
  SettingsRepository,
  TrackRepository,
} from "@hum/db";
import type { Artwork, LibraryRoot, ScanRun, Track } from "@hum/domain";
import {
  type ExtractedArtwork,
  type OpenedArtwork,
  type ResolvedArtworkFile,
  createArtworkCache,
} from "./artwork-cache.js";
import { computeContentHash } from "./content-hash.js";
import { LibraryIndexerError } from "./errors.js";
import { type AudioMetadataReader, readAudioMetadata } from "./metadata-reader.js";
import {
  assertPathContained,
  sanitizeUploadFilename,
  toRelativePosixPath,
  validateUploadSubdirectory,
} from "./path-safety.js";
import { loadExistingTracksForRoot, resolveRootDirectory, walkRootAudioFiles } from "./scanner.js";

const DEFAULT_WATCH_DEBOUNCE_MS = 250;
const DEFAULT_MAX_UPLOAD_BYTES = 250 * 1024 * 1024; // 250 MiB
const MAX_COLLISION_ATTEMPTS = 8;
const MAX_ERROR_MESSAGE_LENGTH = 2000;
const ARTWORK_BACKFILL_SETTING_PREFIX = "artwork_backfill_v1:";
const TRACK_DISC_NUMBER_BACKFILL_SETTING_PREFIX = "track_disc_number_backfill_v2:";
const CONTENT_RATING_BACKFILL_SETTING_PREFIX = "content_rating_backfill_v1:";

export interface LibraryIndexerStore {
  readonly tracks: TrackRepository;
  readonly libraryRoots: LibraryRootRepository;
  readonly scanRuns: ScanRunRepository;
  readonly artwork: ArtworkRepository;
  readonly settings: SettingsRepository;
}

export interface LibraryIndexerOptions {
  readonly store: LibraryIndexerStore;
  /** Optional metadata reader override (defaults to `music-metadata` read-only parser). */
  readonly readMetadata?: AudioMetadataReader | undefined;
  /** Default debounce delay in milliseconds for `watchRoot`. Defaults to 250ms. */
  readonly watchDebounceMs?: number | undefined;
  /** Maximum upload file size in bytes. Defaults to 250 MiB. */
  readonly maxUploadBytes?: number | undefined;
  /** Directory where content-addressed deduplicated Artwork files are cached. Defaults to OS temp dir. */
  readonly artworkCacheDir?: string | undefined;
  /** Maximum embedded artwork size in bytes. Defaults to 10 MiB. */
  readonly maxArtworkBytes?: number | undefined;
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
  openArtwork(artwork: Pick<Artwork, "hash" | "mimeType">): Promise<OpenedArtwork | null>;
  resolveArtworkFile(
    artwork: Pick<Artwork, "hash" | "mimeType">,
  ): Promise<ResolvedArtworkFile | null>;
}

function formatErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.slice(0, MAX_ERROR_MESSAGE_LENGTH);
}

function isErrnoWithCode(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === code;
}

export function createLibraryIndexer(options: LibraryIndexerOptions): LibraryIndexer {
  const { store } = options;
  const readMetadata = options.readMetadata ?? readAudioMetadata;
  const defaultWatchDebounceMs = options.watchDebounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS;
  const maxUploadBytes = options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const artworkCache = createArtworkCache({
    cacheDir: options.artworkCacheDir ?? path.join(os.tmpdir(), "hum-artwork-cache"),
    maxArtworkBytes: options.maxArtworkBytes,
  });

  if (!Number.isFinite(defaultWatchDebounceMs) || defaultWatchDebounceMs < 0) {
    throw new LibraryIndexerError(
      "VALIDATION_ERROR",
      "watchDebounceMs must be a non-negative finite number",
    );
  }
  if (!Number.isInteger(maxUploadBytes) || maxUploadBytes <= 0) {
    throw new LibraryIndexerError("VALIDATION_ERROR", "maxUploadBytes must be a positive integer");
  }

  async function persistExtractedArtwork(
    artwork: ExtractedArtwork | null | undefined,
  ): Promise<string | null> {
    if (!artwork) {
      return null;
    }
    const stored = await artworkCache.store(artwork);
    if (stored === null) {
      return null;
    }
    store.artwork.upsert({
      hash: stored.hash,
      mimeType: stored.mimeType,
      sizeBytes: stored.sizeBytes,
    });
    return stored.hash;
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
    let backfillErrorCount = 0;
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
      const backfillKey = `${ARTWORK_BACKFILL_SETTING_PREFIX}${root.id}`;
      const needsArtworkBackfill = store.settings.get(backfillKey) !== "1";
      const trackDiscNumberBackfillKey = `${TRACK_DISC_NUMBER_BACKFILL_SETTING_PREFIX}${root.id}`;
      const needsTrackDiscNumberBackfill = store.settings.get(trackDiscNumberBackfillKey) !== "1";
      const contentRatingBackfillKey = `${CONTENT_RATING_BACKFILL_SETTING_PREFIX}${root.id}`;
      const needsContentRatingBackfill = store.settings.get(contentRatingBackfillKey) !== "1";

      const seenPaths = new Set<string>(discoveredFiles.map((file) => file.relativePath));
      const claimedMovedTrackIds = new Set<string>();

      for (const file of discoveredFiles) {
        const existing = existingByPath.get(file.relativePath);

        // Incremental skip: avoid hashing or reading audio tags when size and mtimeMs match,
        // except during one-time artwork or trackNumber backfill for existing tracks missing them.
        if (
          existing !== undefined &&
          !existing.missing &&
          existing.sizeBytes === file.sizeBytes &&
          existing.mtimeMs === file.mtimeMs
        ) {
          const shouldBackfillArtwork = needsArtworkBackfill && existing.artworkHash === null;
          const shouldBackfillTrackNumber =
            needsTrackDiscNumberBackfill && existing.metadata.trackNumber === null;
          const shouldBackfillDiscNumber =
            needsTrackDiscNumberBackfill && (existing.metadata.discNumber ?? null) === null;
          const shouldBackfillContentRating =
            needsContentRatingBackfill && (existing.contentRatingSource ?? "unknown") === "unknown";
          if (
            shouldBackfillArtwork ||
            shouldBackfillTrackNumber ||
            shouldBackfillDiscNumber ||
            shouldBackfillContentRating
          ) {
            try {
              const audioInfo = await readMetadata(file.absolutePath, {
                relativePath: file.relativePath,
                extension: file.extension,
              });
              let didBackfill = false;
              if (shouldBackfillArtwork) {
                const artworkHash = await persistExtractedArtwork(audioInfo.artwork);
                if (artworkHash !== null) {
                  store.tracks.setArtworkHash(existing.id, artworkHash);
                  didBackfill = true;
                }
              }
              const metadataPatch: {
                trackNumber?: number;
                discNumber?: number;
              } = {};
              if (shouldBackfillTrackNumber && audioInfo.metadata.trackNumber !== null) {
                metadataPatch.trackNumber = audioInfo.metadata.trackNumber;
              }
              if (
                shouldBackfillDiscNumber &&
                audioInfo.metadata.discNumber !== undefined &&
                audioInfo.metadata.discNumber !== null
              ) {
                metadataPatch.discNumber = audioInfo.metadata.discNumber;
              }
              if (
                metadataPatch.trackNumber !== undefined ||
                metadataPatch.discNumber !== undefined
              ) {
                store.tracks.updateMetadata(existing.id, metadataPatch);
                didBackfill = true;
              }
              if (
                shouldBackfillContentRating &&
                audioInfo.contentRating !== undefined &&
                audioInfo.contentRating !== "unknown"
              ) {
                store.tracks.setContentRating(existing.id, audioInfo.contentRating, "tag");
                didBackfill = true;
              }
              if (didBackfill) {
                updatedCount += 1;
              }
            } catch (err) {
              backfillErrorCount += 1;
              recordFileError(file.relativePath, err);
            }
          }
          continue;
        }

        try {
          const contentHash = await computeContentHash(file.absolutePath, file.sizeBytes);
          const audioInfo = await readMetadata(file.absolutePath, {
            relativePath: file.relativePath,
            extension: file.extension,
          });
          const artworkHash = await persistExtractedArtwork(audioInfo.artwork);

          const extractedRating = audioInfo.contentRating;
          const extractedRatingSource =
            extractedRating !== undefined && extractedRating !== "unknown" ? "tag" : undefined;

          if (existing !== undefined) {
            store.tracks.upsertTrack({
              libraryRootId: root.id,
              relativePath: file.relativePath,
              contentHash,
              artworkHash,
              codec: audioInfo.codec,
              bitrateKbps: audioInfo.bitrateKbps,
              durationSeconds: audioInfo.durationSeconds,
              sizeBytes: file.sizeBytes,
              mtimeMs: file.mtimeMs,
              metadata: audioInfo.metadata,
              missing: false,
              contentRating: extractedRating,
              contentRatingSource: extractedRatingSource,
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
              artworkHash: artworkHash ?? movedFrom.artworkHash,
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
              contentRating: movedFrom.contentRating ?? extractedRating,
              contentRatingSource: movedFrom.contentRatingSource ?? extractedRatingSource,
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
              artworkHash,
              codec: audioInfo.codec,
              bitrateKbps: audioInfo.bitrateKbps,
              durationSeconds: audioInfo.durationSeconds,
              sizeBytes: file.sizeBytes,
              mtimeMs: file.mtimeMs,
              metadata: audioInfo.metadata,
              missing: false,
              contentRating: extractedRating,
              contentRatingSource: extractedRatingSource,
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

      if (needsArtworkBackfill && backfillErrorCount === 0) {
        store.settings.set(backfillKey, "1");
      }
      if (needsTrackDiscNumberBackfill && backfillErrorCount === 0) {
        store.settings.set(trackDiscNumberBackfillKey, "1");
      }
      if (needsContentRatingBackfill && backfillErrorCount === 0) {
        store.settings.set(contentRatingBackfillKey, "1");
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
      const artworkHash = await persistExtractedArtwork(audioInfo.artwork);

      const track = store.tracks.upsertTrack({
        libraryRootId: root.id,
        relativePath,
        contentHash,
        artworkHash,
        codec: audioInfo.codec,
        bitrateKbps: audioInfo.bitrateKbps,
        durationSeconds: audioInfo.durationSeconds,
        sizeBytes,
        mtimeMs: fileStats.mtimeMs,
        metadata: audioInfo.metadata,
        missing: false,
        contentRating: audioInfo.contentRating,
        contentRatingSource:
          audioInfo.contentRating !== undefined && audioInfo.contentRating !== "unknown"
            ? "tag"
            : undefined,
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
    openArtwork(artwork: Pick<Artwork, "hash" | "mimeType">): Promise<OpenedArtwork | null> {
      return artworkCache.open(artwork);
    },
    resolveArtworkFile(
      artwork: Pick<Artwork, "hash" | "mimeType">,
    ): Promise<ResolvedArtworkFile | null> {
      return artworkCache.resolveFile(artwork);
    },
  };
}
