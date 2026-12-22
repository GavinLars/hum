import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  type AlbumListSortField,
  AlbumListSortFieldSchema,
  type AlbumSummary,
  type ArtistListSortField,
  ArtistListSortFieldSchema,
  type ArtistSummary,
  ArtworkHashSchema,
  type GenreSummary,
  type SortDirection,
  SortDirectionSchema,
  extractAllArtistCredits,
  extractPrimaryArtist,
  normalizeArtistKey,
} from "@hum/domain";
import { z } from "zod";
import { decodeBrowseCursor, encodeBrowseCursor } from "../cursor.js";
import { HumDatabaseError } from "../errors.js";
import { resolveProfileId } from "./profile-repository.js";
import {
  EXCLUDE_UNCLEANED_EXPLICIT_SQL,
  EXCLUDE_UNLIKED_LIVE_SQL,
  buildProfilePreferenceJoinSql,
} from "./track-query-helpers.js";
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from "./track-repository.js";

const NonEmptyStringSchema = z.string().trim().min(1);

const PageLimitSchema = z
  .int()
  .min(1, "limit must be at least 1")
  .max(MAX_PAGE_SIZE, `limit must not exceed ${MAX_PAGE_SIZE}`);

const ListAlbumsInputSchema: z.ZodType<ListAlbumsInput> = z.strictObject({
  query: z.string().max(500).optional(),
  artist: NonEmptyStringSchema.max(500).optional(),
  sortBy: AlbumListSortFieldSchema.optional(),
  sortDirection: SortDirectionSchema.optional(),
  limit: PageLimitSchema.optional(),
  cursor: z.string().min(1).optional(),
  includeMissing: z.boolean().optional(),
  hideLiveRecordings: z.boolean().optional(),
  familyMode: z.boolean().optional(),
  profileId: NonEmptyStringSchema.max(200).optional(),
});

export interface ListAlbumsInput {
  readonly query?: string | undefined;
  readonly artist?: string | undefined;
  readonly sortBy?: AlbumListSortField | undefined;
  readonly sortDirection?: SortDirection | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
  readonly includeMissing?: boolean | undefined;
  readonly hideLiveRecordings?: boolean | undefined;
  readonly familyMode?: boolean | undefined;
  readonly profileId?: string | undefined;
}

export interface AlbumPage {
  readonly items: readonly AlbumSummary[];
  readonly nextCursor: string | null;
  readonly totalCount: number;
}

const ListArtistsInputSchema: z.ZodType<ListArtistsInput> = z.strictObject({
  query: z.string().max(500).optional(),
  sortBy: ArtistListSortFieldSchema.optional(),
  sortDirection: SortDirectionSchema.optional(),
  limit: PageLimitSchema.optional(),
  cursor: z.string().min(1).optional(),
  includeMissing: z.boolean().optional(),
  hideLiveRecordings: z.boolean().optional(),
  familyMode: z.boolean().optional(),
  profileId: NonEmptyStringSchema.max(200).optional(),
});

export interface ListArtistsInput {
  readonly query?: string | undefined;
  readonly sortBy?: ArtistListSortField | undefined;
  readonly sortDirection?: SortDirection | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
  readonly includeMissing?: boolean | undefined;
  readonly hideLiveRecordings?: boolean | undefined;
  readonly familyMode?: boolean | undefined;
  readonly profileId?: string | undefined;
}

export interface ArtistPage {
  readonly items: readonly ArtistSummary[];
  readonly nextCursor: string | null;
  readonly totalCount: number;
}

const ListGenresInputSchema: z.ZodType<ListGenresInput> = z.strictObject({
  includeMissing: z.boolean().optional(),
  hideLiveRecordings: z.boolean().optional(),
  familyMode: z.boolean().optional(),
  profileId: NonEmptyStringSchema.max(200).optional(),
});

export interface ListGenresInput {
  readonly includeMissing?: boolean | undefined;
  readonly hideLiveRecordings?: boolean | undefined;
  readonly familyMode?: boolean | undefined;
  readonly profileId?: string | undefined;
}

