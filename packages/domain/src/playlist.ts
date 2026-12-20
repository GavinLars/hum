import { z } from "zod";
import { type ArtworkHash, ArtworkHashSchema } from "./entities.js";

const IsoDateTimeSchema = z.iso.datetime({ offset: true });
const NonEmptyStringSchema = z.string().trim().min(1);

export const MAX_PLAYLIST_NAME_LENGTH = 200;
export const MAX_PLAYLIST_DESCRIPTION_LENGTH = 1000;
export const MAX_PLAYLIST_TRACK_BATCH = 10_000;
export const MAX_PLAYLIST_MOSAIC_ARTWORK_HASHES = 4;

/**
 * Visual cover rendering mode for a manual Playlist.
 */
export const PlaylistCoverStyleSchema = z.enum(["mosaic", "gradient", "custom"]);
export type PlaylistCoverStyle = z.infer<typeof PlaylistCoverStyleSchema>;

/**
 * Curated Apple/Spotify-inspired gradient cover presets for manual Playlists.
 */
export const PlaylistCoverPresetSchema = z.enum([
  "sunset",
  "ocean",
  "midnight",
  "emerald",
  "rose",
  "amber",
  "violet",
  "slate",
]);
export type PlaylistCoverPreset = z.infer<typeof PlaylistCoverPresetSchema>;

/**
 * User-curated manual Playlist storing an ordered, duplicate-free list of Tracks.
 * Distinct from SmartPlaylist (dynamic rule-evaluated playlists).
 */
export interface Playlist {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly coverStyle: PlaylistCoverStyle;
  readonly coverPreset: PlaylistCoverPreset | null;
  readonly coverImageHash: ArtworkHash | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const playlistBaseShape = {
  id: NonEmptyStringSchema,
  name: NonEmptyStringSchema.max(MAX_PLAYLIST_NAME_LENGTH),
  description: z.string().max(MAX_PLAYLIST_DESCRIPTION_LENGTH),
  coverStyle: PlaylistCoverStyleSchema,
  coverPreset: PlaylistCoverPresetSchema.nullable(),
  coverImageHash: ArtworkHashSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
};

function refinePlaylistCoverInvariants(
  playlist: Pick<Playlist, "coverStyle" | "coverPreset" | "coverImageHash">,
  ctx: z.RefinementCtx,
): void {
  if (playlist.coverStyle === "gradient" && playlist.coverPreset === null) {
    ctx.addIssue({
      code: "custom",
      path: ["coverPreset"],
      message: 'coverPreset is required when coverStyle is "gradient"',
    });
  }
  if (playlist.coverStyle === "custom" && playlist.coverImageHash === null) {
    ctx.addIssue({
      code: "custom",
      path: ["coverImageHash"],
      message: 'coverImageHash is required when coverStyle is "custom"',
    });
  }
}

export const PlaylistSchema: z.ZodType<Playlist> = z
  .strictObject(playlistBaseShape)
  .superRefine(refinePlaylistCoverInvariants);

/**
 * Manual Playlist enriched with computed Track count, duration, and up to 4 distinct mosaic covers.
 */
export interface PlaylistSummary extends Playlist {
  readonly trackCount: number;
  readonly totalDurationSeconds: number;
  readonly mosaicArtworkHashes: readonly ArtworkHash[];
}

export const PlaylistSummarySchema: z.ZodType<PlaylistSummary> = z
  .strictObject({
    ...playlistBaseShape,
    trackCount: z.int().nonnegative(),
    totalDurationSeconds: z.number().finite().nonnegative(),
    mosaicArtworkHashes: z.array(ArtworkHashSchema).max(MAX_PLAYLIST_MOSAIC_ARTWORK_HASHES),
  })
  .superRefine((playlist, ctx) => {
    refinePlaylistCoverInvariants(playlist, ctx);
    if (new Set(playlist.mosaicArtworkHashes).size !== playlist.mosaicArtworkHashes.length) {
      ctx.addIssue({
        code: "custom",
        path: ["mosaicArtworkHashes"],
        message: "mosaicArtworkHashes must not contain duplicate Artwork hashes",
      });
    }
  });

export interface CreatePlaylistInput {
  readonly name: string;
  readonly description?: string | undefined;
  readonly coverStyle?: PlaylistCoverStyle | undefined;
  readonly coverPreset?: PlaylistCoverPreset | null | undefined;
  readonly trackIds?: readonly string[] | undefined;
}

export const CreatePlaylistInputSchema: z.ZodType<CreatePlaylistInput> = z
  .strictObject({
    name: NonEmptyStringSchema.max(MAX_PLAYLIST_NAME_LENGTH),
    description: z.string().trim().max(MAX_PLAYLIST_DESCRIPTION_LENGTH).optional(),
    coverStyle: PlaylistCoverStyleSchema.optional(),
    coverPreset: PlaylistCoverPresetSchema.nullable().optional(),
    trackIds: z.array(NonEmptyStringSchema).max(MAX_PLAYLIST_TRACK_BATCH).optional(),
  })
  .superRefine((input, ctx) => {
    if (input.coverStyle === "custom") {
      ctx.addIssue({
        code: "custom",
        path: ["coverStyle"],
        message: 'Cannot create a Playlist with coverStyle "custom"; upload a cover image first',
      });
    }
    if (
      input.coverStyle === "gradient" &&
      (input.coverPreset === undefined || input.coverPreset === null)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["coverPreset"],
        message: 'coverPreset is required when coverStyle is "gradient"',
      });
    }
  });

