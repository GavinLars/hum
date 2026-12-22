import type { DatabaseSync } from "node:sqlite";
import {
  type ArtistTopTrack,
  type ArtistTopTrackSource,
  ArtistTopTrackSourceSchema,
  type ArtistTrackPlayStat,
  extractPrimaryArtist,
  normalizeArtistKey,
  normalizeTrackTitleForMatch,
} from "@hum/domain";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import { type HumSchema, artistTopTracksTable } from "../schema.js";
import { resolveProfileId } from "./profile-repository.js";

const NonEmptyStringSchema = z.string().trim().min(1);
const IsoDateTimeSchema = z.iso.datetime({ offset: true });

export type ArtistTopTracksCacheRecord =
  | {
      readonly kind: "found";
      readonly artistKey: string;
      readonly source: ArtistTopTrackSource;
      readonly fetchedAt: string;
      readonly entries: readonly ArtistTopTrack[];
    }
  | {
      readonly kind: "not_found";
      readonly artistKey: string;
      readonly fetchedAt: string;
    };

export type ReplaceArtistTopTracksInput =
  | {
      readonly kind: "found";
      readonly artistKey: string;
      readonly source: ArtistTopTrackSource;
      readonly fetchedAt?: string | undefined;
      readonly entries: readonly {
        readonly rank: number;
        readonly rawTitle: string;
        readonly trackTitleNormalized?: string | undefined;
      }[];
    }
  | {
      readonly kind: "not_found";
      readonly artistKey: string;
      readonly fetchedAt?: string | undefined;
    };

export interface ArtistTopTracksRepository {
  getByArtistKey(artistKey: string): ArtistTopTracksCacheRecord | null;
  replaceForArtist(input: ReplaceArtistTopTracksInput): ArtistTopTracksCacheRecord;
  deleteForArtist(artistKey: string): void;
  clearAll(): number;
  listArtistPlayStats(
    artistName: string,
    profileId?: string,
  ): ReadonlyMap<string, ArtistTrackPlayStat>;
}

const ReplaceFoundInputSchema = z.strictObject({
  kind: z.literal("found"),
  artistKey: NonEmptyStringSchema.max(500),
  source: ArtistTopTrackSourceSchema,
  fetchedAt: IsoDateTimeSchema.optional(),
  entries: z
    .array(
      z.strictObject({
        rank: z.int().positive().max(200),
        rawTitle: NonEmptyStringSchema.max(500),
        trackTitleNormalized: NonEmptyStringSchema.max(500).optional(),
      }),
    )
    .min(1)
    .max(200),
});

const ReplaceNotFoundInputSchema = z.strictObject({
  kind: z.literal("not_found"),
  artistKey: NonEmptyStringSchema.max(500),
  fetchedAt: IsoDateTimeSchema.optional(),
});

const ReplaceArtistTopTracksInputSchema = z.discriminatedUnion("kind", [
  ReplaceFoundInputSchema,
  ReplaceNotFoundInputSchema,
]);

const RawPlayStatRowSchema = z.strictObject({
  track_id: z.string().min(1),
  play_events_count: z.int().nonnegative(),
  listened_seconds: z.number().finite().nonnegative(),
});

const PLAY_STATS_SELECT_COLUMNS: Readonly<Record<keyof typeof RawPlayStatRowSchema.shape, string>> =
  {
    track_id: "t.id AS track_id",
    play_events_count: "COUNT(pe.id) AS play_events_count",
    listened_seconds: "COALESCE(SUM(pe.listened_seconds), 0) AS listened_seconds",
  };

const PLAY_STATS_SELECT_SQL = Object.values(PLAY_STATS_SELECT_COLUMNS).join(", ");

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

