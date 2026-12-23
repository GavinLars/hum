import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  ArtworkHashSchema,
  DEFAULT_PROFILE_ID,
  type DeleteRecapHistoryInput,
  type DeleteRecapHistoryResult,
  type ListeningRecap,
  PLAY_EVENT_COUNT_MIN_RATIO,
  PLAY_EVENT_COUNT_MIN_SECONDS,
  PLAY_EVENT_SERVER_MAX_DURATION_MULTIPLIER,
  type PlayEvent,
  type RecapDailyActivity,
  type RecapHistoryDaySummary,
  type RecapHistoryEvent,
  type RecapRange,
  RecapRangeSchema,
  type RecapTopAlbum,
  type RecapTopArtist,
  type RecapTopTrack,
  type RecordPlayEventInput,
  RecordPlayEventInputSchema,
  type Track,
  clampPlayEventListenedSeconds,
  computeRecapRangeBounds,
  shouldCountAsTrackPlay,
} from "@hum/domain";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import { type HumSchema, playEventsTable, tracksTable } from "../schema.js";
import {
  deletePlayHistory,
  listPlayHistoryDays,
  listPlayHistoryEventsForDay,
} from "./play-history-helpers.js";
import { resolveProfileId } from "./profile-repository.js";
import type { TrackRepository } from "./track-repository.js";

const DEFAULT_RECAP_LIMIT = 10;
const MAX_RECAP_LIMIT = 50;
const MS_PER_DAY = 86_400_000;

const NonEmptyStringSchema = z.string().trim().min(1);

export interface RecordPlayEventResult {
  readonly playEvent: PlayEvent;
  readonly track: Track;
  readonly countedAsPlay: boolean;
}

export interface GetRecapInput {
  readonly range?: RecapRange | undefined;
  readonly limit?: number | undefined;
  readonly now?: Date | undefined;
  readonly profileId?: string | undefined;
}

const GetRecapInputSchema = z.strictObject({
  range: RecapRangeSchema.optional(),
  limit: z.int().min(1).max(MAX_RECAP_LIMIT).optional(),
  now: z.date().optional(),
  profileId: NonEmptyStringSchema.max(200).optional(),
});

export interface StatsRepository {
  recordPlayEvent(
    trackId: string,
    input: RecordPlayEventInput,
    profileId?: string,
  ): RecordPlayEventResult | null;
  getRecap(input?: GetRecapInput): ListeningRecap;
  listPlayHistoryDays(profileId?: string, limit?: number): readonly RecapHistoryDaySummary[];
  listPlayHistoryEventsForDay(
    profileId: string | undefined,
    day: string,
  ): readonly RecapHistoryEvent[];
  deletePlayHistory(
    profileId: string | undefined,
    input: DeleteRecapHistoryInput,
  ): DeleteRecapHistoryResult;
}

const RawSummaryRowSchema = z.strictObject({
  total_listened_seconds: z.number().finite().nonnegative(),
  total_plays: z.int().nonnegative(),
  unique_tracks_played: z.int().nonnegative(),
  unique_artists_played: z.int().nonnegative(),
});

const RawTopArtistRowSchema = z.strictObject({
  artist: z.string().trim().min(1),
  total_listened_seconds: z.number().finite().nonnegative(),
  play_count: z.int().nonnegative(),
  artwork_hash: ArtworkHashSchema.nullable(),
});

const RawTopTrackRowSchema = z.strictObject({
  track_id: z.string().min(1),
  play_count: z.int().nonnegative(),
  total_listened_seconds: z.number().finite().nonnegative(),
});

const RawTopAlbumRowSchema = z.strictObject({
  album: z.string().trim().min(1),
  artist: z.string().trim().min(1).nullable(),
  total_listened_seconds: z.number().finite().nonnegative(),
  play_count: z.int().nonnegative(),
  artwork_hash: ArtworkHashSchema.nullable(),
});

const RawDailyActivityRowSchema = z.strictObject({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  listened_seconds: z.number().finite().nonnegative(),
  play_count: z.int().nonnegative(),
});