const ListArtistAppearancesInputSchema: z.ZodType<ListArtistAppearancesInput> = z.strictObject({
  artist: NonEmptyStringSchema.max(500),
  limit: PageLimitSchema.optional(),
  includeMissing: z.boolean().optional(),
  hideLiveRecordings: z.boolean().optional(),
  familyMode: z.boolean().optional(),
  profileId: NonEmptyStringSchema.max(200).optional(),
});

export interface ListArtistAppearancesInput {
  readonly artist: string;
  readonly limit?: number | undefined;
  readonly includeMissing?: boolean | undefined;
  readonly hideLiveRecordings?: boolean | undefined;
  readonly familyMode?: boolean | undefined;
  readonly profileId?: string | undefined;
}

export interface BrowseRepository {
  listAlbums(input?: ListAlbumsInput): AlbumPage;
  listArtists(input?: ListArtistsInput): ArtistPage;
  listGenres(input?: ListGenresInput): readonly GenreSummary[];
  listArtistAppearances(input: ListArtistAppearancesInput): readonly AlbumSummary[];
}

const RawAlbumSummaryRowSchema = z.strictObject({
  album: z.string().trim().min(1),
  artist: z.string().trim().min(1).nullable(),
  artwork_hash: ArtworkHashSchema.nullable(),
  year: z.int().min(1000).max(9999).nullable(),
  track_count: z.int().positive(),
  total_duration_seconds: z.number().finite().nonnegative(),
  latest_added_at: z.string(),
});

const RawArtistSummaryRowSchema = z.strictObject({
  artist: z.string().trim().min(1),
  artwork_hash: ArtworkHashSchema.nullable(),
  album_count: z.int().nonnegative(),
  track_count: z.int().positive(),
  total_duration_seconds: z.number().finite().nonnegative(),
});

const RawGenreSummaryRowSchema = z.strictObject({
  genre: z.string().trim().min(1),
  track_count: z.int().positive(),
});

const RawAppearanceCandidateRowSchema = z.strictObject({
  album: z.string().trim().min(1),
  artist: z.string().trim().min(1).nullable(),
  album_artist: z.string().trim().min(1).nullable(),
  artwork_hash: ArtworkHashSchema.nullable(),
  year: z.int().min(1000).max(9999).nullable(),
  duration_seconds: z.number().finite().nonnegative(),
});

const APPEARANCE_CANDIDATE_SELECT_EXPRESSIONS: Readonly<
  Record<keyof typeof RawAppearanceCandidateRowSchema.shape, string>
> = {
  album: "t.album AS album",
  artist: "t.artist AS artist",
  album_artist: "t.album_artist AS album_artist",
  artwork_hash: "t.artwork_hash AS artwork_hash",
  year: "t.year AS year",
  duration_seconds: "t.duration_seconds AS duration_seconds",
};

const APPEARANCE_CANDIDATE_SELECT_SQL = Object.values(APPEARANCE_CANDIDATE_SELECT_EXPRESSIONS).join(
  ", ",
);

const ALBUM_SELECT_EXPRESSIONS: Readonly<
  Record<keyof typeof RawAlbumSummaryRowSchema.shape, string>
> = {
  album: "t.album AS album",
  artist:
    "COALESCE(MAX(NULLIF(TRIM(t.album_artist), '')), MIN(NULLIF(TRIM(t.artist), ''))) AS artist",
  artwork_hash: "MAX(t.artwork_hash) AS artwork_hash",
  year: "MAX(t.year) AS year",
  track_count: "COUNT(*) AS track_count",
  total_duration_seconds: "COALESCE(SUM(t.duration_seconds), 0) AS total_duration_seconds",
  latest_added_at: "MAX(t.added_at) AS latest_added_at",
};

const ARTIST_SELECT_EXPRESSIONS: Readonly<
  Record<keyof typeof RawArtistSummaryRowSchema.shape, string>
> = {
  artist: "MIN(hum_primary_artist(t.artist, t.album_artist)) AS artist",
  artwork_hash: "MAX(t.artwork_hash) AS artwork_hash",
  album_count:
    "COUNT(DISTINCT CASE WHEN t.album IS NOT NULL AND TRIM(t.album) != '' THEN t.album END) AS album_count",
  track_count: "COUNT(*) AS track_count",
  total_duration_seconds: "COALESCE(SUM(t.duration_seconds), 0) AS total_duration_seconds",
};

