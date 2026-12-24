import { z } from "zod";
import { isSafeRelativePath } from "./path-validation.js";
import { type VibeId, VibeIdSchema } from "./vibe-id.js";

const IsoDateTimeSchema = z.iso.datetime({ offset: true });
const NonEmptyStringSchema = z.string().trim().min(1);

export const RelativePathSchema = z
  .string()
  .min(1)
  .refine(
    (value) => isSafeRelativePath(value),
    "relativePath must be a normalized relative path without traversal or reserved device names",
  );

/**
 * 3-state taste signal on a Track. Defaults to 'neutral'.
 */
export const PreferenceSchema = z.enum(["liked", "neutral", "disliked"]);
export type Preference = z.infer<typeof PreferenceSchema>;

export function isDisliked(preference: Preference): boolean {
  return preference === "disliked";
}

/**
 * How a Track is delivered over HTTP: raw byte-range ('direct') or FFmpeg ('transcoded').
 */
export const StreamProfileSchema = z.enum(["direct", "transcoded"]);
export type StreamProfile = z.infer<typeof StreamProfileSchema>;

/**
 * Output container/codec targets supported for on-the-fly FFmpeg transcoding.
 */
export const TranscodeFormatSchema = z.enum(["aac", "mp3"]);
export type TranscodeFormat = z.infer<typeof TranscodeFormatSchema>;

/**
 * HTTP delivery mode for transcoded streams:
 * - 'cached': atomic +faststart disk cache (deterministic byte-range seeking and offline downloads)
 * - 'progressive': live progressive ADTS AAC on non-Range cold misses with background cache population
 */
export const StreamModeSchema = z.enum(["cached", "progressive"]);
export type StreamMode = z.infer<typeof StreamModeSchema>;

/**
 * Client playback and offline download stream quality tier:
 * - 'direct': original file passthrough for lossless/iOS-native formats
 * - 'high': 256 kbps AAC-LC transparent transcode
 * - 'compact': 128 kbps AAC-LC space-saving transcode
 */
export const AudioQualityTierSchema = z.enum(["direct", "high", "compact"]);
export type AudioQualityTier = z.infer<typeof AudioQualityTierSchema>;

/**
 * Canonical sort fields supported by paginated Track list queries.
 */
export const TrackListSortFieldSchema = z.enum([
  "addedAt",
  "title",
  "artist",
  "playCount",
  "trackNumber",
]);
export type TrackListSortField = z.infer<typeof TrackListSortFieldSchema>;

/**
 * Canonical sort fields supported by paginated Album summary queries.
 */
export const AlbumListSortFieldSchema = z.enum(["album", "artist", "year", "recent"]);
export type AlbumListSortField = z.infer<typeof AlbumListSortFieldSchema>;

/**
 * Canonical sort fields supported by paginated Artist summary queries.
 */
export const ArtistListSortFieldSchema = z.enum(["artist", "trackCount"]);
export type ArtistListSortField = z.infer<typeof ArtistListSortFieldSchema>;

/**
 * Directory registered with hum: read-only watched folder or app-managed uploads directory.
 */
export const LibraryRootKindSchema = z.enum(["watched", "uploads"]);
export type LibraryRootKind = z.infer<typeof LibraryRootKindSchema>;

export interface LibraryRoot {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly kind: LibraryRootKind;
  readonly createdAt: string;
}

export const LibraryRootSchema: z.ZodType<LibraryRoot> = z.strictObject({
  id: NonEmptyStringSchema,
  name: NonEmptyStringSchema.max(200),
  path: NonEmptyStringSchema,
  kind: LibraryRootKindSchema,
  createdAt: IsoDateTimeSchema,
});

/**
 * User-defined lowercase label attached to Tracks (e.g., 'gym', 'late-night', 'instrumental').
 */
export const TagNameSchema = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9_-]{0,63}$/,
    "Tag name must be lowercase alphanumeric and may contain '-' or '_'",
  );

export interface Tag {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
}

export const TagSchema: z.ZodType<Tag> = z.strictObject({
  id: NonEmptyStringSchema,
  name: TagNameSchema,
  createdAt: IsoDateTimeSchema,
});

/**
 * Editable, non-destructive descriptive fields stored exclusively in SQLite.
 */
export interface TrackMetadata {
  readonly title: string;
  readonly artist: string | null;
  readonly album: string | null;
  readonly albumArtist: string | null;
  readonly discNumber?: number | null | undefined;
  readonly trackNumber: number | null;
  readonly year: number | null;
  readonly genres: readonly string[];
}

