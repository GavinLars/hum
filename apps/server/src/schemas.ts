import { MAX_PAGE_SIZE } from "@hum/db";
import {
  AddPlaylistTracksInputSchema,
  AlbumListSortFieldSchema,
  ArtistListSortFieldSchema,
  AudioQualityTierSchema,
  CleanVariantInputSchema,
  ContentRatingSchema,
  CreatePlaylistInputSchema,
  CreateProfileInputSchema,
  DeleteProfileInputSchema,
  DeleteRecapHistoryInputSchema,
  EqBandsSchema,
  EqGainDbSchema,
  FamilyModeReviewFilterSchema,
  LibraryRootKindSchema,
  ListeningProfileNameSchema,
  MAX_ARTIST_TOP_TRACKS_LIMIT,
  MAX_CLEANUP_HISTORY_LIMIT,
  MAX_EDITORIAL_COLLECTION_LIMIT,
  MAX_HOME_SHELF_LIMIT,
  MAX_RECAP_HISTORY_DAYS_LIMIT,
  MAX_SMART_PLAYLIST_LIMIT,
  MAX_UNIVERSAL_SEARCH_LIMIT,
  MAX_UNIVERSAL_SEARCH_QUERY_LENGTH,
  PatchTrackLyricsOffsetInputSchema,
  PreferenceSchema,
  ProfilePinSchema,
  RecapHistoryDateSchema,
  RecapRangeSchema,
  RecordPlayEventInputSchema,
  ReorderPlaylistTracksInputSchema,
  RuleGroupSchema,
  SaveTrackLyricsInputSchema,
  SortDirectionSchema,
  SortOrderSchema,
  StartTranscodePrewarmInputSchema,
  StreamAudioVariantSchema,
  StreamModeSchema,
  StreamProfileSchema,
  TagNameSchema,
  TrackListSortFieldSchema,
  TranscodeFormatSchema,
  TranscodePrewarmQualitySchema,
  UpdateLibrarySettingsInputSchema,
  UpdatePlaylistInputSchema,
  UpdateProfileInputSchema,
  VibeIdSchema,
} from "@hum/domain";
import { MAX_TRANSCODE_BITRATE_KBPS, MIN_TRANSCODE_BITRATE_KBPS } from "@hum/media-streamer";
import type { Context } from "hono";
import { z } from "zod";
import { ApiError } from "./errors.js";

const NonEmptyStringSchema = z.string().trim().min(1);

const QueryBooleanSchema = z
  .enum(["true", "false"])
  .transform((value): boolean => value === "true");

const QueryFlagSchema = z
  .enum(["1", "0", "true", "false"])
  .transform((value): boolean => value === "1" || value === "true");

function createQueryIntSchema(min: number, max: number, label: string): z.ZodType<number> {
  return z
    .string()
    .regex(/^\d+$/, `${label} must be an integer`)
    .transform((value) => Number.parseInt(value, 10))
    .pipe(z.int().min(min).max(max));
}

export const CreateProfileBodySchema = CreateProfileInputSchema;
export const UpdateProfileBodySchema = UpdateProfileInputSchema;
export const DeleteProfileBodySchema = DeleteProfileInputSchema;
export const SelectProfileBodySchema = z.strictObject({
  pin: ProfilePinSchema.optional(),
});

export const CreateLibraryRootBodySchema = z.strictObject({
  name: NonEmptyStringSchema.max(200),
  path: NonEmptyStringSchema.max(2000),
  kind: LibraryRootKindSchema,
});

export const TriggerScanBodySchema = z.strictObject({
  libraryRootId: NonEmptyStringSchema.optional(),
});

export const ListScansQuerySchema = z.strictObject({
  limit: createQueryIntSchema(1, 100, "limit").optional(),
});

export const GetHomeFeedQuerySchema = z.strictObject({
  limit: createQueryIntSchema(1, MAX_HOME_SHELF_LIMIT, "limit").optional(),
  hideLiveRecordings: QueryBooleanSchema.optional(),
  familyMode: QueryBooleanSchema.optional(),
});

