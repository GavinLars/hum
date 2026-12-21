import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  type AlbumSummary,
  ArtworkHashSchema,
  DEFAULT_HOME_SHELF_LIMIT,
  type HomeRecentlyPlayedItem,
  MAX_HOME_SHELF_LIMIT,
  REDISCOVER_MIN_DAYS_UNPLAYED,
  type Track,
} from "@hum/domain";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import type { HumSchema } from "../schema.js";
import {
  EXCLUDE_UNCLEANED_EXPLICIT_SQL,
  EXCLUDE_UNLIKED_LIVE_SQL,
  RawTrackRowSchema,
  TRACK_SELECT_COLUMNS,
  hydrateTrackRows,
  rawRowToTrackRow,
} from "./track-query-helpers.js";

const MS_PER_DAY = 86_400_000;

export interface GetHomeShelvesInput {
  readonly limit?: number | undefined;
  readonly hideLiveRecordings?: boolean | undefined;
  readonly familyMode?: boolean | undefined;
  readonly now?: Date | undefined;
}

export interface HomeShelvesData {
  readonly recentlyPlayed: readonly HomeRecentlyPlayedItem[];
  readonly rediscover: readonly Track[];
  readonly recentlyAdded: readonly AlbumSummary[];
  readonly unheardGems: readonly Track[];
}

export interface HomeRepository {
  getHomeShelves(input?: GetHomeShelvesInput): HomeShelvesData;
}

const GetHomeShelvesInputSchema: z.ZodType<GetHomeShelvesInput> = z.strictObject({
  limit: z.int().min(1).max(MAX_HOME_SHELF_LIMIT).optional(),
  hideLiveRecordings: z.boolean().optional(),
  familyMode: z.boolean().optional(),
  now: z.date().optional(),
});

const RawAlbumRowSchema = z.strictObject({
  album: z.string().trim().min(1),
  artist: z.string().trim().min(1).nullable(),
  artwork_hash: ArtworkHashSchema.nullable(),
  year: z.int().min(1000).max(9999).nullable(),
  track_count: z.int().positive(),
  total_duration_seconds: z.number().finite().nonnegative(),
});

const RawRecentlyPlayedTrackRowSchema = z.strictObject({
  ...RawTrackRowSchema.shape,
  effective_last_played_at: z.string().min(1),
});

const RawRecentlyPlayedAlbumRowSchema = z.strictObject({
  ...RawAlbumRowSchema.shape,
  last_played_at: z.string().min(1),
});

const ALBUM_SELECT_SQL = [
  "t.album AS album",
  "COALESCE(MAX(NULLIF(TRIM(t.album_artist), '')), MIN(NULLIF(TRIM(t.artist), ''))) AS artist",
  "MAX(t.artwork_hash) AS artwork_hash",
  "MAX(t.year) AS year",
  "COUNT(*) AS track_count",
  "COALESCE(SUM(t.duration_seconds), 0) AS total_duration_seconds",
].join(", ");

function buildVisibilityClauses(hideLiveRecordings: boolean, familyMode: boolean): string[] {
  const clauses: string[] = ["t.missing = 0"];
  if (hideLiveRecordings) {
    clauses.push(EXCLUDE_UNLIKED_LIVE_SQL);
  }
  if (familyMode) {
    clauses.push(EXCLUDE_UNCLEANED_EXPLICIT_SQL);
  }
  return clauses;
}

function queryRecentlyPlayed(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
  visibilityClauses: readonly string[],
  limit: number,
): readonly HomeRecentlyPlayedItem[] {
  const whereSql = visibilityClauses.join(" AND ");

  // 1. Distinct recently played albums (from tracks with non-empty album + last_played_at).
  const albumSql = `
    SELECT
      ${ALBUM_SELECT_SQL},
      MAX(t.last_played_at) AS last_played_at
    FROM tracks t
    WHERE ${whereSql}
      AND t.album IS NOT NULL
      AND TRIM(t.album) != ''
    GROUP BY t.album COLLATE NOCASE
    HAVING MAX(t.last_played_at) IS NOT NULL
    ORDER BY MAX(t.last_played_at) DESC, t.album COLLATE NOCASE ASC
    LIMIT ?
  `;
  const rawAlbumRows = rawClient.prepare(albumSql).all(limit);
  const albumItems: HomeRecentlyPlayedItem[] = rawAlbumRows.map((raw) => {
    const parsed = RawRecentlyPlayedAlbumRowSchema.parse(raw);
    return {
      kind: "album",
      album: {
        album: parsed.album,
        artist: parsed.artist,
        artworkHash: parsed.artwork_hash,
        year: parsed.year,
        trackCount: parsed.track_count,
        totalDurationSeconds: parsed.total_duration_seconds,
      },
      lastPlayedAt: parsed.last_played_at,
    };
  });

  // 2. Standalone recently played tracks (no album) so singles/loose files still appear.
  const standaloneSql = `
    SELECT ${TRACK_SELECT_COLUMNS}, t.last_played_at AS effective_last_played_at
    FROM tracks t
    WHERE ${whereSql}
      AND t.last_played_at IS NOT NULL
      AND (t.album IS NULL OR TRIM(t.album) = '')
    ORDER BY t.last_played_at DESC, t.id DESC
    LIMIT ?
  `;
  const rawStandaloneRows = rawClient.prepare(standaloneSql).all(limit);
  const parsedStandalone = rawStandaloneRows.map((raw) =>
    RawRecentlyPlayedTrackRowSchema.parse(raw),
  );
  const hydratedStandalone = hydrateTrackRows(
    db,
    parsedStandalone.map((row) => rawRowToTrackRow(row)),
  );
  const trackItems: HomeRecentlyPlayedItem[] = hydratedStandalone.map((track, idx) => ({
    kind: "track",
    track,
    lastPlayedAt: parsedStandalone[idx]?.effective_last_played_at ?? track.updatedAt,
  }));

  return [...albumItems, ...trackItems]
    .sort((a, b) => b.lastPlayedAt.localeCompare(a.lastPlayedAt))
    .slice(0, limit);
}