const GENRE_SELECT_EXPRESSIONS: Readonly<
  Record<keyof typeof RawGenreSummaryRowSchema.shape, string>
> = {
  genre: "MIN(tg.genre) AS genre",
  track_count: "COUNT(DISTINCT tg.track_id) AS track_count",
};

const ALBUM_SELECT_SQL = Object.values(ALBUM_SELECT_EXPRESSIONS).join(", ");
const ARTIST_SELECT_SQL = Object.values(ARTIST_SELECT_EXPRESSIONS).join(", ");
const GENRE_SELECT_SQL = Object.values(GENRE_SELECT_EXPRESSIONS).join(", ");

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown, context: string): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new HumDatabaseError(
      "VALIDATION_ERROR",
      `${context}: ${result.error.issues.map((i) => i.message).join("; ")}`,
    );
  }
  return result.data;
}

function escapeLikePattern(raw: string): string {
  const escaped = raw.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
  return `%${escaped}%`;
}

function defaultAlbumSortDirection(sortBy: AlbumListSortField): SortDirection {
  return sortBy === "year" || sortBy === "recent" ? "desc" : "asc";
}

function defaultArtistSortDirection(sortBy: ArtistListSortField): SortDirection {
  return sortBy === "trackCount" ? "desc" : "asc";
}

function buildAlbumOrderBySql(sortBy: AlbumListSortField, sortDirection: SortDirection): string {
  const dir = sortDirection === "asc" ? "ASC" : "DESC";
  switch (sortBy) {
    case "album":
      return `album COLLATE NOCASE ${dir}`;
    case "artist":
      return `(artist IS NULL) ASC, artist COLLATE NOCASE ${dir}, album COLLATE NOCASE ASC`;
    case "year":
      return `(year IS NULL) ASC, year ${dir}, album COLLATE NOCASE ASC`;
    case "recent":
      return `latest_added_at ${dir}, album COLLATE NOCASE ASC`;
  }
}

function buildArtistOrderBySql(sortBy: ArtistListSortField, sortDirection: SortDirection): string {
  const dir = sortDirection === "asc" ? "ASC" : "DESC";
  switch (sortBy) {
    case "artist":
      return `artist COLLATE NOCASE ${dir}`;
    case "trackCount":
      return `track_count ${dir}, artist COLLATE NOCASE ASC`;
  }
}