const QUALIFIED_PLAY_CASE_SQL =
  "CASE WHEN pe.completed = 1 OR pe.listened_seconds >= ? OR (t.duration_seconds > 0 AND pe.listened_seconds >= t.duration_seconds * ?) THEN 1 ELSE 0 END";

const SUMMARY_SELECT_EXPRESSIONS: Readonly<Record<keyof typeof RawSummaryRowSchema.shape, string>> =
  {
    total_listened_seconds: "COALESCE(SUM(listened_seconds), 0) AS total_listened_seconds",
    total_plays: "COALESCE(SUM(is_qualified_play), 0) AS total_plays",
    unique_tracks_played:
      "COUNT(DISTINCT CASE WHEN is_qualified_play = 1 THEN track_id END) AS unique_tracks_played",
    unique_artists_played:
      "COUNT(DISTINCT CASE WHEN is_qualified_play = 1 AND artist IS NOT NULL AND TRIM(artist) != '' THEN artist END) AS unique_artists_played",
  };

const TOP_ARTIST_SELECT_EXPRESSIONS: Readonly<
  Record<keyof typeof RawTopArtistRowSchema.shape, string>
> = {
  artist: "t.artist AS artist",
  total_listened_seconds: "COALESCE(SUM(pe.listened_seconds), 0) AS total_listened_seconds",
  play_count: `COALESCE(SUM(${QUALIFIED_PLAY_CASE_SQL}), 0) AS play_count`,
  artwork_hash: "MAX(t.artwork_hash) AS artwork_hash",
};

const TOP_TRACK_SELECT_EXPRESSIONS: Readonly<
  Record<keyof typeof RawTopTrackRowSchema.shape, string>
> = {
  track_id: "pe.track_id AS track_id",
  play_count: `COALESCE(SUM(${QUALIFIED_PLAY_CASE_SQL}), 0) AS play_count`,
  total_listened_seconds: "COALESCE(SUM(pe.listened_seconds), 0) AS total_listened_seconds",
};

const TOP_ALBUM_SELECT_EXPRESSIONS: Readonly<
  Record<keyof typeof RawTopAlbumRowSchema.shape, string>
> = {
  album: "t.album AS album",
  artist:
    "COALESCE(MAX(NULLIF(TRIM(t.album_artist), '')), MIN(NULLIF(TRIM(t.artist), ''))) AS artist",
  total_listened_seconds: "COALESCE(SUM(pe.listened_seconds), 0) AS total_listened_seconds",
  play_count: `COALESCE(SUM(${QUALIFIED_PLAY_CASE_SQL}), 0) AS play_count`,
  artwork_hash: "MAX(t.artwork_hash) AS artwork_hash",
};

const DAILY_ACTIVITY_SELECT_EXPRESSIONS: Readonly<
  Record<keyof typeof RawDailyActivityRowSchema.shape, string>
> = {
  day: "SUBSTR(pe.played_at, 1, 10) AS day",
  listened_seconds: "COALESCE(SUM(pe.listened_seconds), 0) AS listened_seconds",
  play_count: `COALESCE(SUM(${QUALIFIED_PLAY_CASE_SQL}), 0) AS play_count`,
};

const SUMMARY_SELECT_SQL = Object.values(SUMMARY_SELECT_EXPRESSIONS).join(", ");
const TOP_ARTIST_SELECT_SQL = Object.values(TOP_ARTIST_SELECT_EXPRESSIONS).join(", ");
const TOP_TRACK_SELECT_SQL = Object.values(TOP_TRACK_SELECT_EXPRESSIONS).join(", ");
const TOP_ALBUM_SELECT_SQL = Object.values(TOP_ALBUM_SELECT_EXPRESSIONS).join(", ");
const DAILY_ACTIVITY_SELECT_SQL = Object.values(DAILY_ACTIVITY_SELECT_EXPRESSIONS).join(", ");

const QUALIFIED_PLAY_PARAMS: readonly [number, number] = [
  PLAY_EVENT_COUNT_MIN_SECONDS,
  PLAY_EVENT_COUNT_MIN_RATIO,
];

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

function roundSeconds(seconds: number): number {
  return Math.round(seconds * 100) / 100;
}

