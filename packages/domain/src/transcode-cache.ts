import { z } from "zod";

const IsoDateTimeSchema = z.iso.datetime({ offset: true });

/**
 * Lifecycle state of the admin-triggered full-library TranscodeCache pre-warmer.
 */
export const TranscodePrewarmStateSchema = z.enum(["idle", "running", "completed", "cancelled"]);
export type TranscodePrewarmState = z.infer<typeof TranscodePrewarmStateSchema>;

/**
 * Target transcoded AudioQualityTier supported by the background TranscodeCache pre-warmer.
 */
export const TranscodePrewarmQualitySchema = z.enum(["high", "compact"]);
export type TranscodePrewarmQuality = z.infer<typeof TranscodePrewarmQualitySchema>;

export const StartTranscodePrewarmInputSchema = z.strictObject({
  quality: TranscodePrewarmQualitySchema.optional(),
});
export type StartTranscodePrewarmInput = z.infer<typeof StartTranscodePrewarmInputSchema>;

export const TranscodePrewarmStatusSchema = z.strictObject({
  state: TranscodePrewarmStateSchema,
  qualityTier: TranscodePrewarmQualitySchema,
  totalTracks: z.int().nonnegative(),
  cachedTracks: z.int().nonnegative(),
  remainingTracks: z.int().nonnegative(),
  processedInBatch: z.int().nonnegative(),
  failedInBatch: z.int().nonnegative(),
  cacheSizeBytes: z.int().nonnegative(),
  maxCacheBytes: z.int().positive(),
  startedAt: IsoDateTimeSchema.nullable(),
  finishedAt: IsoDateTimeSchema.nullable(),
});
export type TranscodePrewarmStatus = z.infer<typeof TranscodePrewarmStatusSchema>;
