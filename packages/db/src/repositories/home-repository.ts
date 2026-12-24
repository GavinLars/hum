import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  type AlbumSummary,
  ArtworkHashSchema,
  DEFAULT_HOME_SHELF_LIMIT,
  type EditorialCollection,
  type EditorialCollectionId,
  EditorialCollectionIdSchema,
  type HomeRecentlyPlayedItem,
  MAX_EDITORIAL_COLLECTION_LIMIT,
  MAX_HOME_SHELF_LIMIT,
  REDISCOVER_MIN_DAYS_UNPLAYED,
  type Track,
} from "@hum/domain";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import type { HumSchema } from "../schema.js";
import {
  type EditorialCollectionResult,
  queryAllEditorialCollections,
  queryEditorialCollection,
} from "./editorial-collections.js";
import { resolveProfileId } from "./profile-repository.js";
import {
  EXCLUDE_UNCLEANED_EXPLICIT_SQL,
  EXCLUDE_UNLIKED_LIVE_SQL,
  type ProfileTrackQueryParts,
  RawTrackRowSchema,
  buildProfilePreferenceJoinSql,
  buildProfileTrackQueryParts,
  hydrateTrackRows,
  rawRowToTrackRow,
} from "./track-query-helpers.js";

const MS_PER_DAY = 86_400_000;

export interface GetHomeShelvesInput {
  readonly limit?: number | undefined;
  readonly hideLiveRecordings?: boolean | undefined;
  readonly familyMode?: boolean | undefined;
  readonly now?: Date | undefined;
  readonly profileId?: string | undefined;
}

export interface GetEditorialCollectionInput {
  readonly id: EditorialCollectionId;
  readonly limit?: number | undefined;
  readonly hideLiveRecordings?: boolean | undefined;
  readonly familyMode?: boolean | undefined;
  readonly now?: Date | undefined;
  readonly profileId?: string | undefined;
}

export interface HomeShelvesData {
  readonly recentlyPlayed: readonly HomeRecentlyPlayedItem[];
  readonly rediscover: readonly Track[];
  readonly recentlyAdded: readonly AlbumSummary[];
  readonly unheardGems: readonly Track[];
  readonly editorialCollections: readonly EditorialCollection[];
}

export interface HomeRepository {
  getHomeShelves(input?: GetHomeShelvesInput): HomeShelvesData;
  getEditorialCollection(input: GetEditorialCollectionInput): EditorialCollectionResult;
}

const GetHomeShelvesInputSchema: z.ZodType<GetHomeShelvesInput> = z.strictObject({
  limit: z.int().min(1).max(MAX_HOME_SHELF_LIMIT).optional(),
  hideLiveRecordings: z.boolean().optional(),
  familyMode: z.boolean().optional(),
  now: z.date().optional(),
  profileId: z.string().trim().min(1).max(200).optional(),
});