function secondsToMinutes(seconds: number): number {
  return Math.round((seconds / 60) * 10) / 10;
}

function formatUtcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function buildDailyActivitySeries(
  range: RecapRange,
  nowDate: Date,
  rawRows: readonly z.infer<typeof RawDailyActivityRowSchema>[],
): readonly RecapDailyActivity[] {
  const byDay = new Map<string, RecapDailyActivity>();
  for (const row of rawRows) {
    const listenedSeconds = roundSeconds(row.listened_seconds);
    byDay.set(row.day, {
      date: row.day,
      listenedSeconds,
      listenedMinutes: secondsToMinutes(listenedSeconds),
      playCount: row.play_count,
    });
  }

  if (range === "7d" || range === "30d") {
    const windowDays = range === "7d" ? 7 : 30;
    const endDayUtc = Date.UTC(
      nowDate.getUTCFullYear(),
      nowDate.getUTCMonth(),
      nowDate.getUTCDate(),
    );
    for (let offset = windowDays - 1; offset >= 0; offset -= 1) {
      const dayKey = formatUtcDay(new Date(endDayUtc - offset * MS_PER_DAY));
      if (!byDay.has(dayKey)) {
        byDay.set(dayKey, {
          date: dayKey,
          listenedSeconds: 0,
          listenedMinutes: 0,
          playCount: 0,
        });
      }
    }
  }

  return Array.from(byDay.values()).sort((a, b) => a.date.localeCompare(b.date));
}