export const GetEditorialCollectionQuerySchema = z.strictObject({
  limit: createQueryIntSchema(1, MAX_EDITORIAL_COLLECTION_LIMIT, "limit").optional(),
  hideLiveRecordings: QueryBooleanSchema.optional(),
  familyMode: QueryBooleanSchema.optional(),
});

export const ListTracksQuerySchema = z.strictObject({
  q: z.string().max(500).optional(),
  limit: createQueryIntSchema(1, MAX_PAGE_SIZE, "limit").optional(),
  cursor: z.string().min(1).optional(),
  sortBy: TrackListSortFieldSchema.optional(),
  sortDirection: SortDirectionSchema.optional(),
  preference: PreferenceSchema.optional(),
  tag: TagNameSchema.optional(),
  genre: NonEmptyStringSchema.max(100).optional(),
  artist: NonEmptyStringSchema.max(500).optional(),
  album: NonEmptyStringSchema.max(500).optional(),
  libraryRootId: NonEmptyStringSchema.optional(),
  includeMissing: QueryBooleanSchema.optional(),
  hideLiveRecordings: QueryBooleanSchema.optional(),
  onlyHiddenLive: QueryBooleanSchema.optional(),
  familyMode: QueryBooleanSchema.optional(),
  contentRating: ContentRatingSchema.optional(),
});

export const ListAlbumsQuerySchema = z.strictObject({
  q: z.string().max(500).optional(),
  artist: NonEmptyStringSchema.max(500).optional(),
  sortBy: AlbumListSortFieldSchema.optional(),
  sortDirection: SortDirectionSchema.optional(),
  limit: createQueryIntSchema(1, MAX_PAGE_SIZE, "limit").optional(),
  cursor: z.string().min(1).optional(),
  includeMissing: QueryBooleanSchema.optional(),
  hideLiveRecordings: QueryBooleanSchema.optional(),
  familyMode: QueryBooleanSchema.optional(),
});

export const ListArtistsQuerySchema = z.strictObject({
  q: z.string().max(500).optional(),
  sortBy: ArtistListSortFieldSchema.optional(),
  sortDirection: SortDirectionSchema.optional(),
  limit: createQueryIntSchema(1, MAX_PAGE_SIZE, "limit").optional(),
  cursor: z.string().min(1).optional(),
  includeMissing: QueryBooleanSchema.optional(),
  hideLiveRecordings: QueryBooleanSchema.optional(),
  familyMode: QueryBooleanSchema.optional(),
});

export const ListGenresQuerySchema = z.strictObject({
  includeMissing: QueryBooleanSchema.optional(),
  hideLiveRecordings: QueryBooleanSchema.optional(),
  familyMode: QueryBooleanSchema.optional(),
});

export const GetArtistTopTracksQuerySchema = z.strictObject({
  artist: NonEmptyStringSchema.max(500),
  limit: createQueryIntSchema(1, MAX_ARTIST_TOP_TRACKS_LIMIT, "limit").optional(),
  refresh: QueryBooleanSchema.optional(),
  hideLiveRecordings: QueryBooleanSchema.optional(),
  familyMode: QueryBooleanSchema.optional(),
});

export const SearchTracksQuerySchema = z.strictObject({
  q: z.string().max(500).default(""),
  limit: createQueryIntSchema(1, MAX_PAGE_SIZE, "limit").optional(),
  cursor: z.string().min(1).optional(),
  preference: PreferenceSchema.optional(),
  libraryRootId: NonEmptyStringSchema.optional(),
  includeMissing: QueryBooleanSchema.optional(),
  hideLiveRecordings: QueryBooleanSchema.optional(),
  onlyHiddenLive: QueryBooleanSchema.optional(),
  familyMode: QueryBooleanSchema.optional(),
});

