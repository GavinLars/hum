import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  AddPlaylistTracksInputSchema,
  type AddPlaylistTracksResult,
  type ArtworkHash,
  ArtworkHashSchema,
  type CreatePlaylistInput,
  CreatePlaylistInputSchema,
  type PlaylistSummary,
  ReorderPlaylistTracksInputSchema,
  type Track,
  type UpdatePlaylistInput,
  UpdatePlaylistInputSchema,
} from "@hum/domain";
import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import { type HumSchema, playlistTracksTable, playlistsTable } from "../schema.js";
import {
  type PlaylistRow,
  assertTracksExist,
  loadAllPlaylistSummaries,
  loadPlaylistDetailForRow,
  loadPlaylistSummaryForRow,
  loadPlaylistTrackPositions,
  parsePlaylistValue,
} from "./playlist-query-helpers.js";

const NonEmptyStringSchema = z.string().trim().min(1);

export interface PlaylistDetail {
  readonly playlist: PlaylistSummary;
  readonly items: readonly Track[];
}

export interface AddPlaylistTracksOutcome extends AddPlaylistTracksResult {
  readonly playlist: PlaylistSummary;
}

export type RemovePlaylistTrackResult =
  | { readonly status: "playlist_not_found" }
  | { readonly status: "track_not_found" }
  | { readonly status: "removed"; readonly playlist: PlaylistSummary };

export interface PlaylistRepository {
  list(): readonly PlaylistSummary[];
  getById(id: string): PlaylistDetail | null;
  getSummaryById(id: string): PlaylistSummary | null;
  create(input: CreatePlaylistInput): PlaylistSummary;
  update(id: string, patch: UpdatePlaylistInput): PlaylistSummary | null;
  setCoverImageHash(id: string, coverImageHash: ArtworkHash): PlaylistSummary | null;
  delete(id: string): boolean;
  addTracks(playlistId: string, trackIds: readonly string[]): AddPlaylistTracksOutcome | null;
  removeTrack(playlistId: string, trackId: string): RemovePlaylistTrackResult;
  reorderTracks(playlistId: string, orderedTrackIds: readonly string[]): PlaylistDetail | null;
}

