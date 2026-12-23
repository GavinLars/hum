import { z } from "zod";
import { type Track, TrackSchema } from "./entities.js";
import { type VibeId, VibeIdSchema } from "./vibe-id.js";

export const DJ_CHAPTER_KINDS = [
  "heavy_rotation",
  "time_of_day_vibe",
  "rediscover_liked",
  "energy_lift",
  "artist_spotlight",
  "genre_deep_dive",
  "fresh_additions",
] as const;

export const DjChapterKindSchema = z.enum(DJ_CHAPTER_KINDS);
export type DjChapterKind = z.infer<typeof DjChapterKindSchema>;

export const DJ_FEEDBACK_EVENTS = ["completed", "early_skip", "pivot_set"] as const;
export const DjFeedbackEventSchema = z.enum(DJ_FEEDBACK_EVENTS);
export type DjFeedbackEvent = z.infer<typeof DjFeedbackEventSchema>;

export const DJ_EARLY_SKIP_MAX_SECONDS = 30;
export const MIN_DJ_SET_TRACK_COUNT = 3;
export const DEFAULT_DJ_SET_TRACK_COUNT = 4;
export const MAX_DJ_SET_TRACK_COUNT = 5;
export const MAX_DJ_RECENT_TRACK_IDS = 120;
export const MAX_DJ_RECENT_CHAPTER_KINDS = 12;

export interface DjSet {
  readonly setId: string;
  readonly kind: DjChapterKind;
  readonly headline: string;
  readonly subtitle: string;
  readonly vibeSlug?: VibeId | undefined;
  readonly trackIds: readonly string[];
}

export const DjSetSchema: z.ZodType<DjSet> = z.strictObject({
  setId: z.string().trim().min(1).max(120),
  kind: DjChapterKindSchema,
  headline: z.string().trim().min(1).max(120),
  subtitle: z.string().trim().min(1).max(200),
  vibeSlug: VibeIdSchema.optional(),
  trackIds: z.array(z.string().trim().min(1).max(200)).max(MAX_DJ_SET_TRACK_COUNT),
});

export interface DjNextSetRequest {
  readonly localHour?: number | undefined;
  readonly recentTrackIds?: readonly string[] | undefined;
  readonly recentChapterKinds?: readonly DjChapterKind[] | undefined;
  readonly pivotRequested?: boolean | undefined;
  readonly previousChapterKind?: DjChapterKind | undefined;
  readonly previousVibeSlug?: VibeId | undefined;
  readonly anchorTrackId?: string | undefined;
}

export const DjNextSetRequestSchema: z.ZodType<DjNextSetRequest> = z.strictObject({
  localHour: z.int().min(0).max(23).optional(),
  recentTrackIds: z
    .array(z.string().trim().min(1).max(200))
    .max(MAX_DJ_RECENT_TRACK_IDS)
    .optional(),
  recentChapterKinds: z.array(DjChapterKindSchema).max(MAX_DJ_RECENT_CHAPTER_KINDS).optional(),
  pivotRequested: z.boolean().optional(),
  previousChapterKind: DjChapterKindSchema.optional(),
  previousVibeSlug: VibeIdSchema.optional(),
  anchorTrackId: z.string().trim().min(1).max(200).optional(),
});

export interface DjNextSetResponse {
  readonly set: DjSet;
  readonly tracks: readonly Track[];
}

export const DjNextSetResponseSchema: z.ZodType<DjNextSetResponse> = z.strictObject({
  set: DjSetSchema,
  tracks: z.array(TrackSchema),
});

export interface DjFeedbackInput {
  readonly chapterKind: DjChapterKind;
  readonly event: DjFeedbackEvent;
  readonly vibeSlug?: VibeId | null | undefined;
  readonly artist?: string | null | undefined;
  readonly genre?: string | null | undefined;
  readonly trackId?: string | null | undefined;
}

export const DjFeedbackInputSchema: z.ZodType<DjFeedbackInput> = z.strictObject({
  chapterKind: DjChapterKindSchema,
  event: DjFeedbackEventSchema,
  vibeSlug: VibeIdSchema.nullable().optional(),
  artist: z.string().trim().max(200).nullable().optional(),
  genre: z.string().trim().max(120).nullable().optional(),
  trackId: z.string().trim().min(1).max(200).nullable().optional(),
});

export interface DjFeedbackRecord {
  readonly id: string;
  readonly profileId: string;
  readonly chapterKind: DjChapterKind;
  readonly vibeSlug: VibeId | null;
  readonly artist: string | null;
  readonly genre: string | null;
  readonly trackId: string | null;
  readonly event: DjFeedbackEvent;
  readonly createdAt: string;
}

export const DjFeedbackRecordSchema: z.ZodType<DjFeedbackRecord> = z.strictObject({
  id: z.string().trim().min(1).max(120),
  profileId: z.string().trim().min(1).max(120),
  chapterKind: DjChapterKindSchema,
  vibeSlug: VibeIdSchema.nullable(),
  artist: z.string().nullable(),
  genre: z.string().nullable(),
  trackId: z.string().nullable(),
  event: DjFeedbackEventSchema,
  createdAt: z.string().trim().min(1),
});

export interface DjFeedbackResponse {
  readonly feedback: DjFeedbackRecord;
}

export const DjFeedbackResponseSchema: z.ZodType<DjFeedbackResponse> = z.strictObject({
  feedback: DjFeedbackRecordSchema,
});

export type DjTimeOfDaySlot = "morning" | "midday" | "evening" | "late-night";

export interface DjTimeOfDayProfile {
  readonly slot: DjTimeOfDaySlot;
  readonly label: string;
  readonly preferredVibes: readonly VibeId[];
  readonly targetEnergy: number;
  readonly targetValence: number;
}

/**
 * Maps a local 24-hour clock hour (`0–23`) into a canonical `hum` DJ listening window
 * with preferred `Vibe` slugs and target acoustic energy/valence.
 */
export function resolveDjTimeOfDayProfile(localHour: number): DjTimeOfDayProfile {
  const normalizedHour = ((Math.trunc(localHour) % 24) + 24) % 24;
  if (normalizedHour >= 5 && normalizedHour <= 11) {
    return {
      slot: "morning",
      label: "Morning Momentum",
      preferredVibes: ["car", "chill", "focus"],
      targetEnergy: 0.58,
      targetValence: 0.62,
    };
  }
  if (normalizedHour >= 12 && normalizedHour <= 16) {
    return {
      slot: "midday",
      label: "Midday Flow",
      preferredVibes: ["focus", "car", "hype"],
      targetEnergy: 0.66,
      targetValence: 0.56,
    };
  }
  if (normalizedHour >= 17 && normalizedHour <= 20) {
    return {
      slot: "evening",
      label: "Evening Groove",
      preferredVibes: ["car", "hype", "chill", "gym"],
      targetEnergy: 0.64,
      targetValence: 0.54,
    };
  }
  return {
    slot: "late-night",
    label: "Late-Night Chill Flow",
    preferredVibes: ["late-night", "chill", "flight"],
    targetEnergy: 0.36,
    targetValence: 0.42,
  };
}