function queryRediscover(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
  visibilityClauses: readonly string[],
  cutoffIso: string,
  limit: number,
): readonly Track[] {
  const whereClauses = [
    ...visibilityClauses,
    "t.preference = 'liked'",
    "(t.last_played_at IS NULL OR t.last_played_at <= ?)",
  ];
  const params: SQLInputValue[] = [cutoffIso, limit];
  const sql = `
    SELECT ${TRACK_SELECT_COLUMNS}
    FROM tracks t
    WHERE ${whereClauses.join(" AND ")}
    ORDER BY
      (t.last_played_at IS NULL) ASC,
      t.last_played_at ASC,
      t.play_count DESC,
      t.added_at ASC,
      t.id ASC
    LIMIT ?
  `;
  const rawRows = rawClient.prepare(sql).all(...params);
  const trackRows = rawRows.map((raw) => rawRowToTrackRow(RawTrackRowSchema.parse(raw)));
  return hydrateTrackRows(db, trackRows);
}

function queryRecentlyAddedAlbums(
  rawClient: DatabaseSync,
  visibilityClauses: readonly string[],
  limit: number,
): readonly AlbumSummary[] {
  const whereSql = visibilityClauses.join(" AND ");
  const sql = `
    SELECT ${ALBUM_SELECT_SQL}
    FROM tracks t
    WHERE ${whereSql}
      AND t.album IS NOT NULL
      AND TRIM(t.album) != ''
    GROUP BY t.album COLLATE NOCASE
    ORDER BY MAX(t.added_at) DESC, t.album COLLATE NOCASE ASC
    LIMIT ?
  `;
  const rawRows = rawClient.prepare(sql).all(limit);
  return rawRows.map((raw) => {
    const parsed = RawAlbumRowSchema.parse(raw);
    return {
      album: parsed.album,
      artist: parsed.artist,
      artworkHash: parsed.artwork_hash,
      year: parsed.year,
      trackCount: parsed.track_count,
      totalDurationSeconds: parsed.total_duration_seconds,
    };
  });
}

function queryUnheardGems(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
  visibilityClauses: readonly string[],
  limit: number,
): readonly Track[] {
  const whereClauses = [...visibilityClauses, "t.play_count = 0", "t.preference != 'disliked'"];
  // Pick at most 1 unheard track per album so the shelf showcases variety across the library.
  const rankedSelectColumns = Object.keys(RawTrackRowSchema.shape)
    .map((column) => `ranked.${column}`)
    .join(", ");
  const sql = `
    WITH ranked AS (
      SELECT
        ${TRACK_SELECT_COLUMNS},
        ROW_NUMBER() OVER (
          PARTITION BY COALESCE(NULLIF(TRIM(LOWER(t.album)), ''), t.id)
          ORDER BY (t.preference = 'liked') DESC, t.added_at DESC, t.id ASC
        ) AS album_rank
      FROM tracks t
      WHERE ${whereClauses.join(" AND ")}
    )
    SELECT ${rankedSelectColumns}
    FROM ranked
    WHERE ranked.album_rank = 1
    ORDER BY (ranked.preference = 'liked') DESC, ranked.added_at DESC, ranked.id ASC
    LIMIT ?
  `;
  const rawRows = rawClient.prepare(sql).all(limit);
  const trackRows = rawRows.map((raw) => rawRowToTrackRow(RawTrackRowSchema.parse(raw)));
  return hydrateTrackRows(db, trackRows);
}

export function createHomeRepository(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
): HomeRepository {
  return {
    getHomeShelves(input: GetHomeShelvesInput = {}): HomeShelvesData {
      const parsed = GetHomeShelvesInputSchema.safeParse(input);
      if (!parsed.success) {
        throw new HumDatabaseError(
          "VALIDATION_ERROR",
          `Invalid getHomeShelves input: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
        );
      }

      const limit = parsed.data.limit ?? DEFAULT_HOME_SHELF_LIMIT;
      const hideLiveRecordings = parsed.data.hideLiveRecordings ?? false;
      const familyMode = parsed.data.familyMode ?? false;
      const now = parsed.data.now ?? new Date();
      const cutoffIso = new Date(
        now.getTime() - REDISCOVER_MIN_DAYS_UNPLAYED * MS_PER_DAY,
      ).toISOString();

      const visibilityClauses = buildVisibilityClauses(hideLiveRecordings, familyMode);

      return {
        recentlyPlayed: queryRecentlyPlayed(db, rawClient, visibilityClauses, limit),
        rediscover: queryRediscover(db, rawClient, visibilityClauses, cutoffIso, limit),
        recentlyAdded: queryRecentlyAddedAlbums(rawClient, visibilityClauses, limit),
        unheardGems: queryUnheardGems(db, rawClient, visibilityClauses, limit),
      };
    },
  };
}