export const UniversalSearchQuerySchema = z.strictObject({
  q: z.string().max(MAX_UNIVERSAL_SEARCH_QUERY_LENGTH).default(""),
  limit: createQueryIntSchema(1, MAX_UNIVERSAL_SEARCH_LIMIT, "limit").optional(),
  includeMissing: QueryBooleanSchema.optional(),
  hideLiveRecordings: QueryBooleanSchema.optional(),
  familyMode: QueryBooleanSchema.optional(),
});

export const PatchLibrarySettingsBodySchema = UpdateLibrarySettingsInputSchema;

export const PatchTrackMetadataBodySchema = z
  .strictObject({
    title: NonEmptyStringSchema.max(500).optional(),
    artist: NonEmptyStringSchema.max(500).nullable().optional(),
    album: NonEmptyStringSchema.max(500).nullable().optional(),
    albumArtist: NonEmptyStringSchema.max(500).nullable().optional(),
    discNumber: z.int().positive().max(999).nullable().optional(),
    trackNumber: z.int().positive().max(9999).nullable().optional(),
    year: z.int().min(1000).max(9999).nullable().optional(),
    genres: z.array(NonEmptyStringSchema.max(100)).max(50).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one TrackMetadata field must be provided",
  });

export const SetPreferenceBodySchema = z.strictObject({
  preference: PreferenceSchema,
});

export const TagBodySchema = z.strictObject({
  name: TagNameSchema,
});

export const GetTrackLyricsQuerySchema = z.strictObject({
  refresh: QueryBooleanSchema.optional(),
});

export const GetTrackLyricsCandidatesQuerySchema = z.strictObject({
  q: z.string().trim().max(250).optional(),
});

export const PutTrackLyricsBodySchema = SaveTrackLyricsInputSchema;
export const PatchTrackLyricsOffsetBodySchema = PatchTrackLyricsOffsetInputSchema;

export const CreateSmartPlaylistBodySchema = z.strictObject({
  name: NonEmptyStringSchema.max(200),
  ruleGroup: RuleGroupSchema,
  sortOrder: SortOrderSchema,
  limit: z.int().positive().max(MAX_SMART_PLAYLIST_LIMIT).nullable(),
});

export const UpdateSmartPlaylistBodySchema = z
  .strictObject({
    name: NonEmptyStringSchema.max(200).optional(),
    ruleGroup: RuleGroupSchema.optional(),
    sortOrder: SortOrderSchema.optional(),
    limit: z.int().positive().max(MAX_SMART_PLAYLIST_LIMIT).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one SmartPlaylist field must be provided",
  });

export const EvaluateSmartPlaylistQuerySchema = z.strictObject({
  includeMissing: QueryBooleanSchema.optional(),
  hideLiveRecordings: QueryBooleanSchema.optional(),
  familyMode: QueryBooleanSchema.optional(),
});

export const PreviewSmartPlaylistBodySchema = z.strictObject({
  ruleGroup: RuleGroupSchema,
  sortOrder: SortOrderSchema,
  limit: z.int().positive().max(MAX_SMART_PLAYLIST_LIMIT).nullable(),
  includeMissing: z.boolean().optional(),
  hideLiveRecordings: z.boolean().optional(),
  familyMode: z.boolean().optional(),
  vibeId: VibeIdSchema.optional(),
});

export const FamilyModeReviewQuerySchema = z.strictObject({
  filter: FamilyModeReviewFilterSchema.optional(),
  q: z.string().max(200).optional(),
  limit: createQueryIntSchema(1, 500, "limit").optional(),
});

export const SetContentRatingBodySchema = z.strictObject({
  contentRating: ContentRatingSchema,
});

export const PutCleanVariantBodySchema = CleanVariantInputSchema;

export const CreatePlaylistBodySchema = CreatePlaylistInputSchema;
export const UpdatePlaylistBodySchema = UpdatePlaylistInputSchema;
export const AddPlaylistTracksBodySchema = AddPlaylistTracksInputSchema;
export const ReorderPlaylistTracksBodySchema = ReorderPlaylistTracksInputSchema;