export const TrackMetadataSchema: z.ZodType<TrackMetadata> = z.strictObject({
  title: NonEmptyStringSchema.max(500),
  artist: NonEmptyStringSchema.max(500).nullable(),
  album: NonEmptyStringSchema.max(500).nullable(),
  albumArtist: NonEmptyStringSchema.max(500).nullable(),
  discNumber: z.int().positive().max(999).nullable().optional(),
  trackNumber: z.int().positive().max(9999).nullable(),
  year: z.int().min(1000).max(9999).nullable(),
  genres: z.array(NonEmptyStringSchema.max(100)).max(50),
});

/**
 * Canonical SHA-256 content hash for deduplicated Artwork (64 lowercase hex characters).
 */
export const ArtworkHashSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/, "artworkHash must be a 64-character lowercase SHA-256 hex digest");
export type ArtworkHash = z.infer<typeof ArtworkHashSchema>;

/**
 * Allowed safe image MIME types for extracted embedded Artwork.
 */
export const ArtworkMimeTypeSchema = z.enum(["image/jpeg", "image/png", "image/webp"]);
export type ArtworkMimeType = z.infer<typeof ArtworkMimeTypeSchema>;

/**
 * Content-addressed cover image extracted read-only from embedded audio tags.
 */
export interface Artwork {
  readonly hash: string;
  readonly mimeType: ArtworkMimeType;
  readonly sizeBytes: number;
  readonly createdAt: string;
}

export const ArtworkSchema: z.ZodType<Artwork> = z.strictObject({
  hash: ArtworkHashSchema,
  mimeType: ArtworkMimeTypeSchema,
  sizeBytes: z.int().positive(),
  createdAt: IsoDateTimeSchema,
});

/**
 * Single indexed audio file in SQLite combining immutable file info and editable TrackMetadata.
 */
export interface Track {
  readonly id: string;
  readonly libraryRootId: string;
  readonly relativePath: string;
  readonly contentHash: string;
  readonly artworkHash: string | null;
  readonly codec: string;
  readonly bitrateKbps: number | null;
  readonly durationSeconds: number;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
  readonly metadata: TrackMetadata;
  readonly preference: Preference;
  readonly tags: readonly string[];
  readonly autoVibeIds?: readonly VibeId[] | undefined;
  readonly playCount: number;
  readonly addedAt: string;
  readonly updatedAt: string;
  readonly missing: boolean;
  readonly contentRating?: "explicit" | "clean" | "unknown" | undefined;
  readonly contentRatingSource?: "tag" | "lyrics" | "manual" | "unknown" | undefined;
  readonly cleanVariantKind?: "linked_track" | "generated_audio" | null | undefined;
}

export const TrackSchema: z.ZodType<Track> = z.strictObject({
  id: NonEmptyStringSchema,
  libraryRootId: NonEmptyStringSchema,
  relativePath: RelativePathSchema,
  contentHash: NonEmptyStringSchema,
  artworkHash: ArtworkHashSchema.nullable().default(null),
  codec: NonEmptyStringSchema.max(50),
  bitrateKbps: z.number().finite().nonnegative().nullable(),
  durationSeconds: z.number().finite().nonnegative(),
  sizeBytes: z.int().nonnegative(),
  mtimeMs: z.number().finite().nonnegative(),
  metadata: TrackMetadataSchema,
  preference: PreferenceSchema,
  tags: z.array(TagNameSchema).max(100),
  autoVibeIds: z.array(VibeIdSchema).max(7).optional(),
  playCount: z.int().nonnegative(),
  addedAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  missing: z.boolean(),
  contentRating: z.enum(["explicit", "clean", "unknown"]).optional(),
  contentRatingSource: z.enum(["tag", "lyrics", "manual", "unknown"]).optional(),
  cleanVariantKind: z.enum(["linked_track", "generated_audio"]).nullable().optional(),
});

/**
 * Aggregated Album summary computed across indexed Tracks in SQLite.
 */
export interface AlbumSummary {
  readonly album: string;
  readonly artist: string | null;
  readonly artworkHash: string | null;
  readonly year: number | null;
  readonly trackCount: number;
  readonly totalDurationSeconds: number;
}

export const AlbumSummarySchema: z.ZodType<AlbumSummary> = z.strictObject({
  album: NonEmptyStringSchema.max(500),
  artist: NonEmptyStringSchema.max(500).nullable(),
  artworkHash: ArtworkHashSchema.nullable(),
  year: z.int().min(1000).max(9999).nullable(),
  trackCount: z.int().positive(),
  totalDurationSeconds: z.number().finite().nonnegative(),
});

/**
 * Aggregated Artist summary computed across indexed Tracks in SQLite.
 */
export interface ArtistSummary {
  readonly artist: string;
  readonly artworkHash: string | null;
  readonly albumCount: number;
  readonly trackCount: number;
  readonly totalDurationSeconds: number;
}

