import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  GENERIC_GENRE_VALUES,
  extractPrimaryArtist,
  hasOnlyGenericOrEmptyGenres,
} from "@hum/domain";
import { asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import { type HumSchema, trackGenresTable, tracksTable } from "../schema.js";
import { normalizeGenres } from "./track-query-helpers.js";

const NonEmptyStringSchema = z.string().trim().min(1);

export interface ListAlbumTargetsInput {
  readonly includeMissing?: boolean | undefined;
  readonly onlyUnenriched?: boolean | undefined;
}

const ListAlbumTargetsInputSchema: z.ZodType<ListAlbumTargetsInput> = z.strictObject({
  includeMissing: z.boolean().optional(),
  onlyUnenriched: z.boolean().optional(),
});

export interface AlbumEnrichmentTarget {
  readonly primaryArtist: string;
  readonly album: string;
  readonly trackCount: number;
  readonly sampleTrackTitle: string | null;
}

export interface ApplyAlbumEnrichmentInput {
  readonly primaryArtist: string;
  readonly album: string;
  readonly year: number | null;
  readonly genres: readonly string[];
  readonly overwrite: boolean;
  readonly includeMissing?: boolean | undefined;
}

const ApplyAlbumEnrichmentInputSchema: z.ZodType<ApplyAlbumEnrichmentInput> = z.strictObject({
  primaryArtist: NonEmptyStringSchema.max(500),
  album: NonEmptyStringSchema.max(500),
  year: z.int().min(1000).max(9999).nullable(),
  genres: z.array(NonEmptyStringSchema.max(100)).max(50),
  overwrite: z.boolean(),
  includeMissing: z.boolean().optional(),
});

export interface ApplyAlbumEnrichmentResult {
  readonly matchedTracks: number;
  readonly updatedTracks: number;
}

export interface MetadataEnrichmentRepository {
  listAlbumTargets(input?: ListAlbumTargetsInput): readonly AlbumEnrichmentTarget[];
  applyAlbumEnrichment(input: ApplyAlbumEnrichmentInput): ApplyAlbumEnrichmentResult;
}

const RawAlbumTargetRowSchema = z.strictObject({
  primary_artist: z.string().trim().min(1),
  album: z.string().trim().min(1),
  track_count: z.int().positive(),
  sample_track_title: z.string().trim().min(1).nullable(),
});

const ALBUM_TARGET_SELECT_EXPRESSIONS: Readonly<
  Record<keyof typeof RawAlbumTargetRowSchema.shape, string>
> = {
  primary_artist: "MIN(hum_primary_artist(t.artist, t.album_artist)) AS primary_artist",
  album: "MIN(TRIM(t.album)) AS album",
  track_count: "COUNT(*) AS track_count",
  sample_track_title: "MIN(NULLIF(TRIM(t.title), '')) AS sample_track_title",
};

const ALBUM_TARGET_SELECT_SQL = Object.values(ALBUM_TARGET_SELECT_EXPRESSIONS).join(", ");

const RawMatchingTrackRowSchema = z.strictObject({
  id: z.string().min(1),
  year: z.int().min(1000).max(9999).nullable(),
});

const MATCHING_TRACK_SELECT_EXPRESSIONS: Readonly<
  Record<keyof typeof RawMatchingTrackRowSchema.shape, string>
> = {
  id: "t.id AS id",
  year: "t.year AS year",
};

const MATCHING_TRACK_SELECT_SQL = Object.values(MATCHING_TRACK_SELECT_EXPRESSIONS).join(", ");

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown, context: string): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new HumDatabaseError(
      "VALIDATION_ERROR",
      `${context}: ${result.error.issues.map((issue) => issue.message).join("; ")}`,
    );
  }
  return result.data;
}

function genresDiffer(
  existingGenres: readonly string[],
  incomingNormalized: readonly { genre: string; normalized: string }[],
): boolean {
  if (existingGenres.length !== incomingNormalized.length) {
    return true;
  }
  for (let i = 0; i < existingGenres.length; i += 1) {
    if (existingGenres[i] !== incomingNormalized[i]?.genre) {
      return true;
    }
  }
  return false;
}

