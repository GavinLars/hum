import type { DatabaseSync } from "node:sqlite";
import {
  type ArtworkHash,
  ArtworkHashSchema,
  MAX_PLAYLIST_MOSAIC_ARTWORK_HASHES,
  type PlaylistSummary,
  type Track,
} from "@hum/domain";
import { inArray } from "drizzle-orm";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import { type HumSchema, type playlistsTable, tracksTable } from "../schema.js";
import {
  RawTrackRowSchema,
  buildProfileTrackQueryParts,
  hydrateTrackRows,
  rawRowToTrackRow,
} from "./track-query-helpers.js";

const SQLITE_IN_CHUNK_SIZE = 500;

export type PlaylistRow = typeof playlistsTable.$inferSelect;

export interface PlaylistStats {
  readonly trackCount: number;
  readonly totalDurationSeconds: number;
}

export const RawPlaylistAggregateRowSchema = z.strictObject({
  playlist_id: z.string().min(1),
  track_count: z.int().nonnegative(),
  total_duration_seconds: z.number().finite().nonnegative(),
});

const PLAYLIST_AGGREGATE_COLUMNS: Readonly<
  Record<keyof typeof RawPlaylistAggregateRowSchema.shape, string>
> = {
  playlist_id: "pt.playlist_id AS playlist_id",
  track_count: "COUNT(t.id) AS track_count",
  total_duration_seconds: "COALESCE(SUM(t.duration_seconds), 0) AS total_duration_seconds",
};

const PLAYLIST_AGGREGATE_SELECT_SQL = Object.values(PLAYLIST_AGGREGATE_COLUMNS).join(", ");

export const RawPlaylistMosaicRowSchema = z.strictObject({
  playlist_id: z.string().min(1),
  artwork_hash: ArtworkHashSchema,
  first_position: z.int().nonnegative(),
});

const PLAYLIST_MOSAIC_COLUMNS: Readonly<
  Record<keyof typeof RawPlaylistMosaicRowSchema.shape, string>
> = {
  playlist_id: "pt.playlist_id AS playlist_id",
  artwork_hash: "t.artwork_hash AS artwork_hash",
  first_position: "MIN(pt.position) AS first_position",
};

const PLAYLIST_MOSAIC_SELECT_SQL = Object.values(PLAYLIST_MOSAIC_COLUMNS).join(", ");

export const RawPlaylistTrackPositionRowSchema = z.strictObject({
  track_id: z.string().min(1),
  position: z.int().nonnegative(),
});

const PLAYLIST_TRACK_POSITION_SELECT_SQL = Object.keys(RawPlaylistTrackPositionRowSchema.shape)
  .map((col) => `pt.${col}`)
  .join(", ");

export function parsePlaylistValue<T>(schema: z.ZodType<T>, input: unknown, context: string): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new HumDatabaseError(
      "VALIDATION_ERROR",
      `${context}: ${result.error.issues.map((i) => i.message).join("; ")}`,
    );
  }
  return result.data;
}

export function parseRawPlaylistRows<T>(
  schema: z.ZodType<T>,
  rows: readonly unknown[],
  context: string,
): T[] {
  return rows.map((row) => parsePlaylistValue(schema, row, context));
}

export function mapPlaylistRowToSummary(
  row: PlaylistRow,
  stats: PlaylistStats | undefined,
  mosaicArtworkHashes: readonly ArtworkHash[] | undefined,
): PlaylistSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    coverStyle: row.coverStyle,
    coverPreset: row.coverPreset,
    coverImageHash: row.coverImageHash,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    trackCount: stats?.trackCount ?? 0,
    totalDurationSeconds: stats?.totalDurationSeconds ?? 0,
    mosaicArtworkHashes: mosaicArtworkHashes ?? [],
  };
}

export function assertTracksExist(
  db: NodeSQLiteDatabase<HumSchema>,
  uniqueTrackIds: readonly string[],
): void {
  if (uniqueTrackIds.length === 0) {
    return;
  }
  const foundIds = new Set<string>();
  for (let start = 0; start < uniqueTrackIds.length; start += SQLITE_IN_CHUNK_SIZE) {
    const chunk = uniqueTrackIds.slice(start, start + SQLITE_IN_CHUNK_SIZE);
    const rows = db
      .select({ id: tracksTable.id })
      .from(tracksTable)
      .where(inArray(tracksTable.id, chunk))
      .all();
    for (const row of rows) {
      foundIds.add(row.id);
    }
  }
  const missing = uniqueTrackIds.filter((id) => !foundIds.has(id));
  if (missing.length > 0) {
    throw new HumDatabaseError(
      "NOT_FOUND",
      `Track not found: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ` (+${missing.length - 5} more)` : ""}`,
    );
  }
}

export function loadPlaylistTrackPositions(
  rawClient: DatabaseSync,
  playlistId: string,
): Array<z.infer<typeof RawPlaylistTrackPositionRowSchema>> {
  return parseRawPlaylistRows(
    RawPlaylistTrackPositionRowSchema,
    rawClient
      .prepare(`
        SELECT ${PLAYLIST_TRACK_POSITION_SELECT_SQL}
        FROM playlist_tracks pt
        WHERE pt.playlist_id = ?
        ORDER BY pt.position ASC, pt.added_at ASC, pt.track_id ASC
      `)
      .all(playlistId),
    "Invalid Playlist track position row",
  );
}

