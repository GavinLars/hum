import { z } from "zod";
import { ArtworkHashSchema, type Track, TrackSchema } from "./entities.js";

const IsoDateTimeSchema = z.iso.datetime({ offset: true });
const NonEmptyStringSchema = z.string().trim().min(1);
const IsoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD");

/** Maximum listened seconds accepted in a single PlayEvent (24 hours). */
export const MAX_PLAY_EVENT_SECONDS = 86_400;

/** Default maximum single-play listening multiplier relative to track duration on the client. */
export const PLAY_EVENT_CLIENT_MAX_DURATION_MULTIPLIER = 2;

/** Server-side single-play listening multiplier relative to track duration. */
export const PLAY_EVENT_SERVER_MAX_DURATION_MULTIPLIER = 4;

/** Minimum grace seconds above track duration allowed when clamping short tracks. */
export const PLAY_EVENT_MIN_OVERRUN_GRACE_SECONDS = 30;

/** Minimum listened seconds for a PlayEvent to increment Track.playCount regardless of track length. */
export const PLAY_EVENT_COUNT_MIN_SECONDS = 30;

/** Minimum fraction of Track.durationSeconds for a PlayEvent to increment Track.playCount. */
export const PLAY_EVENT_COUNT_MIN_RATIO = 0.5;

/** Minimum accumulated listening seconds before the web client flushes a non-completed PlayEvent. */
export const PLAY_EVENT_MIN_FLUSH_SECONDS = 1;

/**
 * Selectable date windows for ListeningRecap queries.
 */
export const RecapRangeSchema = z.enum(["7d", "30d", "year", "all"]);
export type RecapRange = z.infer<typeof RecapRangeSchema>;

/**
 * Timestamped listening record stored in SQLite to power artist play-time totals and Recap stats.
 */
export interface PlayEvent {
  readonly id: string;
  readonly trackId: string;
  readonly playedAt: string;
  readonly listenedSeconds: number;
  readonly completed: boolean;
}

export const PlayEventSchema: z.ZodType<PlayEvent> = z.strictObject({
  id: NonEmptyStringSchema,
  trackId: NonEmptyStringSchema,
  playedAt: IsoDateTimeSchema,
  listenedSeconds: z.number().finite().positive().max(MAX_PLAY_EVENT_SECONDS),
  completed: z.boolean(),
});

/**
 * Client/API payload for recording a listening session PlayEvent against a Track.
 */
export interface RecordPlayEventInput {
  readonly listenedSeconds: number;
  readonly completed?: boolean | undefined;
  readonly playedAt?: string | undefined;
}

export const RecordPlayEventInputSchema: z.ZodType<RecordPlayEventInput> = z.strictObject({
  listenedSeconds: z.number().finite().positive().max(MAX_PLAY_EVENT_SECONDS),
  completed: z.boolean().optional(),
  playedAt: IsoDateTimeSchema.optional(),
});

/**
 * Top Artist entry ranked by total listening time within a RecapRange.
 */
export interface RecapTopArtist {
  readonly artist: string;
  readonly totalListenedSeconds: number;
  readonly playCount: number;
  readonly artworkHash: string | null;
}

export const RecapTopArtistSchema: z.ZodType<RecapTopArtist> = z.strictObject({
  artist: NonEmptyStringSchema.max(500),
  totalListenedSeconds: z.number().finite().nonnegative(),
  playCount: z.int().nonnegative(),
  artworkHash: ArtworkHashSchema.nullable(),
});

/**
 * Top Track entry ranked by play count and total listening time within a RecapRange.
 */
export interface RecapTopTrack {
  readonly track: Track;
  readonly playCount: number;
  readonly totalListenedSeconds: number;
}

export const RecapTopTrackSchema: z.ZodType<RecapTopTrack> = z.strictObject({
  track: TrackSchema,
  playCount: z.int().nonnegative(),
  totalListenedSeconds: z.number().finite().nonnegative(),
});

/**
 * Top Album entry ranked by total listening time within a RecapRange.
 */
export interface RecapTopAlbum {
  readonly album: string;
  readonly artist: string | null;
  readonly totalListenedSeconds: number;
  readonly playCount: number;
  readonly artworkHash: string | null;
}

