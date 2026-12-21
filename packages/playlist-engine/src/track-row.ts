import {
  ArtworkHashSchema,
  CleanVariantKindSchema,
  ContentRatingSchema,
  ContentRatingSourceSchema,
  PreferenceSchema,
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

export const RawTrackGenreRowSchema = z.strictObject({
  track_id: z.string(),
  genre: z.string(),
});

export const RawTrackTagRowSchema = z.strictObject({
  track_id: z.string(),
  tag_name: z.string(),
});

export const RawTrackCleanVariantRowSchema = z.strictObject({
  track_id: z.string(),
  kind: CleanVariantKindSchema,
});
