import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  type ApplyMetadataCleanupInput,
  ApplyMetadataCleanupInputSchema,
  type ApplyMetadataCleanupResult,
  DEFAULT_CLEANUP_HISTORY_LIMIT,
  MAX_CLEANUP_HISTORY_LIMIT,
  type MetadataCleanupBatch,
  type MetadataCleanupEditableField,
  type MetadataCleanupItem,
  type MetadataCleanupPlan,
  type MetadataCleanupTrackDiff,
  type MetadataCleanupTrackInput,
  type MetadataCleanupTrackSnapshot,
  MetadataCleanupTrackSnapshotSchema,
  type UndoMetadataCleanupResult,
  buildCustomArtistMergeDiffs,
  buildMetadataCleanupPlan,
} from "@hum/domain";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";

const RawCleanupTrackRowSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string(),
  artist: z.string().nullable(),
  album: z.string().nullable(),
  album_artist: z.string().nullable(),
  year: z.int().min(1000).max(9999).nullable(),
});

const TRACK_SELECT_COLUMNS = Object.keys(RawCleanupTrackRowSchema.shape).join(", ");

const RawCleanupBatchRowSchema = z.strictObject({
  id: z.string().min(1),
  summary: z.string().min(1),
  before_json: z.string().min(1),
  applied_at: z.string().min(1),
});

const BATCH_SELECT_COLUMNS = Object.keys(RawCleanupBatchRowSchema.shape).join(", ");

const SnapshotArraySchema = z.array(MetadataCleanupTrackSnapshotSchema);

const BatchIdSchema = z.string().trim().min(1, "Batch ID is required").max(200);
const HistoryLimitSchema = z
  .int()
  .min(1)
  .max(MAX_CLEANUP_HISTORY_LIMIT)
  .default(DEFAULT_CLEANUP_HISTORY_LIMIT);

export interface MetadataCleanupRepository {
  getPlan(): MetadataCleanupPlan;
  applyCleanup(input: ApplyMetadataCleanupInput): ApplyMetadataCleanupResult;
  listHistory(limit?: number): readonly MetadataCleanupBatch[];
  undoBatch(batchId: string): UndoMetadataCleanupResult;
}

function loadActiveTracks(client: DatabaseSync): readonly MetadataCleanupTrackInput[] {
  const rows = client
    .prepare(`SELECT ${TRACK_SELECT_COLUMNS} FROM tracks WHERE missing = 0 ORDER BY id ASC`)
    .all();

  return rows.map((row) => {
    const parsed = RawCleanupTrackRowSchema.parse(row);
    return {
      id: parsed.id,
      title: parsed.title,
      artist: parsed.artist,
      album: parsed.album,
      albumArtist: parsed.album_artist,
      year: parsed.year,
    };
  });
}

function parseSnapshotArray(
  beforeJson: string,
  batchId: string,
): readonly MetadataCleanupTrackSnapshot[] {
  let decoded: unknown;
  try {
    decoded = JSON.parse(beforeJson);
  } catch (err) {
    throw new HumDatabaseError(
      "VALIDATION_ERROR",
      `Corrupt cleanup batch snapshot JSON for batch "${batchId}"`,
      { cause: err },
    );
  }
  const parsed = SnapshotArraySchema.safeParse(decoded);
  if (!parsed.success) {
    throw new HumDatabaseError(
      "VALIDATION_ERROR",
      `Invalid cleanup batch snapshot payload for batch "${batchId}"`,
    );
  }
  return parsed.data;
}

function mergeDiffIntoTrackState(
  current: MetadataCleanupTrackSnapshot,
  diff: MetadataCleanupTrackDiff,
): MetadataCleanupTrackSnapshot {
  return {
    trackId: current.trackId,
    title: diff.after.title !== diff.before.title ? diff.after.title : current.title,
    artist: diff.after.artist !== diff.before.artist ? diff.after.artist : current.artist,
    album: diff.after.album !== diff.before.album ? diff.after.album : current.album,
    albumArtist:
      diff.after.albumArtist !== diff.before.albumArtist
        ? diff.after.albumArtist
        : current.albumArtist,
    year: diff.after.year !== diff.before.year ? diff.after.year : current.year,
  };
}