export const RecapTopAlbumSchema: z.ZodType<RecapTopAlbum> = z.strictObject({
  album: NonEmptyStringSchema.max(500),
  artist: NonEmptyStringSchema.max(500).nullable(),
  totalListenedSeconds: z.number().finite().nonnegative(),
  playCount: z.int().nonnegative(),
  artworkHash: ArtworkHashSchema.nullable(),
});

/**
 * Daily listening activity bucket (UTC calendar date) for the selected RecapRange.
 */
export interface RecapDailyActivity {
  readonly date: string;
  readonly listenedSeconds: number;
  readonly listenedMinutes: number;
  readonly playCount: number;
}

export const RecapDailyActivitySchema: z.ZodType<RecapDailyActivity> = z.strictObject({
  date: IsoDateSchema,
  listenedSeconds: z.number().finite().nonnegative(),
  listenedMinutes: z.number().finite().nonnegative(),
  playCount: z.int().nonnegative(),
});

/**
 * Aggregated "hum Recap" summary computed from PlayEvents in SQLite.
 */
export interface ListeningRecap {
  readonly range: RecapRange;
  readonly from: string | null;
  readonly to: string;
  readonly totalListenedSeconds: number;
  readonly totalPlays: number;
  readonly uniqueTracksPlayed: number;
  readonly uniqueArtistsPlayed: number;
  readonly topArtists: readonly RecapTopArtist[];
  readonly topTracks: readonly RecapTopTrack[];
  readonly topAlbums: readonly RecapTopAlbum[];
  readonly dailyActivity: readonly RecapDailyActivity[];
}

export const ListeningRecapSchema: z.ZodType<ListeningRecap> = z.strictObject({
  range: RecapRangeSchema,
  from: IsoDateTimeSchema.nullable(),
  to: IsoDateTimeSchema,
  totalListenedSeconds: z.number().finite().nonnegative(),
  totalPlays: z.int().nonnegative(),
  uniqueTracksPlayed: z.int().nonnegative(),
  uniqueArtistsPlayed: z.int().nonnegative(),
  topArtists: z.array(RecapTopArtistSchema),
  topTracks: z.array(RecapTopTrackSchema),
  topAlbums: z.array(RecapTopAlbumSchema),
  dailyActivity: z.array(RecapDailyActivitySchema),
});

export interface RecapRangeBounds {
  readonly from: string | null;
  readonly to: string;
}

/**
 * Determines whether a listening session meets the threshold to increment `tracks.play_count`
 * (completed playback, >= 30 seconds listened, or >= 50% of the track's duration).
 */
export function shouldCountAsTrackPlay(
  listenedSeconds: number,
  trackDurationSeconds: number,
  completed: boolean,
): boolean {
  if (!Number.isFinite(listenedSeconds) || listenedSeconds <= 0) {
    return false;
  }
  if (completed) {
    return true;
  }
  if (listenedSeconds >= PLAY_EVENT_COUNT_MIN_SECONDS) {
    return true;
  }
  if (
    Number.isFinite(trackDurationSeconds) &&
    trackDurationSeconds > 0 &&
    listenedSeconds >= trackDurationSeconds * PLAY_EVENT_COUNT_MIN_RATIO
  ) {
    return true;
  }
  return false;
}

const MS_PER_DAY = 86_400_000;

export interface ClampPlayEventSecondsOptions {
  readonly maxDurationMultiplier?: number | undefined;
  readonly minOverrunGraceSeconds?: number | undefined;
}

/**
 * Clamps a single PlayEvent's `listenedSeconds` to `MAX_PLAY_EVENT_SECONDS` and,
 * when `trackDurationSeconds > 0`, to track duration + reasonable repeat/scrub bounds.
 */