export function loadPlaylistSummaryForRow(
  rawClient: DatabaseSync,
  row: PlaylistRow,
): PlaylistSummary {
  const aggRows = parseRawPlaylistRows(
    RawPlaylistAggregateRowSchema,
    rawClient
      .prepare(`
        SELECT ${PLAYLIST_AGGREGATE_SELECT_SQL}
        FROM playlist_tracks pt
        INNER JOIN tracks t ON t.id = pt.track_id
        WHERE pt.playlist_id = ?
        GROUP BY pt.playlist_id
      `)
      .all(row.id),
    "Invalid Playlist aggregate row",
  );

  const mosaicRows = parseRawPlaylistRows(
    RawPlaylistMosaicRowSchema,
    rawClient
      .prepare(`
        SELECT ${PLAYLIST_MOSAIC_SELECT_SQL}
        FROM playlist_tracks pt
        INNER JOIN tracks t ON t.id = pt.track_id
        WHERE pt.playlist_id = ? AND t.artwork_hash IS NOT NULL
        GROUP BY pt.playlist_id, t.artwork_hash
        ORDER BY first_position ASC
        LIMIT ?
      `)
      .all(row.id, MAX_PLAYLIST_MOSAIC_ARTWORK_HASHES),
    "Invalid Playlist mosaic row",
  );

  const agg = aggRows[0];
  return mapPlaylistRowToSummary(
    row,
    agg
      ? {
          trackCount: agg.track_count,
          totalDurationSeconds: agg.total_duration_seconds,
        }
      : undefined,
    mosaicRows.map((m) => m.artwork_hash),
  );
}

export function loadAllPlaylistSummaries(
  rawClient: DatabaseSync,
  rows: readonly PlaylistRow[],
  profileId: string,
): readonly PlaylistSummary[] {
  if (rows.length === 0) {
    return [];
  }

  const aggRows = parseRawPlaylistRows(
    RawPlaylistAggregateRowSchema,
    rawClient
      .prepare(`
        SELECT ${PLAYLIST_AGGREGATE_SELECT_SQL}
        FROM playlist_tracks pt
        INNER JOIN playlists p ON p.id = pt.playlist_id
        INNER JOIN tracks t ON t.id = pt.track_id
        WHERE p.profile_id = ?
        GROUP BY pt.playlist_id
      `)
      .all(profileId),
    "Invalid Playlist aggregate row",
  );

  const statsByPlaylistId = new Map<string, PlaylistStats>();
  for (const agg of aggRows) {
    statsByPlaylistId.set(agg.playlist_id, {
      trackCount: agg.track_count,
      totalDurationSeconds: agg.total_duration_seconds,
    });
  }

  const mosaicRows = parseRawPlaylistRows(
    RawPlaylistMosaicRowSchema,
    rawClient
      .prepare(`
        SELECT ${PLAYLIST_MOSAIC_SELECT_SQL}
        FROM playlist_tracks pt
        INNER JOIN playlists p ON p.id = pt.playlist_id
        INNER JOIN tracks t ON t.id = pt.track_id
        WHERE p.profile_id = ? AND t.artwork_hash IS NOT NULL
        GROUP BY pt.playlist_id, t.artwork_hash
        ORDER BY pt.playlist_id ASC, first_position ASC
      `)
      .all(profileId),
    "Invalid Playlist mosaic row",
  );

  const mosaicByPlaylistId = new Map<string, ArtworkHash[]>();
  for (const mosaic of mosaicRows) {
    const list = mosaicByPlaylistId.get(mosaic.playlist_id);
    if (list) {
      if (list.length < MAX_PLAYLIST_MOSAIC_ARTWORK_HASHES) {
        list.push(mosaic.artwork_hash);
      }
    } else {
      mosaicByPlaylistId.set(mosaic.playlist_id, [mosaic.artwork_hash]);
    }
  }

  return rows.map((row) =>
    mapPlaylistRowToSummary(row, statsByPlaylistId.get(row.id), mosaicByPlaylistId.get(row.id)),
  );
}

export function loadPlaylistDetailForRow(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
  row: PlaylistRow,
  profileId: string,
): { readonly playlist: PlaylistSummary; readonly items: readonly Track[] } {
  const parts = buildProfileTrackQueryParts(profileId);
  const rawTrackRows = parseRawPlaylistRows(
    RawTrackRowSchema,
    rawClient
      .prepare(`
        SELECT ${parts.selectColumnsSql}
        FROM playlist_tracks pt
        INNER JOIN tracks t ON t.id = pt.track_id
        ${parts.joinsSql}
        WHERE pt.playlist_id = ?
        ORDER BY pt.position ASC, pt.added_at ASC, pt.track_id ASC
      `)
      .all(...parts.joinParams, row.id),
    "Invalid Playlist Track row",
  );

  const items = hydrateTrackRows(db, rawTrackRows.map(rawRowToTrackRow));
  let totalDurationSeconds = 0;
  const mosaicArtworkHashes: ArtworkHash[] = [];
  const seenArtwork = new Set<string>();
  for (const track of items) {
    totalDurationSeconds += track.durationSeconds;
    if (
      track.artworkHash !== null &&
      mosaicArtworkHashes.length < MAX_PLAYLIST_MOSAIC_ARTWORK_HASHES &&
      !seenArtwork.has(track.artworkHash)
    ) {
      seenArtwork.add(track.artworkHash);
      mosaicArtworkHashes.push(track.artworkHash);
    }
  }

  return {
    playlist: mapPlaylistRowToSummary(
      row,
      { trackCount: items.length, totalDurationSeconds },
      mosaicArtworkHashes,
    ),
    items,
  };
}