const GetEditorialCollectionInputSchema: z.ZodType<GetEditorialCollectionInput> = z.strictObject({
  id: EditorialCollectionIdSchema,
  limit: z.int().min(1).max(MAX_EDITORIAL_COLLECTION_LIMIT).optional(),
  hideLiveRecordings: z.boolean().optional(),
  familyMode: z.boolean().optional(),
  now: z.date().optional(),
  profileId: z.string().trim().min(1).max(200).optional(),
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
  parts: ProfileTrackQueryParts,
  visibilityClauses: readonly string[],
  limit: number,
): readonly HomeRecentlyPlayedItem[] {
  const whereSql = visibilityClauses.join(" AND ");

  // 1. Distinct recently played albums (from tracks with non-empty album + profile last_played_at).
  const albumSql = `
    SELECT
      ${ALBUM_SELECT_SQL},
      MAX(${parts.lastPlayedAtExpr}) AS last_played_at
    FROM tracks t
    ${parts.joinsSql}
    WHERE ${whereSql}
      AND t.album IS NOT NULL
      AND TRIM(t.album) != ''
    GROUP BY t.album COLLATE NOCASE
    HAVING MAX(${parts.lastPlayedAtExpr}) IS NOT NULL
    ORDER BY MAX(${parts.lastPlayedAtExpr}) DESC, t.album COLLATE NOCASE ASC
    LIMIT ?
  `;
  const rawAlbumRows = rawClient.prepare(albumSql).all(...parts.joinParams, limit);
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
    SELECT ${parts.selectColumnsSql}, ${parts.lastPlayedAtExpr} AS effective_last_played_at
    FROM tracks t
    ${parts.joinsSql}
    WHERE ${whereSql}
      AND ${parts.lastPlayedAtExpr} IS NOT NULL
      AND (t.album IS NULL OR TRIM(t.album) = '')
    ORDER BY ${parts.lastPlayedAtExpr} DESC, t.id DESC
    LIMIT ?
  `;
  const rawStandaloneRows = rawClient.prepare(standaloneSql).all(...parts.joinParams, limit);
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
  parts: ProfileTrackQueryParts,
  visibilityClauses: readonly string[],
  cutoffIso: string,
  limit: number,
): readonly Track[] {
  const whereClauses = [
    ...visibilityClauses,
    `${parts.preferenceExpr} = 'liked'`,
    `(${parts.lastPlayedAtExpr} IS NULL OR ${parts.lastPlayedAtExpr} <= ?)`,
  ];
  const params: SQLInputValue[] = [...parts.joinParams, cutoffIso, limit];
  const sql = `
    SELECT ${parts.selectColumnsSql}
    FROM tracks t
    ${parts.joinsSql}
    WHERE ${whereClauses.join(" AND ")}
    ORDER BY
      (${parts.lastPlayedAtExpr} IS NULL) ASC,
      ${parts.lastPlayedAtExpr} ASC,
      ${parts.playCountExpr} DESC,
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
  profileId: string,
  visibilityClauses: readonly string[],
  limit: number,
): readonly AlbumSummary[] {
  const whereSql = visibilityClauses.join(" AND ");
  const sql = `
    SELECT ${ALBUM_SELECT_SQL}
    FROM tracks t
    ${buildProfilePreferenceJoinSql()}
    WHERE ${whereSql}
      AND t.album IS NOT NULL
      AND TRIM(t.album) != ''
    GROUP BY t.album COLLATE NOCASE
    ORDER BY MAX(t.added_at) DESC, t.album COLLATE NOCASE ASC
    LIMIT ?
  `;
  const rawRows = rawClient.prepare(sql).all(profileId, limit);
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
  parts: ProfileTrackQueryParts,
  visibilityClauses: readonly string[],
  limit: number,
): readonly Track[] {
  const whereClauses = [
    ...visibilityClauses,
    `${parts.playCountExpr} = 0`,
    `${parts.preferenceExpr} != 'disliked'`,
  ];
  // Pick at most 1 unheard track per album so the shelf showcases variety across the library.
  const rankedSelectColumns = Object.keys(RawTrackRowSchema.shape)
    .map((column) => `ranked.${column}`)
    .join(", ");
  const sql = `
    WITH ranked AS (
      SELECT
        ${parts.selectColumnsSql},
        ROW_NUMBER() OVER (
          PARTITION BY COALESCE(NULLIF(TRIM(LOWER(t.album)), ''), t.id)
          ORDER BY (${parts.preferenceExpr} = 'liked') DESC, t.added_at DESC, t.id ASC
        ) AS album_rank
      FROM tracks t
      ${parts.joinsSql}
      WHERE ${whereClauses.join(" AND ")}
    )
    SELECT ${rankedSelectColumns}
    FROM ranked
    WHERE ranked.album_rank = 1
    ORDER BY (ranked.preference = 'liked') DESC, ranked.added_at DESC, ranked.id ASC
    LIMIT ?
  `;
  const rawRows = rawClient.prepare(sql).all(...parts.joinParams, limit);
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
      const profileId = resolveProfileId(parsed.data.profileId);
      const cutoffIso = new Date(
        now.getTime() - REDISCOVER_MIN_DAYS_UNPLAYED * MS_PER_DAY,
      ).toISOString();

      const parts = buildProfileTrackQueryParts(profileId);
      const visibilityClauses = buildVisibilityClauses(hideLiveRecordings, familyMode);

      return {
        recentlyPlayed: queryRecentlyPlayed(db, rawClient, parts, visibilityClauses, limit),
        rediscover: queryRediscover(db, rawClient, parts, visibilityClauses, cutoffIso, limit),
        recentlyAdded: queryRecentlyAddedAlbums(rawClient, profileId, visibilityClauses, limit),
        unheardGems: queryUnheardGems(db, rawClient, parts, visibilityClauses, limit),
        editorialCollections: queryAllEditorialCollections(
          db,
          rawClient,
          parts,
          visibilityClauses,
          profileId,
          now,
        ),
      };
    },

    getEditorialCollection(input: GetEditorialCollectionInput): EditorialCollectionResult {
      const parsed = GetEditorialCollectionInputSchema.safeParse(input);
      if (!parsed.success) {
        throw new HumDatabaseError(
          "VALIDATION_ERROR",
          `Invalid getEditorialCollection input: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
        );
      }

      const hideLiveRecordings = parsed.data.hideLiveRecordings ?? false;
      const familyMode = parsed.data.familyMode ?? false;
      const now = parsed.data.now ?? new Date();
      const profileId = resolveProfileId(parsed.data.profileId);

      const parts = buildProfileTrackQueryParts(profileId);
      const visibilityClauses = buildVisibilityClauses(hideLiveRecordings, familyMode);

      return queryEditorialCollection(
        db,
        rawClient,
        parts,
        visibilityClauses,
        profileId,
        parsed.data.id,
        now,
        parsed.data.limit,
      );
    },
  };
}