export function clampPlayEventListenedSeconds(
  listenedSeconds: number,
  trackDurationSeconds: number,
  options?: ClampPlayEventSecondsOptions,
): number {
  if (!Number.isFinite(listenedSeconds) || listenedSeconds <= 0) {
    return 0;
  }
  const cappedGlobal = Math.min(listenedSeconds, MAX_PLAY_EVENT_SECONDS);
  if (!Number.isFinite(trackDurationSeconds) || trackDurationSeconds <= 0) {
    return cappedGlobal;
  }
  const multiplier = options?.maxDurationMultiplier ?? PLAY_EVENT_CLIENT_MAX_DURATION_MULTIPLIER;
  const graceSeconds = options?.minOverrunGraceSeconds ?? PLAY_EVENT_MIN_OVERRUN_GRACE_SECONDS;
  const trackCap = Math.min(
    MAX_PLAY_EVENT_SECONDS,
    Math.max(trackDurationSeconds * multiplier, trackDurationSeconds + graceSeconds),
  );
  return Math.min(cappedGlobal, trackCap);
}

export interface RecapDailyAverage {
  readonly periodDays: number;
  readonly activeDays: number;
  readonly periodAverageSeconds: number;
  readonly activeDayAverageSeconds: number;
}

function parseIsoUtcDayMs(isoDate: string): number | null {
  const parts = isoDate.slice(0, 10).split("-");
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return null;
  }
  return Date.UTC(year, month - 1, day);
}

/**
 * Computes unambiguous daily average stats for a `ListeningRecap`:
 * - `periodAverageSeconds`: total listening time divided by the full selected period's calendar days
 *   (`7` for `7d`, `30` for `30d`, elapsed UTC calendar days YTD for `year`, or span from first active
 *   day through `recap.to` for `all`).
 * - `activeDayAverageSeconds`: total listening time divided by days with > 0s listened.
 */
export function computeRecapDailyAverage(
  recap: Pick<ListeningRecap, "range" | "from" | "to" | "totalListenedSeconds" | "dailyActivity">,
): RecapDailyAverage {
  const activeEntries = recap.dailyActivity.filter((day) => day.listenedSeconds > 0);
  const activeDays = activeEntries.length;
  const totalSeconds =
    Number.isFinite(recap.totalListenedSeconds) && recap.totalListenedSeconds > 0
      ? recap.totalListenedSeconds
      : 0;

  let periodDays = 0;
  const toDayMs = parseIsoUtcDayMs(recap.to);

  switch (recap.range) {
    case "7d":
      periodDays = 7;
      break;
    case "30d":
      periodDays = 30;
      break;
    case "year": {
      const toDate = new Date(recap.to);
      if (toDayMs !== null && Number.isFinite(toDate.getTime())) {
        const yearStartMs = Date.UTC(toDate.getUTCFullYear(), 0, 1);
        periodDays = Math.max(1, Math.floor((toDayMs - yearStartMs) / MS_PER_DAY) + 1);
      } else {
        periodDays = Math.max(1, activeDays);
      }
      break;
    }
    case "all": {
      const earliestDate = activeEntries[0]?.date ?? recap.dailyActivity[0]?.date ?? null;
      const startDayMs = earliestDate !== null ? parseIsoUtcDayMs(earliestDate) : null;
      if (startDayMs !== null && toDayMs !== null && toDayMs >= startDayMs) {
        periodDays = Math.max(1, Math.floor((toDayMs - startDayMs) / MS_PER_DAY) + 1);
      } else if (totalSeconds > 0) {
        periodDays = Math.max(1, activeDays);
      } else {
        periodDays = 0;
      }
      break;
    }
  }

  return {
    periodDays,
    activeDays,
    periodAverageSeconds: periodDays > 0 ? totalSeconds / periodDays : 0,
    activeDayAverageSeconds: activeDays > 0 ? totalSeconds / activeDays : 0,
  };
}

/**
 * Computes canonical UTC ISO-8601 date bounds for a RecapRange.
 */
export function computeRecapRangeBounds(
  range: RecapRange,
  nowDate: Date = new Date(),
): RecapRangeBounds {
  const to = nowDate.toISOString();
  switch (range) {
    case "all":
      return { from: null, to };
    case "7d":
      return {
        from: new Date(nowDate.getTime() - 7 * MS_PER_DAY).toISOString(),
        to,
      };
    case "30d":
      return {
        from: new Date(nowDate.getTime() - 30 * MS_PER_DAY).toISOString(),
        to,
      };
    case "year":
      return {
        from: new Date(Date.UTC(nowDate.getUTCFullYear(), 0, 1, 0, 0, 0, 0)).toISOString(),
        to,
      };
  }
}
