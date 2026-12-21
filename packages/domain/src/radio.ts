import { z } from "zod";
import { type Track, TrackSchema } from "./entities.js";

export const DEFAULT_RADIO_LIMIT = 30;
export const MIN_RADIO_LIMIT = 1;
export const MAX_RADIO_LIMIT = 60;
export const MAX_RADIO_EXCLUDE_IDS = 200;

export const RadioModeSchema = z.enum(["familiar", "balanced", "adventurous"]);
export type RadioMode = z.infer<typeof RadioModeSchema>;

/**
 * Canonical `RadioSeed` discriminated union (see docs/glossary.md):
 * seeds an owned-library Radio or Autoplay continuation queue from a Track, artist, or album.
 */
export const RadioSeedSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("track"),
    trackId: z.string().trim().min(1).max(200),
  }),
  z.strictObject({
    kind: z.literal("artist"),
    artist: z.string().trim().min(1).max(300),
  }),
  z.strictObject({
    kind: z.literal("album"),
    album: z.string().trim().min(1).max(300),
    albumArtist: z.string().trim().min(1).max(300).optional(),
  }),
]);

export type RadioSeed = z.infer<typeof RadioSeedSchema>;

export const RadioRequestSchema = z.strictObject({
  seed: RadioSeedSchema,
  excludeTrackIds: z.array(z.string().trim().min(1).max(200)).max(MAX_RADIO_EXCLUDE_IDS).optional(),
  limit: z.int().min(MIN_RADIO_LIMIT).max(MAX_RADIO_LIMIT).optional(),
  mode: RadioModeSchema.optional(),
});

export type RadioRequest = z.infer<typeof RadioRequestSchema>;

export interface RadioResponse {
  readonly tracks: readonly Track[];
  readonly reason: string;
  readonly seed: RadioSeed;
  readonly mode: RadioMode;
}

export const RadioResponseSchema: z.ZodType<RadioResponse> = z.strictObject({
  tracks: z.array(TrackSchema),
  reason: z.string().trim().min(1).max(300),
  seed: RadioSeedSchema,
  mode: RadioModeSchema,
});