function snapshotsEqual(a: MetadataCleanupTrackSnapshot, b: MetadataCleanupTrackSnapshot): boolean {
  return (
    a.title === b.title &&
    a.artist === b.artist &&
    a.album === b.album &&
    a.albumArtist === b.albumArtist &&
    a.year === b.year
  );
}

function computeChangedFields(
  before: MetadataCleanupTrackSnapshot,
  after: MetadataCleanupTrackSnapshot,
): MetadataCleanupEditableField[] {
  const changed: MetadataCleanupEditableField[] = [];
  if (before.title !== after.title) {
    changed.push("title");
  }
  if (before.artist !== after.artist) {
    changed.push("artist");
  }
  if (before.album !== after.album) {
    changed.push("album");
  }
  if (before.albumArtist !== after.albumArtist) {
    changed.push("albumArtist");
  }
  if (before.year !== after.year) {
    changed.push("year");
  }
  return changed;
}

function buildBatchSummary(
  selectedItems: readonly MetadataCleanupItem[],
  customMerge: ApplyMetadataCleanupInput["customArtistMerge"],
  updatedTrackCount: number,
): string {
  if (selectedItems.length === 0 && customMerge) {
    return `Merged "${customMerge.sourceArtist}" into "${customMerge.targetArtist}" (${updatedTrackCount} ${updatedTrackCount === 1 ? "track" : "tracks"})`;
  }
  if (selectedItems.length === 1 && !customMerge) {
    const onlyItem = selectedItems[0];
    if (onlyItem) {
      return `${onlyItem.summary} (${updatedTrackCount} ${updatedTrackCount === 1 ? "track" : "tracks"})`;
    }
  }
  const parts: string[] = [];
  const aliasCount = selectedItems.filter((item) => item.category === "artist_alias").length;
  const titleCount = selectedItems.filter((item) => item.category === "title_cleanup").length;
  const yearCount = selectedItems.filter((item) => item.category === "year_normalization").length;
  if (aliasCount > 0) {
    parts.push(`${aliasCount} artist ${aliasCount === 1 ? "alias" : "aliases"}`);
  }
  if (customMerge) {
    parts.push(`custom merge "${customMerge.sourceArtist}" → "${customMerge.targetArtist}"`);
  }
  if (titleCount > 0) {
    parts.push(`${titleCount} ${titleCount === 1 ? "title" : "titles"}`);
  }
  if (yearCount > 0) {
    parts.push(`${yearCount} album ${yearCount === 1 ? "year" : "years"}`);
  }
  const detail = parts.length > 0 ? parts.join(", ") : "metadata cleanup";
  return `Cleaned ${detail} (${updatedTrackCount} ${updatedTrackCount === 1 ? "track" : "tracks"})`;
}

