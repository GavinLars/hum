import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  DEFAULT_PROFILE_ID,
  DEFAULT_RECAP_HISTORY_DAYS_LIMIT,
  type DeleteRecapHistoryInput,
  DeleteRecapHistoryInputSchema,
  type DeleteRecapHistoryResult,
  MAX_RECAP_HISTORY_DAYS_LIMIT,
  PLAY_EVENT_COUNT_MIN_RATIO,
  PLAY_EVENT_COUNT_MIN_SECONDS,
  RECAP_HISTORY_OVERLAP_MINUTES_THRESHOLD,
  RecapHistoryDateSchema,
  type RecapHistoryDaySummary,
  type RecapHistoryEvent,
  shouldCountAsTrackPlay,
} from "@hum/domain";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import { type HumSchema, tracksTable } from "../schema.js";
import { resolveProfileId } from "./profile-repository.js";

const SQLITE_DELETE_CHUNK_SIZE = 500;

const LimitSchema = z.int().min(1).max(MAX_RECAP_HISTORY_DAYS_LIMIT);

const RawHistoryDayRowSchema = z.strictObject({
  day: RecapHistoryDateSchema,
  play_count: z.int().nonnegative(),
  total_seconds: z.number().finite().nonnegative(),
  top_artist: z.string().trim().min(1).nullable(),
  max_hour_seconds: z.number().finite().nonnegative(),
});

const RawHistoryEventRowSchema = z.strictObject({
  id: z.string().min(1),
  track_id: z.string().min(1),
  title: z.string(),
  artist: z.string().nullable(),
  album: z.string().nullable(),
  played_at: z.string().min(1),
  listened_seconds: z.number().finite().positive(),
  completed: z.int().min(0).max(1),
});

const RawMatchedDeleteRowSchema = z.strictObject({
  id: z.string().min(1),
  track_id: z.string().min(1),
  played_at: z.string().min(1),
  listened_seconds: z.number().finite().positive(),
  completed: z.int().min(0).max(1),
  duration_seconds: z.number().finite().nonnegative(),
});

const RawRemainingTrackStatsRowSchema = z.strictObject({
  remaining_play_count: z.int().nonnegative(),
  remaining_last_played_at: z.string().nullable(),
});

const HISTORY_DAY_SELECT_EXPRESSIONS: Readonly<
  Record<keyof typeof RawHistoryDayRowSchema.shape, string>
> = {
  day: "dt.day AS day",
  play_count: "dt.play_count AS play_count",
  total_seconds: "dt.total_seconds AS total_seconds",
  top_artist: "da.artist AS top_artist",
  max_hour_seconds: "COALESCE(dp.max_hour_seconds, 0) AS max_hour_seconds",
};

const HISTORY_EVENT_SELECT_EXPRESSIONS: Readonly<
  Record<keyof typeof RawHistoryEventRowSchema.shape, string>
> = {
  id: "pe.id AS id",
  track_id: "pe.track_id AS track_id",
  title: "t.title AS title",
  artist: "NULLIF(TRIM(t.artist), '') AS artist",
  album: "NULLIF(TRIM(t.album), '') AS album",
  played_at: "pe.played_at AS played_at",
  listened_seconds: "pe.listened_seconds AS listened_seconds",
  completed: "pe.completed AS completed",
};

const MATCHED_DELETE_SELECT_EXPRESSIONS: Readonly<
  Record<keyof typeof RawMatchedDeleteRowSchema.shape, string>
> = {
  id: "pe.id AS id",
  track_id: "pe.track_id AS track_id",
  played_at: "pe.played_at AS played_at",
  listened_seconds: "pe.listened_seconds AS listened_seconds",
  completed: "pe.completed AS completed",
  duration_seconds: "t.duration_seconds AS duration_seconds",
};

const HISTORY_DAY_SELECT_SQL = Object.values(HISTORY_DAY_SELECT_EXPRESSIONS).join(", ");
const HISTORY_EVENT_SELECT_SQL = Object.values(HISTORY_EVENT_SELECT_EXPRESSIONS).join(", ");
const MATCHED_DELETE_SELECT_SQL = Object.values(MATCHED_DELETE_SELECT_EXPRESSIONS).join(", ");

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

