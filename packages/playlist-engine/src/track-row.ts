import {
  ArtworkHashSchema,
  CleanVariantKindSchema,
  ContentRatingSchema,
  ContentRatingSourceSchema,
  DEFAULT_PROFILE_ID,
  PLAY_EVENT_COUNT_MIN_RATIO,
  PLAY_EVENT_COUNT_MIN_SECONDS,
  PreferenceSchema,
  TrackTagSourceSchema,
} from "@hum/domain";
import { z } from "zod";

export const RawTrackRowSchema = z.strictObject({
  id: z.string(),
  library_root_id: z.string(),
  relative_path: z.string(),
  content_hash: z.string(),
  artwork_hash: ArtworkHashSchema.nullable(),
  codec: z.string(),
  bitrate_kbps: z.number().nullable(),
  duration_seconds: z.number(),
  size_bytes: z.number(),
  mtime_ms: z.number(),
  title: z.string(),
  artist: z.string().nullable(),
  album: z.string().nullable(),
  album_artist: z.string().nullable(),
  disc_number: z.number().nullable(),
  track_number: z.number().nullable(),
  year: z.number().nullable(),
  preference: PreferenceSchema,
  play_count: z.number(),
  added_at: z.string(),
  updated_at: z.string(),
  missing: z.number(),
  content_rating: ContentRatingSchema,
  content_rating_source: ContentRatingSourceSchema,
});

export type RawTrackRow = z.infer<typeof RawTrackRowSchema>;

/** Derived directly from RawTrackRowSchema so SELECT projection and row parsing cannot drift. */
export const TRACK_SELECT_COLUMNS: string = Object.keys(RawTrackRowSchema.shape)
  .map((column) => `t.${column}`)
  .join(", ");

export interface ProfilePlaylistTrackSql {
  readonly selectColumnsSql: string;
  readonly joinsSql: string;
  readonly joinParams: readonly (string | number)[];
  readonly preferenceExpr: string;
  readonly playCountExpr: string;
}

export const PLAYLIST_PROFILE_PREFERENCE_EXPR = "COALESCE(ptp.preference, 'neutral')";

export function buildPlaylistTrackSelectSql(
  profileId: string = DEFAULT_PROFILE_ID,
): ProfilePlaylistTrackSql {
  const isDefault = profileId === DEFAULT_PROFILE_ID;
  const preferenceExpr = PLAYLIST_PROFILE_PREFERENCE_EXPR;
  const playCountExpr = isDefault
    ? "MAX(t.play_count, COALESCE(ppe.play_count, 0))"
    : "COALESCE(ppe.play_count, 0)";

  const selectColumnsSql = Object.keys(RawTrackRowSchema.shape)
    .map((column) => {
      if (column === "preference") {
        return `${preferenceExpr} AS preference`;
      }
      if (column === "play_count") {
        return `${playCountExpr} AS play_count`;
      }
      return `t.${column}`;
    })
    .join(", ");

  const joinsSql = `LEFT JOIN profile_track_preferences ptp ON ptp.track_id = t.id AND ptp.profile_id = ?
    LEFT JOIN (
      SELECT
        pe.track_id AS track_id,
        COALESCE(SUM(CASE WHEN pe.completed = 1 OR pe.listened_seconds >= ? OR (pt.duration_seconds > 0 AND pe.listened_seconds >= pt.duration_seconds * ?) THEN 1 ELSE 0 END), 0) AS play_count
      FROM play_events pe
      INNER JOIN tracks pt ON pt.id = pe.track_id
      WHERE pe.profile_id = ?
      GROUP BY pe.track_id
    ) ppe ON ppe.track_id = t.id`;

  const joinParams: readonly (string | number)[] = [
    profileId,
    PLAY_EVENT_COUNT_MIN_SECONDS,
    PLAY_EVENT_COUNT_MIN_RATIO,
    profileId,
  ];

  return {
    selectColumnsSql,
    joinsSql,
    joinParams,
    preferenceExpr,
    playCountExpr,
  };
}

export const RawTrackGenreRowSchema = z.strictObject({
  track_id: z.string(),
  genre: z.string(),
});

export const RawTrackTagRowSchema = z.strictObject({
  track_id: z.string(),
  tag_name: z.string(),
  tag_source: TrackTagSourceSchema,
});

export const RawTrackCleanVariantRowSchema = z.strictObject({
  track_id: z.string(),
  kind: CleanVariantKindSchema,
});