export const ArtistSummarySchema: z.ZodType<ArtistSummary> = z.strictObject({
  artist: NonEmptyStringSchema.max(500),
  artworkHash: ArtworkHashSchema.nullable(),
  albumCount: z.int().nonnegative(),
  trackCount: z.int().positive(),
  totalDurationSeconds: z.number().finite().nonnegative(),
});

/**
 * Aggregated Genre summary computed across indexed Tracks in SQLite.
 */
export interface GenreSummary {
  readonly genre: string;
  readonly trackCount: number;
}

export const GenreSummarySchema: z.ZodType<GenreSummary> = z.strictObject({
  genre: NonEmptyStringSchema.max(100),
  trackCount: z.int().positive(),
});

/**
 * Recorded execution of the LibraryIndexer against one or more LibraryRoots.
 */
export const ScanRunStatusSchema = z.enum(["running", "completed", "failed"]);
export type ScanRunStatus = z.infer<typeof ScanRunStatusSchema>;

export interface ScanRun {
  readonly id: string;
  readonly libraryRootIds: readonly string[];
  readonly status: ScanRunStatus;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly addedCount: number;
  readonly updatedCount: number;
  readonly missingCount: number;
  readonly errorCount: number;
  readonly errorMessage: string | null;
}

export const ScanRunSchema: z.ZodType<ScanRun> = z
  .strictObject({
    id: NonEmptyStringSchema,
    libraryRootIds: z.array(NonEmptyStringSchema).min(1),
    status: ScanRunStatusSchema,
    startedAt: IsoDateTimeSchema,
    finishedAt: IsoDateTimeSchema.nullable(),
    addedCount: z.int().nonnegative(),
    updatedCount: z.int().nonnegative(),
    missingCount: z.int().nonnegative(),
    errorCount: z.int().nonnegative(),
    errorMessage: z.string().max(2000).nullable(),
  })
  .refine(
    (run) => (run.status === "running" ? run.finishedAt === null : run.finishedAt !== null),
    "finishedAt must be null while running and non-null when completed or failed",
  );

/**
 * Client-side ordered list of Track IDs queued for playback.
 */
export const RepeatModeSchema = z.enum(["off", "all", "one"]);
export type RepeatMode = z.infer<typeof RepeatModeSchema>;

export interface PlaybackQueue {
  readonly trackIds: readonly string[];
  readonly currentIndex: number;
  readonly shuffled: boolean;
  readonly repeatMode: RepeatMode;
}

export const PlaybackQueueSchema: z.ZodType<PlaybackQueue> = z
  .strictObject({
    trackIds: z.array(NonEmptyStringSchema),
    currentIndex: z.int().min(-1),
    shuffled: z.boolean(),
    repeatMode: RepeatModeSchema,
  })
  .refine(
    (queue) =>
      queue.trackIds.length === 0
        ? queue.currentIndex === -1
        : queue.currentIndex >= 0 && queue.currentIndex < queue.trackIds.length,
    "currentIndex must be -1 for an empty queue or within [0, trackIds.length - 1]",
  );

/**
 * A SmartPlaylist or explicit set of Tracks cached locally on a client device for offline playback.
 */
export const OfflineBundleStatusSchema = z.enum(["pending", "syncing", "ready", "error"]);
export type OfflineBundleStatus = z.infer<typeof OfflineBundleStatusSchema>;

/**
 * Download profile preference when caching a SmartPlaylist into an OfflineBundle.
 */
export const OfflineDownloadQualitySchema = z.enum(["mobile-compact", "direct"]);
export type OfflineDownloadQuality = z.infer<typeof OfflineDownloadQualitySchema>;

export interface OfflineBundle {
  readonly id: string;
  readonly name: string;
  readonly smartPlaylistId: string | null;
  readonly trackIds: readonly string[];
  readonly streamProfile: StreamProfile;
  readonly status: OfflineBundleStatus;
  readonly totalBytes: number;
  readonly cachedTrackIds: readonly string[];
  readonly updatedAt: string;
  readonly audioVariant?: "original" | "clean" | undefined;
}

export const OfflineBundleSchema: z.ZodType<OfflineBundle> = z
  .strictObject({
    id: NonEmptyStringSchema,
    name: NonEmptyStringSchema.max(200),
    smartPlaylistId: NonEmptyStringSchema.nullable(),
    trackIds: z.array(NonEmptyStringSchema),
    streamProfile: StreamProfileSchema,
    status: OfflineBundleStatusSchema,
    totalBytes: z.int().nonnegative(),
    cachedTrackIds: z.array(NonEmptyStringSchema),
    updatedAt: IsoDateTimeSchema,
    audioVariant: z.enum(["original", "clean"]).optional(),
  })
  .refine((bundle) => {
    const trackSet = new Set(bundle.trackIds);
    return bundle.cachedTrackIds.every((id) => trackSet.has(id));
  }, "cachedTrackIds must be a subset of trackIds");