export function createMetadataEnrichmentRepository(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
): MetadataEnrichmentRepository {
  return {
    listAlbumTargets(input: ListAlbumTargetsInput = {}): readonly AlbumEnrichmentTarget[] {
      const parsed = parseOrThrow(
        ListAlbumTargetsInputSchema,
        input,
        "Invalid AlbumEnrichmentTarget query",
      );
      const includeMissing = parsed.includeMissing ?? false;
      const onlyUnenriched = parsed.onlyUnenriched ?? false;

      const whereClauses: string[] = [
        "t.album IS NOT NULL",
        "TRIM(t.album) != ''",
        "hum_primary_artist(t.artist, t.album_artist) != ''",
      ];
      if (!includeMissing) {
        whereClauses.push("t.missing = 0");
      }

      const params: SQLInputValue[] = [];
      let havingClause = "";
      if (onlyUnenriched) {
        const genericPlaceholders = GENERIC_GENRE_VALUES.map(() => "?").join(", ");
        params.push(...GENERIC_GENRE_VALUES);
        havingClause = `HAVING MAX(CASE WHEN t.year IS NULL OR NOT EXISTS (
          SELECT 1
          FROM track_genres tg
          WHERE tg.track_id = t.id
            AND TRIM(tg.genre_normalized) != ''
            AND tg.genre_normalized NOT IN (${genericPlaceholders})
        ) THEN 1 ELSE 0 END) = 1`;
      }

      const rawRows = rawClient
        .prepare(
          `SELECT ${ALBUM_TARGET_SELECT_SQL}
           FROM tracks t
           WHERE ${whereClauses.join(" AND ")}
           GROUP BY hum_primary_artist(t.artist, t.album_artist) COLLATE NOCASE, TRIM(t.album) COLLATE NOCASE
           ${havingClause}
           ORDER BY primary_artist COLLATE NOCASE ASC, album COLLATE NOCASE ASC`,
        )
        .all(...params);

      return rawRows.map((raw) => {
        const row = parseOrThrow(RawAlbumTargetRowSchema, raw, "Corrupt AlbumEnrichmentTarget row");
        return {
          primaryArtist: row.primary_artist,
          album: row.album,
          trackCount: row.track_count,
          sampleTrackTitle: row.sample_track_title,
        };
      });
    },

    applyAlbumEnrichment(input: ApplyAlbumEnrichmentInput): ApplyAlbumEnrichmentResult {
      const parsed = parseOrThrow(
        ApplyAlbumEnrichmentInputSchema,
        input,
        "Invalid ApplyAlbumEnrichment input",
      );
      const includeMissing = parsed.includeMissing ?? false;
      const primaryArtistKey = extractPrimaryArtist(parsed.primaryArtist) || parsed.primaryArtist;
      const albumKey = parsed.album.trim();
      const normalizedIncomingGenres = normalizeGenres(parsed.genres);

      if (parsed.year === null && normalizedIncomingGenres.length === 0) {
        return { matchedTracks: 0, updatedTracks: 0 };
      }

      return db.transaction(() => {
        const whereClauses: string[] = [
          "hum_primary_artist(t.artist, t.album_artist) = ? COLLATE NOCASE",
          "TRIM(t.album) = ? COLLATE NOCASE",
        ];
        const params: SQLInputValue[] = [primaryArtistKey, albumKey];
        if (!includeMissing) {
          whereClauses.push("t.missing = 0");
        }

        const rawMatchingRows = rawClient
          .prepare(
            `SELECT ${MATCHING_TRACK_SELECT_SQL}
             FROM tracks t
             WHERE ${whereClauses.join(" AND ")}`,
          )
          .all(...params);

        if (rawMatchingRows.length === 0) {
          return { matchedTracks: 0, updatedTracks: 0 };
        }

        const matchingTracks = rawMatchingRows.map((raw) =>
          parseOrThrow(RawMatchingTrackRowSchema, raw, "Corrupt matching Track row"),
        );
        const trackIds = matchingTracks.map((track) => track.id);

        const existingGenreRows = db
          .select({
            trackId: trackGenresTable.trackId,
            genre: trackGenresTable.genre,
            position: trackGenresTable.position,
          })
          .from(trackGenresTable)
          .where(inArray(trackGenresTable.trackId, trackIds))
          .orderBy(asc(trackGenresTable.position), asc(trackGenresTable.genre))
          .all();

        const genresByTrackId = new Map<string, string[]>();
        for (const row of existingGenreRows) {
          const list = genresByTrackId.get(row.trackId);
          if (list) {
            list.push(row.genre);
          } else {
            genresByTrackId.set(row.trackId, [row.genre]);
          }
        }

        const nowIso = new Date().toISOString();
        let updatedTracks = 0;

        for (const track of matchingTracks) {
          const shouldUpdateYear = parsed.year !== null && track.year !== parsed.year;
          const existingGenres = genresByTrackId.get(track.id) ?? [];
          const canUpdateGenres =
            normalizedIncomingGenres.length > 0 &&
            (parsed.overwrite || hasOnlyGenericOrEmptyGenres(existingGenres));
          const shouldUpdateGenres =
            canUpdateGenres && genresDiffer(existingGenres, normalizedIncomingGenres);

          if (!shouldUpdateYear && !shouldUpdateGenres) {
            continue;
          }

          const updatePayload: Partial<typeof tracksTable.$inferInsert> = {
            updatedAt: nowIso,
          };
          if (shouldUpdateYear && parsed.year !== null) {
            updatePayload.year = parsed.year;
          }

          db.update(tracksTable).set(updatePayload).where(eq(tracksTable.id, track.id)).run();

          if (shouldUpdateGenres) {
            db.delete(trackGenresTable).where(eq(trackGenresTable.trackId, track.id)).run();
            db.insert(trackGenresTable)
              .values(
                normalizedIncomingGenres.map((item, position) => ({
                  trackId: track.id,
                  genre: item.genre,
                  genreNormalized: item.normalized,
                  position,
                })),
              )
              .run();
          }

          updatedTracks += 1;
        }

        return {
          matchedTracks: matchingTracks.length,
          updatedTracks,
        };
      });
    },
  };
}