export function createStatsRepository(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
  tracks: TrackRepository,
): StatsRepository {
  return {
    recordPlayEvent(
      trackId: string,
      input: RecordPlayEventInput,
      profileId?: string,
    ): RecordPlayEventResult | null {
      const validTrackId = parseOrThrow(NonEmptyStringSchema, trackId, "Invalid Track id");
      const validProfileId = resolveProfileId(profileId);
      const parsedInput = parseOrThrow(
        RecordPlayEventInputSchema,
        input,
        "Invalid PlayEvent input",
      );

      const nowIso = new Date().toISOString();
      const playedAt =
        parsedInput.playedAt !== undefined ? new Date(parsedInput.playedAt).toISOString() : nowIso;
      const completed = parsedInput.completed ?? false;
      const id = randomUUID();

      let recorded: { readonly playEvent: PlayEvent; readonly countedAsPlay: boolean } | null;
      try {
        recorded = db.transaction(() => {
          const trackRow = db
            .select({
              id: tracksTable.id,
              durationSeconds: tracksTable.durationSeconds,
              lastPlayedAt: tracksTable.lastPlayedAt,
            })
            .from(tracksTable)
            .where(eq(tracksTable.id, validTrackId))
            .get();

          if (!trackRow) {
            return null;
          }

          const clampedSeconds = clampPlayEventListenedSeconds(
            parsedInput.listenedSeconds,
            trackRow.durationSeconds,
            {
              maxDurationMultiplier: PLAY_EVENT_SERVER_MAX_DURATION_MULTIPLIER,
              minOverrunGraceSeconds: 300,
            },
          );
          const listenedSeconds = Math.max(0.01, roundSeconds(clampedSeconds));

          // Idempotent deduplication for retried requests and duplicate offline flushes.
          const existingEvent = db
            .select({
              id: playEventsTable.id,
              trackId: playEventsTable.trackId,
              playedAt: playEventsTable.playedAt,
              listenedSeconds: playEventsTable.listenedSeconds,
              completed: playEventsTable.completed,
            })
            .from(playEventsTable)
            .where(
              and(
                eq(playEventsTable.profileId, validProfileId),
                eq(playEventsTable.trackId, validTrackId),
                eq(playEventsTable.playedAt, playedAt),
                eq(playEventsTable.listenedSeconds, listenedSeconds),
              ),
            )
            .limit(1)
            .get();

          if (existingEvent) {
            return {
              playEvent: {
                id: existingEvent.id,
                trackId: existingEvent.trackId,
                playedAt: existingEvent.playedAt,
                listenedSeconds: existingEvent.listenedSeconds,
                completed: existingEvent.completed,
              },
              countedAsPlay: shouldCountAsTrackPlay(
                existingEvent.listenedSeconds,
                trackRow.durationSeconds,
                existingEvent.completed,
              ),
            };
          }

          db.insert(playEventsTable)
            .values({
              id,
              profileId: validProfileId,
              trackId: validTrackId,
              playedAt,
              listenedSeconds,
              completed,
            })
            .run();

          const countedAsPlay = shouldCountAsTrackPlay(
            listenedSeconds,
            trackRow.durationSeconds,
            completed,
          );

          if (countedAsPlay && validProfileId === DEFAULT_PROFILE_ID) {
            const nextLastPlayedAt =
              trackRow.lastPlayedAt === null || playedAt > trackRow.lastPlayedAt
                ? playedAt
                : trackRow.lastPlayedAt;

            db.update(tracksTable)
              .set({
                playCount: sql`${tracksTable.playCount} + 1`,
                lastPlayedAt: nextLastPlayedAt,
                updatedAt: nowIso,
              })
              .where(eq(tracksTable.id, validTrackId))
              .run();
          }

          return {
            playEvent: {
              id,
              trackId: validTrackId,
              playedAt,
              listenedSeconds,
              completed,
            },
            countedAsPlay,
          };
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        if (/FOREIGN KEY constraint failed/i.test(message)) {
          throw new HumDatabaseError("NOT_FOUND", `Profile "${validProfileId}" does not exist`, {
            cause: err,
          });
        }
        throw err;
      }

      if (!recorded) {
        return null;
      }

      const updatedTrack = tracks.getById(validTrackId, validProfileId);
      if (!updatedTrack) {
        throw new HumDatabaseError(
          "NOT_FOUND",
          `Track "${validTrackId}" was not found after recording PlayEvent`,
        );
      }

      return {
        playEvent: recorded.playEvent,
        track: updatedTrack,
        countedAsPlay: recorded.countedAsPlay,
      };
    },

    getRecap(input: GetRecapInput = {}): ListeningRecap {
      const parsed = parseOrThrow(GetRecapInputSchema, input, "Invalid ListeningRecap query");
      const range: RecapRange = parsed.range ?? "30d";
      const limit = parsed.limit ?? DEFAULT_RECAP_LIMIT;
      const nowDate = parsed.now ?? new Date();
      const profileId = resolveProfileId(parsed.profileId);
      const { from, to } = computeRecapRangeBounds(range, nowDate);

      const dateClauses: string[] = ["pe.profile_id = ?", "pe.played_at <= ?"];
      const dateParams: SQLInputValue[] = [profileId, to];
      if (from !== null) {
        dateClauses.push("pe.played_at >= ?");
        dateParams.push(from);
      }

      const baseWhereSql = `WHERE ${dateClauses.join(" AND ")}`;

      const rawSummary = rawClient
        .prepare(
          `WITH scoped_events AS (
             SELECT
               pe.track_id AS track_id,
               pe.listened_seconds AS listened_seconds,
               t.artist AS artist,
               (${QUALIFIED_PLAY_CASE_SQL}) AS is_qualified_play
             FROM play_events pe
             INNER JOIN tracks t ON t.id = pe.track_id
             ${baseWhereSql}
           )
           SELECT ${SUMMARY_SELECT_SQL}
           FROM scoped_events`,
        )
        .get(...QUALIFIED_PLAY_PARAMS, ...dateParams);

      const summary = parseOrThrow(
        RawSummaryRowSchema,
        rawSummary,
        "Corrupt ListeningRecap summary",
      );

      const rawTopArtists = rawClient
        .prepare(
          `SELECT ${TOP_ARTIST_SELECT_SQL}
           FROM play_events pe
           INNER JOIN tracks t ON t.id = pe.track_id
           ${baseWhereSql}
             AND t.artist IS NOT NULL
             AND TRIM(t.artist) != ''
           GROUP BY t.artist
           ORDER BY total_listened_seconds DESC, play_count DESC, t.artist COLLATE NOCASE ASC
           LIMIT ?`,
        )
        .all(...QUALIFIED_PLAY_PARAMS, ...dateParams, limit);

      const topArtists: RecapTopArtist[] = rawTopArtists.map((raw) => {
        const row = parseOrThrow(RawTopArtistRowSchema, raw, "Corrupt RecapTopArtist row");
        return {
          artist: row.artist,
          totalListenedSeconds: roundSeconds(row.total_listened_seconds),
          playCount: row.play_count,
          artworkHash: row.artwork_hash,
        };
      });

      const rawTopTracks = rawClient
        .prepare(
          `SELECT ${TOP_TRACK_SELECT_SQL}
           FROM play_events pe
           INNER JOIN tracks t ON t.id = pe.track_id
           ${baseWhereSql}
           GROUP BY pe.track_id
           ORDER BY play_count DESC, total_listened_seconds DESC, t.title COLLATE NOCASE ASC
           LIMIT ?`,
        )
        .all(...QUALIFIED_PLAY_PARAMS, ...dateParams, limit);

      const topTracks: RecapTopTrack[] = [];
      for (const raw of rawTopTracks) {
        const row = parseOrThrow(RawTopTrackRowSchema, raw, "Corrupt RecapTopTrack row");
        const hydratedTrack = tracks.getById(row.track_id, profileId);
        if (hydratedTrack) {
          topTracks.push({
            track: hydratedTrack,
            playCount: row.play_count,
            totalListenedSeconds: roundSeconds(row.total_listened_seconds),
          });
        }
      }

      const rawTopAlbums = rawClient
        .prepare(
          `SELECT ${TOP_ALBUM_SELECT_SQL}
           FROM play_events pe
           INNER JOIN tracks t ON t.id = pe.track_id
           ${baseWhereSql}
             AND t.album IS NOT NULL
             AND TRIM(t.album) != ''
           GROUP BY t.album
           ORDER BY total_listened_seconds DESC, play_count DESC, t.album COLLATE NOCASE ASC
           LIMIT ?`,
        )
        .all(...QUALIFIED_PLAY_PARAMS, ...dateParams, limit);

      const topAlbums: RecapTopAlbum[] = rawTopAlbums.map((raw) => {
        const row = parseOrThrow(RawTopAlbumRowSchema, raw, "Corrupt RecapTopAlbum row");
        return {
          album: row.album,
          artist: row.artist,
          totalListenedSeconds: roundSeconds(row.total_listened_seconds),
          playCount: row.play_count,
          artworkHash: row.artwork_hash,
        };
      });

      const rawDailyRows = rawClient
        .prepare(
          `SELECT ${DAILY_ACTIVITY_SELECT_SQL}
           FROM play_events pe
           INNER JOIN tracks t ON t.id = pe.track_id
           ${baseWhereSql}
           GROUP BY day
           ORDER BY day ASC`,
        )
        .all(...QUALIFIED_PLAY_PARAMS, ...dateParams)
        .map((raw) =>
          parseOrThrow(RawDailyActivityRowSchema, raw, "Corrupt RecapDailyActivity row"),
        );

      const dailyActivity = buildDailyActivitySeries(range, nowDate, rawDailyRows);

      return {
        range,
        from,
        to,
        totalListenedSeconds: roundSeconds(summary.total_listened_seconds),
        totalPlays: summary.total_plays,
        uniqueTracksPlayed: summary.unique_tracks_played,
        uniqueArtistsPlayed: summary.unique_artists_played,
        topArtists,
        topTracks,
        topAlbums,
        dailyActivity,
      };
    },

    listPlayHistoryDays(profileId?: string, limit?: number): readonly RecapHistoryDaySummary[] {
      return listPlayHistoryDays(rawClient, profileId, limit);
    },

    listPlayHistoryEventsForDay(
      profileId: string | undefined,
      day: string,
    ): readonly RecapHistoryEvent[] {
      return listPlayHistoryEventsForDay(rawClient, profileId, day);
    },

    deletePlayHistory(
      profileId: string | undefined,
      input: DeleteRecapHistoryInput,
    ): DeleteRecapHistoryResult {
      return deletePlayHistory(db, rawClient, profileId, input);
    },
  };
}