function secondsToTenthsOfMinutes(seconds: number): number {
  return Math.round((seconds / 60) * 10) / 10;
}

function getNextUtcDay(day: string): string {
  const parts = day.split("-");
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const dayNum = Number(parts[2]);
  return new Date(Date.UTC(year, month - 1, dayNum + 1)).toISOString().slice(0, 10);
}

function normalizeNullableString(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function listPlayHistoryDays(
  rawClient: DatabaseSync,
  profileId?: string,
  limit?: number,
): readonly RecapHistoryDaySummary[] {
  const validProfileId = resolveProfileId(profileId);
  const validLimit =
    limit !== undefined
      ? parseOrThrow(LimitSchema, limit, "Invalid Recap history days limit")
      : DEFAULT_RECAP_HISTORY_DAYS_LIMIT;

  const rawRows = rawClient
    .prepare(
      `WITH hourly AS (
         SELECT
           SUBSTR(pe.played_at, 1, 10) AS day,
           SUBSTR(pe.played_at, 1, 13) AS hour_bucket,
           COALESCE(SUM(pe.listened_seconds), 0) AS hour_seconds
         FROM play_events pe
         INNER JOIN tracks t ON t.id = pe.track_id
         WHERE pe.profile_id = ?
         GROUP BY day, hour_bucket
       ),
       daily_peak AS (
         SELECT
           day,
           MAX(hour_seconds) AS max_hour_seconds
         FROM hourly
         GROUP BY day
       ),
       daily_totals AS (
         SELECT
           SUBSTR(pe.played_at, 1, 10) AS day,
           COUNT(*) AS play_count,
           COALESCE(SUM(pe.listened_seconds), 0) AS total_seconds
         FROM play_events pe
         INNER JOIN tracks t ON t.id = pe.track_id
         WHERE pe.profile_id = ?
         GROUP BY day
       ),
       daily_artists AS (
         SELECT
           SUBSTR(pe.played_at, 1, 10) AS day,
           NULLIF(TRIM(t.artist), '') AS artist,
           ROW_NUMBER() OVER (
             PARTITION BY SUBSTR(pe.played_at, 1, 10)
             ORDER BY COALESCE(SUM(pe.listened_seconds), 0) DESC, NULLIF(TRIM(t.artist), '') COLLATE NOCASE ASC
           ) AS rn
         FROM play_events pe
         INNER JOIN tracks t ON t.id = pe.track_id
         WHERE pe.profile_id = ?
           AND t.artist IS NOT NULL
           AND TRIM(t.artist) != ''
         GROUP BY day, artist
       )
       SELECT ${HISTORY_DAY_SELECT_SQL}
       FROM daily_totals dt
       LEFT JOIN daily_peak dp ON dp.day = dt.day
       LEFT JOIN daily_artists da ON da.day = dt.day AND da.rn = 1
       ORDER BY dt.day DESC
       LIMIT ?`,
    )
    .all(validProfileId, validProfileId, validProfileId, validLimit);

  return rawRows.map((raw) => {
    const row = parseOrThrow(RawHistoryDayRowSchema, raw, "Corrupt RecapHistoryDaySummary row");
    const maxHourlyMinutes = secondsToTenthsOfMinutes(row.max_hour_seconds);
    return {
      day: row.day,
      playCount: row.play_count,
      totalSeconds: roundSeconds(row.total_seconds),
      topArtist: row.top_artist,
      maxHourlyMinutes,
      hasConcurrentOverlap: maxHourlyMinutes > RECAP_HISTORY_OVERLAP_MINUTES_THRESHOLD,
    };
  });
}

export function listPlayHistoryEventsForDay(
  rawClient: DatabaseSync,
  profileId: string | undefined,
  day: string,
): readonly RecapHistoryEvent[] {
  const validProfileId = resolveProfileId(profileId);
  const validDay = parseOrThrow(RecapHistoryDateSchema, day, "Invalid Recap history day");
  const nextDay = getNextUtcDay(validDay);

  const rawRows = rawClient
    .prepare(
      `SELECT ${HISTORY_EVENT_SELECT_SQL}
       FROM play_events pe
       INNER JOIN tracks t ON t.id = pe.track_id
       WHERE pe.profile_id = ?
         AND pe.played_at >= ?
         AND pe.played_at < ?
         AND SUBSTR(pe.played_at, 1, 10) = ?
       ORDER BY pe.played_at ASC, pe.id ASC`,
    )
    .all(validProfileId, validDay, nextDay, validDay);

  return rawRows.map((raw) => {
    const row = parseOrThrow(RawHistoryEventRowSchema, raw, "Corrupt RecapHistoryEvent row");
    const trimmedTitle = row.title.trim();
    return {
      id: row.id,
      trackId: row.track_id,
      title: trimmedTitle.length > 0 ? trimmedTitle : "Untitled Track",
      artist: normalizeNullableString(row.artist),
      album: normalizeNullableString(row.album),
      playedAt: row.played_at,
      listenedSeconds: roundSeconds(row.listened_seconds),
      completed: row.completed === 1,
    };
  });
}

export function deletePlayHistory(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
  profileId: string | undefined,
  input: DeleteRecapHistoryInput,
): DeleteRecapHistoryResult {
  const validProfileId = resolveProfileId(profileId);
  const parsed = parseOrThrow(
    DeleteRecapHistoryInputSchema,
    input,
    "Invalid DeleteRecapHistory input",
  );
  const nowIso = new Date().toISOString();

  return db.transaction(() => {
    const matchedRows: z.infer<typeof RawMatchedDeleteRowSchema>[] = [];

    if (parsed.mode === "events") {
      const uniqueIds = Array.from(new Set(parsed.eventIds));
      for (let start = 0; start < uniqueIds.length; start += SQLITE_DELETE_CHUNK_SIZE) {
        const chunk = uniqueIds.slice(start, start + SQLITE_DELETE_CHUNK_SIZE);
        const placeholders = chunk.map(() => "?").join(", ");
        const rows = rawClient
          .prepare(
            `SELECT ${MATCHED_DELETE_SELECT_SQL}
             FROM play_events pe
             INNER JOIN tracks t ON t.id = pe.track_id
             WHERE pe.profile_id = ? AND pe.id IN (${placeholders})`,
          )
          .all(validProfileId, ...chunk);
        for (const raw of rows) {
          matchedRows.push(
            parseOrThrow(RawMatchedDeleteRowSchema, raw, "Corrupt PlayEvent deletion row"),
          );
        }
      }
    } else {
      const nextDay = getNextUtcDay(parsed.day);
      const whereClauses: string[] = [
        "pe.profile_id = ?",
        "pe.played_at >= ?",
        "pe.played_at < ?",
        "SUBSTR(pe.played_at, 1, 10) = ?",
      ];
      const params: SQLInputValue[] = [validProfileId, parsed.day, nextDay, parsed.day];
      if (parsed.artist !== undefined) {
        whereClauses.push("TRIM(t.artist) = ?");
        params.push(parsed.artist);
      }

      const rows = rawClient
        .prepare(
          `SELECT ${MATCHED_DELETE_SELECT_SQL}
           FROM play_events pe
           INNER JOIN tracks t ON t.id = pe.track_id
           WHERE ${whereClauses.join(" AND ")}`,
        )
        .all(...params);
      for (const raw of rows) {
        matchedRows.push(
          parseOrThrow(RawMatchedDeleteRowSchema, raw, "Corrupt PlayEvent deletion row"),
        );
      }
    }

    if (matchedRows.length === 0) {
      return {
        deletedCount: 0,
        affectedTrackIds: [],
      };
    }

    const matchedIds = matchedRows.map((row) => row.id);
    for (let start = 0; start < matchedIds.length; start += SQLITE_DELETE_CHUNK_SIZE) {
      const chunk = matchedIds.slice(start, start + SQLITE_DELETE_CHUNK_SIZE);
      const placeholders = chunk.map(() => "?").join(", ");
      rawClient
        .prepare(`DELETE FROM play_events WHERE profile_id = ? AND id IN (${placeholders})`)
        .run(validProfileId, ...chunk);
    }

    const affectedByTrack = new Map<
      string,
      { deletedQualifiedCount: number; maxDeletedQualifiedPlayedAt: string | null }
    >();
    for (const row of matchedRows) {
      const existing = affectedByTrack.get(row.track_id) ?? {
        deletedQualifiedCount: 0,
        maxDeletedQualifiedPlayedAt: null,
      };
      if (shouldCountAsTrackPlay(row.listened_seconds, row.duration_seconds, row.completed === 1)) {
        existing.deletedQualifiedCount += 1;
        if (
          existing.maxDeletedQualifiedPlayedAt === null ||
          row.played_at > existing.maxDeletedQualifiedPlayedAt
        ) {
          existing.maxDeletedQualifiedPlayedAt = row.played_at;
        }
      }
      affectedByTrack.set(row.track_id, existing);
    }

    if (validProfileId === DEFAULT_PROFILE_ID) {
      const remainingStatsStmt = rawClient.prepare(
        `SELECT
           COALESCE(SUM(
             CASE
               WHEN pe.completed = 1
                 OR pe.listened_seconds >= ?
                 OR (t.duration_seconds > 0 AND pe.listened_seconds >= t.duration_seconds * ?)
               THEN 1
               ELSE 0
             END
           ), 0) AS remaining_play_count,
           MAX(
             CASE
               WHEN pe.completed = 1
                 OR pe.listened_seconds >= ?
                 OR (t.duration_seconds > 0 AND pe.listened_seconds >= t.duration_seconds * ?)
               THEN pe.played_at
               ELSE NULL
             END
           ) AS remaining_last_played_at
         FROM play_events pe
         INNER JOIN tracks t ON t.id = pe.track_id
         WHERE pe.profile_id = ? AND pe.track_id = ?`,
      );

      for (const [trackId, stats] of affectedByTrack.entries()) {
        if (stats.deletedQualifiedCount === 0) {
          continue;
        }

        const trackRow = db
          .select({
            playCount: tracksTable.playCount,
            lastPlayedAt: tracksTable.lastPlayedAt,
          })
          .from(tracksTable)
          .where(eq(tracksTable.id, trackId))
          .get();

        if (!trackRow) {
          continue;
        }

        const rawRemaining = remainingStatsStmt.get(
          PLAY_EVENT_COUNT_MIN_SECONDS,
          PLAY_EVENT_COUNT_MIN_RATIO,
          PLAY_EVENT_COUNT_MIN_SECONDS,
          PLAY_EVENT_COUNT_MIN_RATIO,
          DEFAULT_PROFILE_ID,
          trackId,
        );
        const remaining = parseOrThrow(
          RawRemainingTrackStatsRowSchema,
          rawRemaining,
          "Corrupt remaining track play stats",
        );

        const nextPlayCount = Math.max(
          remaining.remaining_play_count,
          Math.max(0, trackRow.playCount - stats.deletedQualifiedCount),
        );

        let nextLastPlayedAt: string | null;
        if (trackRow.lastPlayedAt === null) {
          nextLastPlayedAt = remaining.remaining_last_played_at;
        } else if (
          stats.maxDeletedQualifiedPlayedAt !== null &&
          stats.maxDeletedQualifiedPlayedAt >= trackRow.lastPlayedAt
        ) {
          nextLastPlayedAt = remaining.remaining_last_played_at;
        } else if (
          remaining.remaining_last_played_at !== null &&
          remaining.remaining_last_played_at > trackRow.lastPlayedAt
        ) {
          nextLastPlayedAt = remaining.remaining_last_played_at;
        } else {
          nextLastPlayedAt = trackRow.lastPlayedAt;
        }

        db.update(tracksTable)
          .set({
            playCount: nextPlayCount,
            lastPlayedAt: nextLastPlayedAt,
            updatedAt: nowIso,
          })
          .where(eq(tracksTable.id, trackId))
          .run();
      }
    }

    return {
      deletedCount: matchedRows.length,
      affectedTrackIds: Array.from(affectedByTrack.keys()).sort(),
    };
  });
}