export function createPlaylistRepository(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
): PlaylistRepository {
  function withTransaction<T>(fn: () => T): T {
    rawClient.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      rawClient.exec("COMMIT");
      return result;
    } catch (err) {
      if (rawClient.isTransaction) {
        rawClient.exec("ROLLBACK");
      }
      throw err;
    }
  }

  function findPlaylistRow(id: string): PlaylistRow | null {
    return db.select().from(playlistsTable).where(eq(playlistsTable.id, id)).get() ?? null;
  }

  return {
    list(): readonly PlaylistSummary[] {
      const rows = db
        .select()
        .from(playlistsTable)
        .orderBy(desc(playlistsTable.updatedAt), asc(playlistsTable.name), asc(playlistsTable.id))
        .all();
      return loadAllPlaylistSummaries(rawClient, rows);
    },

    getById(id: string): PlaylistDetail | null {
      const validId = parsePlaylistValue(NonEmptyStringSchema, id, "Invalid Playlist id");
      const row = findPlaylistRow(validId);
      return row ? loadPlaylistDetailForRow(db, rawClient, row) : null;
    },

    getSummaryById(id: string): PlaylistSummary | null {
      const validId = parsePlaylistValue(NonEmptyStringSchema, id, "Invalid Playlist id");
      const row = findPlaylistRow(validId);
      return row ? loadPlaylistSummaryForRow(rawClient, row) : null;
    },

    create(input: CreatePlaylistInput): PlaylistSummary {
      const parsed = parsePlaylistValue(CreatePlaylistInputSchema, input, "Invalid Playlist input");
      const nowIso = new Date().toISOString();
      const id = randomUUID();

      // Deduplicate seeded trackIds in first-occurrence order (supports snapshotting PlaybackQueue).
      const uniqueTrackIds: string[] = [];
      const seenTrackIds = new Set<string>();
      for (const trackId of parsed.trackIds ?? []) {
        if (!seenTrackIds.has(trackId)) {
          seenTrackIds.add(trackId);
          uniqueTrackIds.push(trackId);
        }
      }

      return withTransaction(() => {
        assertTracksExist(db, uniqueTrackIds);

        const row: PlaylistRow = {
          id,
          name: parsed.name,
          description: parsed.description ?? "",
          coverStyle: parsed.coverStyle ?? "mosaic",
          coverPreset: parsed.coverPreset ?? null,
          coverImageHash: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        db.insert(playlistsTable).values(row).run();

        if (uniqueTrackIds.length > 0) {
          const insertTrack = rawClient.prepare(
            "INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at) VALUES (?, ?, ?, ?)",
          );
          for (let position = 0; position < uniqueTrackIds.length; position += 1) {
            const trackId = uniqueTrackIds[position];
            if (trackId !== undefined) {
              insertTrack.run(id, trackId, position, nowIso);
            }
          }
        }

        return loadPlaylistSummaryForRow(rawClient, row);
      });
    },

    update(id: string, patch: UpdatePlaylistInput): PlaylistSummary | null {
      const validId = parsePlaylistValue(NonEmptyStringSchema, id, "Invalid Playlist id");
      const parsed = parsePlaylistValue(UpdatePlaylistInputSchema, patch, "Invalid Playlist patch");

      return withTransaction(() => {
        const existing = findPlaylistRow(validId);
        if (!existing) {
          return null;
        }

        const nextName = parsed.name ?? existing.name;
        const nextDescription = parsed.description ?? existing.description;
        const nextCoverStyle = parsed.coverStyle ?? existing.coverStyle;
        const nextCoverPreset =
          parsed.coverPreset !== undefined ? parsed.coverPreset : existing.coverPreset;

        if (nextCoverStyle === "gradient" && nextCoverPreset === null) {
          throw new HumDatabaseError(
            "VALIDATION_ERROR",
            'coverPreset is required when coverStyle is "gradient"',
          );
        }
        if (nextCoverStyle === "custom" && existing.coverImageHash === null) {
          throw new HumDatabaseError(
            "VALIDATION_ERROR",
            'Cannot set coverStyle to "custom" before uploading a cover image',
          );
        }

        const updatedAt = new Date().toISOString();
        db.update(playlistsTable)
          .set({
            name: nextName,
            description: nextDescription,
            coverStyle: nextCoverStyle,
            coverPreset: nextCoverPreset,
            updatedAt,
          })
          .where(eq(playlistsTable.id, validId))
          .run();

        return loadPlaylistSummaryForRow(rawClient, {
          ...existing,
          name: nextName,
          description: nextDescription,
          coverStyle: nextCoverStyle,
          coverPreset: nextCoverPreset,
          updatedAt,
        });
      });
    },

    setCoverImageHash(id: string, coverImageHash: ArtworkHash): PlaylistSummary | null {
      const validId = parsePlaylistValue(NonEmptyStringSchema, id, "Invalid Playlist id");
      const validHash = parsePlaylistValue(
        ArtworkHashSchema,
        coverImageHash,
        "Invalid coverImageHash",
      );

      return withTransaction(() => {
        const existing = findPlaylistRow(validId);
        if (!existing) {
          return null;
        }

        const updatedAt = new Date().toISOString();
        db.update(playlistsTable)
          .set({
            coverStyle: "custom",
            coverImageHash: validHash,
            updatedAt,
          })
          .where(eq(playlistsTable.id, validId))
          .run();

        return loadPlaylistSummaryForRow(rawClient, {
          ...existing,
          coverStyle: "custom",
          coverImageHash: validHash,
          updatedAt,
        });
      });
    },

    delete(id: string): boolean {
      const validId = parsePlaylistValue(NonEmptyStringSchema, id, "Invalid Playlist id");
      const res = db.delete(playlistsTable).where(eq(playlistsTable.id, validId)).run();
      return res.changes > 0;
    },

    addTracks(playlistId: string, trackIds: readonly string[]): AddPlaylistTracksOutcome | null {
      const validPlaylistId = parsePlaylistValue(
        NonEmptyStringSchema,
        playlistId,
        "Invalid Playlist id",
      );
      const parsed = parsePlaylistValue(
        AddPlaylistTracksInputSchema,
        { trackIds },
        "Invalid AddPlaylistTracks input",
      );

      return withTransaction(() => {
        const existingPlaylist = findPlaylistRow(validPlaylistId);
        if (!existingPlaylist) {
          return null;
        }

        assertTracksExist(db, Array.from(new Set(parsed.trackIds)));

        const existingTrackRows = loadPlaylistTrackPositions(rawClient, validPlaylistId);
        const existingTrackIds = new Set<string>();
        let maxPosition = -1;
        for (const row of existingTrackRows) {
          existingTrackIds.add(row.track_id);
          if (row.position > maxPosition) {
            maxPosition = row.position;
          }
        }

        const nowIso = new Date().toISOString();
        const insertStmt = rawClient.prepare(
          "INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at) VALUES (?, ?, ?, ?)",
        );

        let addedCount = 0;
        const skippedDuplicateIds: string[] = [];
        const skippedSet = new Set<string>();

        for (const trackId of parsed.trackIds) {
          if (existingTrackIds.has(trackId)) {
            if (!skippedSet.has(trackId)) {
              skippedSet.add(trackId);
              skippedDuplicateIds.push(trackId);
            }
            continue;
          }
          maxPosition += 1;
          insertStmt.run(validPlaylistId, trackId, maxPosition, nowIso);
          existingTrackIds.add(trackId);
          addedCount += 1;
        }

        let updatedPlaylist = existingPlaylist;
        if (addedCount > 0) {
          db.update(playlistsTable)
            .set({ updatedAt: nowIso })
            .where(eq(playlistsTable.id, validPlaylistId))
            .run();
          updatedPlaylist = { ...existingPlaylist, updatedAt: nowIso };
        }

        return {
          addedCount,
          skippedDuplicateIds,
          playlist: loadPlaylistSummaryForRow(rawClient, updatedPlaylist),
        };
      });
    },

    removeTrack(playlistId: string, trackId: string): RemovePlaylistTrackResult {
      const validPlaylistId = parsePlaylistValue(
        NonEmptyStringSchema,
        playlistId,
        "Invalid Playlist id",
      );
      const validTrackId = parsePlaylistValue(NonEmptyStringSchema, trackId, "Invalid Track id");

      return withTransaction(() => {
        const existingPlaylist = findPlaylistRow(validPlaylistId);
        if (!existingPlaylist) {
          return { status: "playlist_not_found" };
        }

        const delRes = db
          .delete(playlistTracksTable)
          .where(
            and(
              eq(playlistTracksTable.playlistId, validPlaylistId),
              eq(playlistTracksTable.trackId, validTrackId),
            ),
          )
          .run();

        if (delRes.changes === 0) {
          return { status: "track_not_found" };
        }

        // Compact remaining integer positions to 0..n-1 cleanly.
        const remainingRows = loadPlaylistTrackPositions(rawClient, validPlaylistId);
        const updatePositionStmt = rawClient.prepare(
          "UPDATE playlist_tracks SET position = ? WHERE playlist_id = ? AND track_id = ?",
        );
        for (let index = 0; index < remainingRows.length; index += 1) {
          const row = remainingRows[index];
          if (row !== undefined && row.position !== index) {
            updatePositionStmt.run(index, validPlaylistId, row.track_id);
          }
        }

        const updatedAt = new Date().toISOString();
        db.update(playlistsTable)
          .set({ updatedAt })
          .where(eq(playlistsTable.id, validPlaylistId))
          .run();

        return {
          status: "removed",
          playlist: loadPlaylistSummaryForRow(rawClient, { ...existingPlaylist, updatedAt }),
        };
      });
    },

    reorderTracks(playlistId: string, orderedTrackIds: readonly string[]): PlaylistDetail | null {
      const validPlaylistId = parsePlaylistValue(
        NonEmptyStringSchema,
        playlistId,
        "Invalid Playlist id",
      );
      const parsed = parsePlaylistValue(
        ReorderPlaylistTracksInputSchema,
        { trackIds: orderedTrackIds },
        "Invalid ReorderPlaylistTracks input",
      );

      return withTransaction(() => {
        const existingPlaylist = findPlaylistRow(validPlaylistId);
        if (!existingPlaylist) {
          return null;
        }

        const currentRows = loadPlaylistTrackPositions(rawClient, validPlaylistId);
        const currentIdSet = new Set(currentRows.map((r) => r.track_id));
        if (
          parsed.trackIds.length !== currentIdSet.size ||
          parsed.trackIds.some((trackId) => !currentIdSet.has(trackId))
        ) {
          throw new HumDatabaseError(
            "VALIDATION_ERROR",
            "trackIds must be an exact permutation of the Tracks currently in the Playlist",
          );
        }

        const updatePositionStmt = rawClient.prepare(
          "UPDATE playlist_tracks SET position = ? WHERE playlist_id = ? AND track_id = ?",
        );
        for (let index = 0; index < parsed.trackIds.length; index += 1) {
          const trackId = parsed.trackIds[index];
          if (trackId !== undefined) {
            updatePositionStmt.run(index, validPlaylistId, trackId);
          }
        }

        const updatedAt = new Date().toISOString();
        db.update(playlistsTable)
          .set({ updatedAt })
          .where(eq(playlistsTable.id, validPlaylistId))
          .run();

        return loadPlaylistDetailForRow(db, rawClient, { ...existingPlaylist, updatedAt });
      });
    },
  };
}