export function createArtistTopTracksRepository(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
): ArtistTopTracksRepository {
  return {
    getByArtistKey(artistKey: string): ArtistTopTracksCacheRecord | null {
      const normalizedKey = normalizeArtistKey(artistKey);
      if (normalizedKey.length === 0) {
        return null;
      }

      const rows = db
        .select()
        .from(artistTopTracksTable)
        .where(eq(artistTopTracksTable.artistKey, normalizedKey))
        .orderBy(asc(artistTopTracksTable.rank))
        .all();

      const first = rows[0];
      if (!first) {
        return null;
      }

      if (first.source === "not_found") {
        return {
          kind: "not_found",
          artistKey: normalizedKey,
          fetchedAt: first.fetchedAt,
        };
      }

      const entries: ArtistTopTrack[] = [];
      for (const row of rows) {
        if (row.source === "not_found") {
          continue;
        }
        entries.push({
          artistKey: row.artistKey,
          rank: row.rank,
          trackTitleNormalized: row.trackTitleNormalized,
          rawTitle: row.rawTitle,
          source: row.source,
          fetchedAt: row.fetchedAt,
        });
      }

      const firstEntry = entries[0];
      if (!firstEntry) {
        return null;
      }

      return {
        kind: "found",
        artistKey: normalizedKey,
        source: firstEntry.source,
        fetchedAt: firstEntry.fetchedAt,
        entries,
      };
    },

    replaceForArtist(input: ReplaceArtistTopTracksInput): ArtistTopTracksCacheRecord {
      const parsed = parseOrThrow(
        ReplaceArtistTopTracksInputSchema,
        input,
        "Invalid ArtistTopTracks cache write",
      );
      const normalizedKey = normalizeArtistKey(parsed.artistKey);
      if (normalizedKey.length === 0) {
        throw new HumDatabaseError("VALIDATION_ERROR", "artistKey must not normalize to empty");
      }
      const fetchedAt = parsed.fetchedAt ?? new Date().toISOString();

      rawClient.exec("BEGIN IMMEDIATE");
      try {
        db.delete(artistTopTracksTable)
          .where(eq(artistTopTracksTable.artistKey, normalizedKey))
          .run();

        if (parsed.kind === "not_found") {
          db.insert(artistTopTracksTable)
            .values({
              artistKey: normalizedKey,
              rank: 0,
              trackTitleNormalized: "",
              rawTitle: "",
              source: "not_found",
              fetchedAt,
            })
            .run();

          rawClient.exec("COMMIT");
          return {
            kind: "not_found",
            artistKey: normalizedKey,
            fetchedAt,
          };
        }

        const dedupedByRank = new Map<
          number,
          { readonly rawTitle: string; readonly trackTitleNormalized: string }
        >();
        let nextRank = 1;
        for (const entry of [...parsed.entries].sort((a, b) => a.rank - b.rank)) {
          const rawTitle = entry.rawTitle.trim();
          const trackTitleNormalized = (
            entry.trackTitleNormalized ?? normalizeTrackTitleForMatch(rawTitle)
          ).trim();
          if (rawTitle.length === 0 || trackTitleNormalized.length === 0) {
            continue;
          }
          dedupedByRank.set(nextRank, { rawTitle, trackTitleNormalized });
          nextRank += 1;
        }

        if (dedupedByRank.size === 0) {
          throw new HumDatabaseError(
            "VALIDATION_ERROR",
            "At least one valid ranked track entry is required",
          );
        }

        const savedEntries: ArtistTopTrack[] = [];
        for (const [rank, item] of dedupedByRank.entries()) {
          db.insert(artistTopTracksTable)
            .values({
              artistKey: normalizedKey,
              rank,
              trackTitleNormalized: item.trackTitleNormalized,
              rawTitle: item.rawTitle,
              source: parsed.source,
              fetchedAt,
            })
            .run();
          savedEntries.push({
            artistKey: normalizedKey,
            rank,
            trackTitleNormalized: item.trackTitleNormalized,
            rawTitle: item.rawTitle,
            source: parsed.source,
            fetchedAt,
          });
        }

        rawClient.exec("COMMIT");
        return {
          kind: "found",
          artistKey: normalizedKey,
          source: parsed.source,
          fetchedAt,
          entries: savedEntries,
        };
      } catch (err) {
        if (rawClient.isTransaction) {
          rawClient.exec("ROLLBACK");
        }
        throw err;
      }
    },

    deleteForArtist(artistKey: string): void {
      const normalizedKey = normalizeArtistKey(artistKey);
      if (normalizedKey.length === 0) {
        return;
      }
      db.delete(artistTopTracksTable)
        .where(eq(artistTopTracksTable.artistKey, normalizedKey))
        .run();
    },

    clearAll(): number {
      const result = rawClient.prepare("DELETE FROM artist_top_tracks").run();
      return typeof result.changes === "number" ? result.changes : 0;
    },

    listArtistPlayStats(
      artistName: string,
      profileId?: string,
    ): ReadonlyMap<string, ArtistTrackPlayStat> {
      const primary = extractPrimaryArtist(artistName) || artistName.trim();
      if (primary.length === 0) {
        return new Map();
      }
      const validProfileId = resolveProfileId(profileId);

      const rawRows = rawClient
        .prepare(
          `SELECT ${PLAY_STATS_SELECT_SQL}
           FROM tracks t
           INNER JOIN play_events pe ON pe.track_id = t.id
           WHERE t.missing = 0
             AND pe.profile_id = ?
             AND hum_primary_artist(t.artist, t.album_artist) = ? COLLATE NOCASE
           GROUP BY t.id`,
        )
        .all(validProfileId, primary);

      const stats = new Map<string, ArtistTrackPlayStat>();
      for (const raw of rawRows) {
        const row = parseOrThrow(RawPlayStatRowSchema, raw, "Corrupt ArtistTrackPlayStat row");
        stats.set(row.track_id, {
          playEventsCount: row.play_events_count,
          listenedSeconds: row.listened_seconds,
        });
      }
      return stats;
    },
  };
}