export interface UpdatePlaylistInput {
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly coverStyle?: PlaylistCoverStyle | undefined;
  readonly coverPreset?: PlaylistCoverPreset | null | undefined;
}

export const UpdatePlaylistInputSchema: z.ZodType<UpdatePlaylistInput> = z
  .strictObject({
    name: NonEmptyStringSchema.max(MAX_PLAYLIST_NAME_LENGTH).optional(),
    description: z.string().trim().max(MAX_PLAYLIST_DESCRIPTION_LENGTH).optional(),
    coverStyle: PlaylistCoverStyleSchema.optional(),
    coverPreset: PlaylistCoverPresetSchema.nullable().optional(),
  })
  .refine((input) => Object.keys(input).length > 0, {
    message: "At least one Playlist field must be provided",
  })
  .superRefine((input, ctx) => {
    if (input.coverStyle === "gradient" && input.coverPreset === null) {
      ctx.addIssue({
        code: "custom",
        path: ["coverPreset"],
        message: 'coverPreset cannot be null when coverStyle is "gradient"',
      });
    }
  });

export interface AddPlaylistTracksInput {
  readonly trackIds: readonly string[];
}

export const AddPlaylistTracksInputSchema: z.ZodType<AddPlaylistTracksInput> = z.strictObject({
  trackIds: z.array(NonEmptyStringSchema).min(1).max(MAX_PLAYLIST_TRACK_BATCH),
});

export interface AddPlaylistTracksResult {
  readonly addedCount: number;
  readonly skippedDuplicateIds: readonly string[];
}

export const AddPlaylistTracksResultSchema: z.ZodType<AddPlaylistTracksResult> = z.strictObject({
  addedCount: z.int().nonnegative(),
  skippedDuplicateIds: z.array(NonEmptyStringSchema),
});

export interface ReorderPlaylistTracksInput {
  readonly trackIds: readonly string[];
}

export const ReorderPlaylistTracksInputSchema: z.ZodType<ReorderPlaylistTracksInput> = z
  .strictObject({
    trackIds: z.array(NonEmptyStringSchema).max(MAX_PLAYLIST_TRACK_BATCH),
  })
  .refine((input) => new Set(input.trackIds).size === input.trackIds.length, {
    path: ["trackIds"],
    message: "trackIds must not contain duplicate Track IDs",
  });
