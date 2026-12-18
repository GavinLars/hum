import { z } from "zod";
import { ArtworkHashSchema, type Track, TrackSchema } from "./entities.js";

const IsoDateTimeSchema = z.iso.datetime({ offset: true });
const NonEmptyStringSchema = z.string().trim().min(1);
const IsoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD");

/** Maximum listened seconds accepted in a single PlayEvent (24 hours). */
export const MAX_PLAY_EVENT_SECONDS = 86_400;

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