export function createMetadataCleanupRepository(client: DatabaseSync): MetadataCleanupRepository {
  const updateTrackStmt = client.prepare(`
    UPDATE tracks
    SET title = ?, artist = ?, album = ?, album_artist = ?, year = ?, updated_at = ?
    WHERE id = ?
  `);

  const insertBatchStmt = client.prepare(`
    INSERT INTO metadata_cleanup_batches (id, summary, before_json, applied_at)
    VALUES (?, ?, ?, ?)
  `);

  const selectHistoryStmt = client.prepare(`
    SELECT ${BATCH_SELECT_COLUMNS}
    FROM metadata_cleanup_batches
    ORDER BY applied_at DESC, rowid DESC
    LIMIT ?
  `);

  const selectBatchByIdStmt = client.prepare(`
    SELECT ${BATCH_SELECT_COLUMNS}
    FROM metadata_cleanup_batches
    WHERE id = ?
  `);

  const deleteBatchByIdStmt = client.prepare(`
    DELETE FROM metadata_cleanup_batches
    WHERE id = ?
  `);

  return {
    getPlan(): MetadataCleanupPlan {
      const tracks = loadActiveTracks(client);
      return buildMetadataCleanupPlan(tracks);
    },

    applyCleanup(input: ApplyMetadataCleanupInput): ApplyMetadataCleanupResult {
      const parsed = ApplyMetadataCleanupInputSchema.safeParse(input);
      if (!parsed.success) {
        throw new HumDatabaseError(
          "VALIDATION_ERROR",
          `Invalid metadata cleanup apply input: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
        );
      }

      const requestedIds = new Set(parsed.data.itemIds ?? []);
      const customMerge = parsed.data.customArtistMerge;

      client.exec("BEGIN IMMEDIATE");
      try {
        const tracks = loadActiveTracks(client);
        const selectedItems: MetadataCleanupItem[] = [];
        const allDiffs: MetadataCleanupTrackDiff[] = [];

        if (requestedIds.size > 0) {
          const plan = buildMetadataCleanupPlan(tracks);
          const allPlanItems = [
            ...plan.artistAliases,
            ...plan.titleCleanup,
            ...plan.yearNormalization,
          ];
          for (const item of allPlanItems) {
            if (requestedIds.has(item.id)) {
              selectedItems.push(item);
              allDiffs.push(...item.changes);
            }
          }
        }

        let appliedCustomMerge = false;
        if (customMerge) {
          const customDiffs = buildCustomArtistMergeDiffs(
            tracks,
            customMerge.sourceArtist,
            customMerge.targetArtist,
          );
          if (customDiffs.length > 0) {
            appliedCustomMerge = true;
            allDiffs.push(...customDiffs);
          }
        }

        const beforeByTrackId = new Map<string, MetadataCleanupTrackSnapshot>();
        const afterByTrackId = new Map<string, MetadataCleanupTrackSnapshot>();

        for (const diff of allDiffs) {
          if (!beforeByTrackId.has(diff.trackId)) {
            beforeByTrackId.set(diff.trackId, diff.before);
            afterByTrackId.set(diff.trackId, diff.before);
          }
          const currentAfter = afterByTrackId.get(diff.trackId);
          if (currentAfter) {
            afterByTrackId.set(diff.trackId, mergeDiffIntoTrackState(currentAfter, diff));
          }
        }

        const beforeSnapshots: MetadataCleanupTrackSnapshot[] = [];
        const changedEntries: {
          readonly trackId: string;
          readonly after: MetadataCleanupTrackSnapshot;
        }[] = [];

        for (const [trackId, before] of beforeByTrackId.entries()) {
          const after = afterByTrackId.get(trackId);
          if (!after || snapshotsEqual(before, after)) {
            continue;
          }
          const changedFields = computeChangedFields(before, after);
          if (changedFields.length === 0) {
            continue;
          }
          beforeSnapshots.push({ ...before, changedFields });
          changedEntries.push({ trackId, after });
        }

        if (changedEntries.length === 0) {
          client.exec("COMMIT");
          return {
            batch: null,
            appliedItemCount: 0,
            updatedTrackCount: 0,
          };
        }

        const now = new Date().toISOString();
        for (const entry of changedEntries) {
          updateTrackStmt.run(
            entry.after.title,
            entry.after.artist,
            entry.after.album,
            entry.after.albumArtist,
            entry.after.year,
            now,
            entry.trackId,
          );
        }

        const batchId = randomUUID();
        const summary = buildBatchSummary(
          selectedItems,
          appliedCustomMerge ? customMerge : undefined,
          changedEntries.length,
        );
        insertBatchStmt.run(batchId, summary, JSON.stringify(beforeSnapshots), now);
        client.exec("COMMIT");

        const batch: MetadataCleanupBatch = {
          id: batchId,
          summary,
          affectedTrackCount: beforeSnapshots.length,
          appliedAt: now,
        };

        return {
          batch,
          appliedItemCount: selectedItems.length + (appliedCustomMerge ? 1 : 0),
          updatedTrackCount: changedEntries.length,
        };
      } catch (err) {
        if (client.isTransaction) {
          client.exec("ROLLBACK");
        }
        throw err;
      }
    },

    listHistory(limit?: number): readonly MetadataCleanupBatch[] {
      const parsedLimit = HistoryLimitSchema.safeParse(limit);
      if (!parsedLimit.success) {
        throw new HumDatabaseError(
          "VALIDATION_ERROR",
          `Invalid cleanup history limit: ${parsedLimit.error.issues.map((i) => i.message).join("; ")}`,
        );
      }

      const rows = selectHistoryStmt.all(parsedLimit.data);
      return rows.map((row) => {
        const parsed = RawCleanupBatchRowSchema.parse(row);
        const snapshots = parseSnapshotArray(parsed.before_json, parsed.id);
        return {
          id: parsed.id,
          summary: parsed.summary,
          affectedTrackCount: snapshots.length,
          appliedAt: parsed.applied_at,
        };
      });
    },

    undoBatch(batchId: string): UndoMetadataCleanupResult {
      const parsedId = BatchIdSchema.safeParse(batchId);
      if (!parsedId.success) {
        throw new HumDatabaseError(
          "VALIDATION_ERROR",
          `Invalid cleanup batch ID: ${parsedId.error.issues.map((i) => i.message).join("; ")}`,
        );
      }

      client.exec("BEGIN IMMEDIATE");
      try {
        const rawRow = selectBatchByIdStmt.get(parsedId.data);
        if (!rawRow) {
          throw new HumDatabaseError(
            "NOT_FOUND",
            `Metadata cleanup batch "${parsedId.data}" was not found`,
          );
        }
        const parsedRow = RawCleanupBatchRowSchema.parse(rawRow);
        const snapshots = parseSnapshotArray(parsedRow.before_json, parsedRow.id);
        const now = new Date().toISOString();

        let restoredTrackCount = 0;
        for (const snapshot of snapshots) {
          const fieldsToRestore = snapshot.changedFields;
          let changesCount: number;
          if (fieldsToRestore && fieldsToRestore.length > 0) {
            const setClauses: string[] = [];
            const params: SQLInputValue[] = [];
            for (const field of fieldsToRestore) {
              switch (field) {
                case "title":
                  setClauses.push("title = ?");
                  params.push(snapshot.title);
                  break;
                case "artist":
                  setClauses.push("artist = ?");
                  params.push(snapshot.artist);
                  break;
                case "album":
                  setClauses.push("album = ?");
                  params.push(snapshot.album);
                  break;
                case "albumArtist":
                  setClauses.push("album_artist = ?");
                  params.push(snapshot.albumArtist);
                  break;
                case "year":
                  setClauses.push("year = ?");
                  params.push(snapshot.year);
                  break;
              }
            }
            setClauses.push("updated_at = ?");
            params.push(now, snapshot.trackId);
            const result = client
              .prepare(`UPDATE tracks SET ${setClauses.join(", ")} WHERE id = ?`)
              .run(...params);
            changesCount = Number(result.changes);
          } else {
            const result = updateTrackStmt.run(
              snapshot.title,
              snapshot.artist,
              snapshot.album,
              snapshot.albumArtist,
              snapshot.year,
              now,
              snapshot.trackId,
            );
            changesCount = Number(result.changes);
          }
          if (changesCount > 0) {
            restoredTrackCount += 1;
          }
        }

        deleteBatchByIdStmt.run(parsedRow.id);
        client.exec("COMMIT");

        return {
          batchId: parsedRow.id,
          restoredTrackCount,
          summary: parsedRow.summary,
        };
      } catch (err) {
        if (client.isTransaction) {
          client.exec("ROLLBACK");
        }
        throw err;
      }
    },
  };
}