export function createBrowseRepository(rawClient: DatabaseSync): BrowseRepository {
  return {
    listAlbums(input: ListAlbumsInput = {}): AlbumPage {
      const parsed = parseOrThrow(ListAlbumsInputSchema, input, "Invalid Album list query");
      const limit = parsed.limit ?? DEFAULT_PAGE_SIZE;
      const sortBy = parsed.sortBy ?? "album";
      const sortDirection = parsed.sortDirection ?? defaultAlbumSortDirection(sortBy);
      const normalizedQuery = parsed.query?.trim() ?? "";
      const artistFilter = parsed.artist ?? null;
      const includeMissing = parsed.includeMissing ?? false;

      const offset =
        parsed.cursor !== undefined
          ? decodeBrowseCursor(parsed.cursor, {
              kind: "albums",
              sortBy,
              sortDirection,
              query: normalizedQuery,
              artist: artistFilter,
            })
          : 0;

      const whereClauses: string[] = ["t.album IS NOT NULL", "TRIM(t.album) != ''"];
      const params: SQLInputValue[] = [];
      const needsPrefJoin = parsed.hideLiveRecordings === true;
      const prefJoinSql = needsPrefJoin ? buildProfilePreferenceJoinSql() : "";
      if (needsPrefJoin) {
        params.push(resolveProfileId(parsed.profileId));
      }

      if (!includeMissing) {
        whereClauses.push("t.missing = 0");
      }
      if (parsed.hideLiveRecordings === true) {
        whereClauses.push(EXCLUDE_UNLIKED_LIVE_SQL);
      }
      if (parsed.familyMode === true) {
        whereClauses.push(EXCLUDE_UNCLEANED_EXPLICIT_SQL);
      }
      if (artistFilter !== null) {
        whereClauses.push("hum_primary_artist(t.artist, t.album_artist) = ? COLLATE NOCASE");
        params.push(extractPrimaryArtist(artistFilter) || artistFilter);
      }

      let havingSql = "";
      if (normalizedQuery.length > 0) {
        const pattern = escapeLikePattern(normalizedQuery);
        havingSql =
          "HAVING (LOWER(t.album) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(MAX(NULLIF(TRIM(t.album_artist), '')), MIN(NULLIF(TRIM(t.artist), '')), '')) LIKE LOWER(?) ESCAPE '\\')";
        params.push(pattern, pattern);
      }

      const whereSql = `WHERE ${whereClauses.join(" AND ")}`;

      const countRow = rawClient
        .prepare(
          `SELECT COUNT(*) AS total FROM (
             SELECT t.album
             FROM tracks t
             ${prefJoinSql}
             ${whereSql}
             GROUP BY t.album
             ${havingSql}
           ) AS grouped_albums`,
        )
        .get(...params);
      const totalCount = typeof countRow?.total === "number" ? countRow.total : 0;

      const orderBySql = buildAlbumOrderBySql(sortBy, sortDirection);
      const rawRows = rawClient
        .prepare(
          `SELECT ${ALBUM_SELECT_SQL}
           FROM tracks t
           ${prefJoinSql}
           ${whereSql}
           GROUP BY t.album
           ${havingSql}
           ORDER BY ${orderBySql}
           LIMIT ? OFFSET ?`,
        )
        .all(...params, limit + 1, offset);

      const hasMore = rawRows.length > limit;
      const pageRawRows = hasMore ? rawRows.slice(0, limit) : rawRows;
      const items: AlbumSummary[] = pageRawRows.map((raw) => {
        const row = parseOrThrow(RawAlbumSummaryRowSchema, raw, "Corrupt AlbumSummary row");
        return {
          album: row.album,
          artist: row.artist,
          artworkHash: row.artwork_hash,
          year: row.year,
          trackCount: row.track_count,
          totalDurationSeconds: row.total_duration_seconds,
        };
      });

      const nextCursor = hasMore
        ? encodeBrowseCursor({
            kind: "albums",
            sortBy,
            sortDirection,
            query: normalizedQuery,
            artist: artistFilter,
            offset: offset + items.length,
          })
        : null;

      return {
        items,
        nextCursor,
        totalCount,
      };
    },

    listArtists(input: ListArtistsInput = {}): ArtistPage {
      const parsed = parseOrThrow(ListArtistsInputSchema, input, "Invalid Artist list query");
      const limit = parsed.limit ?? DEFAULT_PAGE_SIZE;
      const sortBy = parsed.sortBy ?? "artist";
      const sortDirection = parsed.sortDirection ?? defaultArtistSortDirection(sortBy);
      const normalizedQuery = parsed.query?.trim() ?? "";
      const includeMissing = parsed.includeMissing ?? false;

      const offset =
        parsed.cursor !== undefined
          ? decodeBrowseCursor(parsed.cursor, {
              kind: "artists",
              sortBy,
              sortDirection,
              query: normalizedQuery,
              artist: null,
            })
          : 0;

      const whereClauses: string[] = ["hum_primary_artist(t.artist, t.album_artist) != ''"];
      const params: SQLInputValue[] = [];
      const needsPrefJoin = parsed.hideLiveRecordings === true;
      const prefJoinSql = needsPrefJoin ? buildProfilePreferenceJoinSql() : "";
      if (needsPrefJoin) {
        params.push(resolveProfileId(parsed.profileId));
      }

      if (!includeMissing) {
        whereClauses.push("t.missing = 0");
      }
      if (parsed.hideLiveRecordings === true) {
        whereClauses.push(EXCLUDE_UNLIKED_LIVE_SQL);
      }
      if (parsed.familyMode === true) {
        whereClauses.push(EXCLUDE_UNCLEANED_EXPLICIT_SQL);
      }
      if (normalizedQuery.length > 0) {
        whereClauses.push(
          "LOWER(hum_primary_artist(t.artist, t.album_artist)) LIKE LOWER(?) ESCAPE '\\'",
        );
        params.push(escapeLikePattern(normalizedQuery));
      }

      const whereSql = `WHERE ${whereClauses.join(" AND ")}`;

      const countRow = rawClient
        .prepare(
          `SELECT COUNT(*) AS total FROM (
             SELECT 1
             FROM tracks t
             ${prefJoinSql}
             ${whereSql}
             GROUP BY hum_primary_artist(t.artist, t.album_artist) COLLATE NOCASE
           ) AS grouped_artists`,
        )
        .get(...params);
      const totalCount = typeof countRow?.total === "number" ? countRow.total : 0;

      const orderBySql = buildArtistOrderBySql(sortBy, sortDirection);
      const rawRows = rawClient
        .prepare(
          `SELECT ${ARTIST_SELECT_SQL}
           FROM tracks t
           ${prefJoinSql}
           ${whereSql}
           GROUP BY hum_primary_artist(t.artist, t.album_artist) COLLATE NOCASE
           ORDER BY ${orderBySql}
           LIMIT ? OFFSET ?`,
        )
        .all(...params, limit + 1, offset);

      const hasMore = rawRows.length > limit;
      const pageRawRows = hasMore ? rawRows.slice(0, limit) : rawRows;
      const items: ArtistSummary[] = pageRawRows.map((raw) => {
        const row = parseOrThrow(RawArtistSummaryRowSchema, raw, "Corrupt ArtistSummary row");
        return {
          artist: row.artist,
          artworkHash: row.artwork_hash,
          albumCount: row.album_count,
          trackCount: row.track_count,
          totalDurationSeconds: row.total_duration_seconds,
        };
      });

      const nextCursor = hasMore
        ? encodeBrowseCursor({
            kind: "artists",
            sortBy,
            sortDirection,
            query: normalizedQuery,
            artist: null,
            offset: offset + items.length,
          })
        : null;

      return {
        items,
        nextCursor,
        totalCount,
      };
    },

    listGenres(input: ListGenresInput = {}): readonly GenreSummary[] {
      const parsed = parseOrThrow(ListGenresInputSchema, input, "Invalid Genre list query");
      const includeMissing = parsed.includeMissing ?? false;
      const whereClauses: string[] = [];
      const params: SQLInputValue[] = [];
      const needsPrefJoin = parsed.hideLiveRecordings === true;
      const prefJoinSql = needsPrefJoin ? buildProfilePreferenceJoinSql() : "";
      if (needsPrefJoin) {
        params.push(resolveProfileId(parsed.profileId));
      }
      if (!includeMissing) {
        whereClauses.push("t.missing = 0");
      }
      if (parsed.hideLiveRecordings === true) {
        whereClauses.push(EXCLUDE_UNLIKED_LIVE_SQL);
      }
      if (parsed.familyMode === true) {
        whereClauses.push(EXCLUDE_UNCLEANED_EXPLICIT_SQL);
      }
      const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";

      const rawRows = rawClient
        .prepare(
          `SELECT ${GENRE_SELECT_SQL}
           FROM track_genres tg
           INNER JOIN tracks t ON t.id = tg.track_id
           ${prefJoinSql}
           ${whereSql}
           GROUP BY tg.genre_normalized
           ORDER BY track_count DESC, genre COLLATE NOCASE ASC`,
        )
        .all(...params);

      return rawRows.map((raw) => {
        const row = parseOrThrow(RawGenreSummaryRowSchema, raw, "Corrupt GenreSummary row");
        return {
          genre: row.genre,
          trackCount: row.track_count,
        };
      });
    },

    listArtistAppearances(input: ListArtistAppearancesInput): readonly AlbumSummary[] {
      const parsed = parseOrThrow(
        ListArtistAppearancesInputSchema,
        input,
        "Invalid Artist appearances query",
      );
      const targetPrimary = extractPrimaryArtist(parsed.artist) || parsed.artist.trim();
      const targetKey = normalizeArtistKey(targetPrimary);
      if (targetKey.length === 0) {
        return [];
      }

      const limit = parsed.limit ?? 24;
      const includeMissing = parsed.includeMissing ?? false;
      const needsPrefJoin = parsed.hideLiveRecordings === true;
      const prefJoinSql = needsPrefJoin ? buildProfilePreferenceJoinSql() : "";
      const profileId = needsPrefJoin ? resolveProfileId(parsed.profileId) : null;
      const whereClauses: string[] = [
        "t.album IS NOT NULL",
        "TRIM(t.album) != ''",
        "t.artist IS NOT NULL",
        "hum_primary_artist(t.artist, t.album_artist) != ? COLLATE NOCASE",
        "LOWER(t.artist) LIKE LOWER(?) ESCAPE '\\'",
      ];
      const params: SQLInputValue[] =
        profileId !== null
          ? [profileId, targetPrimary, escapeLikePattern(targetPrimary)]
          : [targetPrimary, escapeLikePattern(targetPrimary)];

      if (!includeMissing) {
        whereClauses.push("t.missing = 0");
      }
      if (parsed.hideLiveRecordings === true) {
        whereClauses.push(EXCLUDE_UNLIKED_LIVE_SQL);
      }
      if (parsed.familyMode === true) {
        whereClauses.push(EXCLUDE_UNCLEANED_EXPLICIT_SQL);
      }

      const rawRows = rawClient
        .prepare(
          `SELECT ${APPEARANCE_CANDIDATE_SELECT_SQL}
           FROM tracks t
           ${prefJoinSql}
           WHERE ${whereClauses.join(" AND ")}`,
        )
        .all(...params);

      // Verify exact credit token membership so short names never substring-match unrelated artists.
      const matchedAlbumKeys = new Set<string>();
      for (const raw of rawRows) {
        const row = parseOrThrow(
          RawAppearanceCandidateRowSchema,
          raw,
          "Corrupt Artist appearance candidate row",
        );
        const credits = extractAllArtistCredits(row.artist);
        const isFeatured = credits.some((credit) => normalizeArtistKey(credit) === targetKey);
        if (isFeatured) {
          matchedAlbumKeys.add(row.album.toLowerCase());
        }
      }

      if (matchedAlbumKeys.size === 0) {
        return [];
      }

      const albumPlaceholders = Array.from(matchedAlbumKeys, () => "?").join(", ");
      const albumParams: SQLInputValue[] =
        profileId !== null ? [profileId, ...matchedAlbumKeys] : [...matchedAlbumKeys];
      const albumWhereClauses: string[] = [
        "t.album IS NOT NULL",
        "TRIM(t.album) != ''",
        `LOWER(t.album) IN (${albumPlaceholders})`,
      ];
      if (!includeMissing) {
        albumWhereClauses.push("t.missing = 0");
      }
      if (parsed.hideLiveRecordings === true) {
        albumWhereClauses.push(EXCLUDE_UNLIKED_LIVE_SQL);
      }
      if (parsed.familyMode === true) {
        albumWhereClauses.push(EXCLUDE_UNCLEANED_EXPLICIT_SQL);
      }

      const albumRawRows = rawClient
        .prepare(
          `SELECT ${ALBUM_SELECT_SQL}
           FROM tracks t
           ${prefJoinSql}
           WHERE ${albumWhereClauses.join(" AND ")}
           GROUP BY t.album
           ORDER BY (year IS NULL) ASC, year DESC, album COLLATE NOCASE ASC
           LIMIT ?`,
        )
        .all(...albumParams, limit);

      return albumRawRows.map((raw) => {
        const row = parseOrThrow(RawAlbumSummaryRowSchema, raw, "Corrupt AlbumSummary row");
        return {
          album: row.album,
          artist: row.artist,
          artworkHash: row.artwork_hash,
          year: row.year,
          trackCount: row.track_count,
          totalDurationSeconds: row.total_duration_seconds,
        };
      });
    },
  };
}