export const StreamTrackQuerySchema = z.strictObject({
  profile: StreamProfileSchema.optional(),
  quality: AudioQualityTierSchema.optional(),
  ios: QueryFlagSchema.optional(),
  maxBitrateKbps: createQueryIntSchema(
    MIN_TRANSCODE_BITRATE_KBPS,
    MAX_TRANSCODE_BITRATE_KBPS,
    "maxBitrateKbps",
  ).optional(),
  format: TranscodeFormatSchema.optional(),
  variant: StreamAudioVariantSchema.optional(),
  mode: StreamModeSchema.optional(),
});

export const StartTranscodePrewarmBodySchema = StartTranscodePrewarmInputSchema;

export const GetTranscodePrewarmStatusQuerySchema = z.strictObject({
  quality: TranscodePrewarmQualitySchema.optional(),
});

export const CreateListeningProfileBodySchema = z.strictObject({
  name: ListeningProfileNameSchema,
  bands: EqBandsSchema,
  preampDb: EqGainDbSchema,
});

export const UpdateListeningProfileBodySchema = z
  .strictObject({
    name: ListeningProfileNameSchema.optional(),
    bands: EqBandsSchema.optional(),
    preampDb: EqGainDbSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one ListeningProfile field must be provided",
  });

export const UpsertTrackEqOverrideBodySchema = z.strictObject({
  bands: EqBandsSchema,
  preampDb: EqGainDbSchema,
});

export const AnalyzeTrackAudioBodySchema = z.strictObject({
  force: z.boolean().optional(),
});

export const EstimateMissingAudioFeaturesBodySchema = z.strictObject({
  reestimateHeuristic: z.boolean().optional(),
});

export const StartMetadataEnrichmentBodySchema = z.strictObject({
  overwrite: z.boolean().optional(),
  retryMissed: z.boolean().optional(),
});

export const MetadataCleanupHistoryQuerySchema = z.strictObject({
  limit: createQueryIntSchema(1, MAX_CLEANUP_HISTORY_LIMIT, "limit").optional(),
});

export const RecordPlayEventBodySchema = RecordPlayEventInputSchema;

export const GetRecapQuerySchema = z.strictObject({
  range: RecapRangeSchema.optional(),
  limit: createQueryIntSchema(1, 50, "limit").optional(),
});

export const GetRecapHistoryDaysQuerySchema = z.strictObject({
  limit: createQueryIntSchema(1, MAX_RECAP_HISTORY_DAYS_LIMIT, "limit").optional(),
});

export const GetRecapHistoryEventsQuerySchema = z.strictObject({
  day: RecapHistoryDateSchema,
});

export const DeleteRecapHistoryBodySchema = DeleteRecapHistoryInputSchema;

export const IdParamSchema = NonEmptyStringSchema.max(200);

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const pathPrefix = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      return `${pathPrefix}${issue.message}`;
    })
    .join("; ");
}

export function parseValue<T>(schema: z.ZodType<T>, input: unknown, label: string): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new ApiError(400, "VALIDATION_ERROR", `${label}: ${formatZodIssues(result.error)}`);
  }
  return result.data;
}

export async function parseJsonBody<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch (err) {
    throw new ApiError(400, "VALIDATION_ERROR", "Request body must be valid JSON", { cause: err });
  }
  return parseValue(schema, raw, "Invalid request body");
}

export async function parseOptionalJsonBody<T>(
  c: Context,
  schema: z.ZodType<T>,
  defaultValue: T,
): Promise<T> {
  const rawText = await c.req.text();
  if (rawText.trim().length === 0) {
    return defaultValue;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch (err) {
    throw new ApiError(400, "VALIDATION_ERROR", "Request body must be valid JSON", { cause: err });
  }
  return parseValue(schema, raw, "Invalid request body");
}

export function parseQuery<T>(c: Context, schema: z.ZodType<T>): T {
  const rawQuery: Record<string, string> = {};
  const url = new URL(c.req.url);
  for (const [key, value] of url.searchParams.entries()) {
    rawQuery[key] = value;
  }
  return parseValue(schema, rawQuery, "Invalid query parameters");
}
