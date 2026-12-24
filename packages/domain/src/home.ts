import { z } from "zod";
import { extractPrimaryArtist } from "./artist.js";
import { type AlbumSummary, AlbumSummarySchema, type Track, TrackSchema } from "./entities.js";
import { type PlaylistSummary, PlaylistSummarySchema } from "./playlist.js";
import { type Vibe, VibeSchema } from "./vibe.js";

export const DEFAULT_HOME_SHELF_LIMIT = 12;
export const MAX_HOME_SHELF_LIMIT = 30;
export const REDISCOVER_MIN_DAYS_UNPLAYED = 30;

export const EDITORIAL_COLLECTION_IDS = [
  "heavy-rotation",
  "your-essentials",
  "unheard-gems",
] as const;

export const EditorialCollectionIdSchema = z.enum(EDITORIAL_COLLECTION_IDS);
export type EditorialCollectionId = z.infer<typeof EditorialCollectionIdSchema>;

export const EDITORIAL_COLLECTION_PALETTE_KEYS = [
  "amber-gold",
  "violet-rose",
  "emerald-cyan",
] as const;

export const EditorialCollectionPaletteKeySchema = z.enum(EDITORIAL_COLLECTION_PALETTE_KEYS);
export type EditorialCollectionPaletteKey = z.infer<typeof EditorialCollectionPaletteKeySchema>;

export const DEFAULT_FEATURED_ARTIST_LIMIT = 8;
export const MAX_FEATURED_ARTIST_LIMIT = 8;
export const DEFAULT_HEAVY_ROTATION_LIMIT = 40;
export const DEFAULT_YOUR_ESSENTIALS_LIMIT = 50;
export const DEFAULT_UNHEARD_GEMS_COLLECTION_LIMIT = 40;
export const MAX_EDITORIAL_COLLECTION_LIMIT = 100;
export const EDITORIAL_COLLECTION_PREVIEW_LIMIT = 12;

const UNKNOWN_ARTIST_KEY = "unknown artist";

export interface EditorialCollection {
  readonly id: EditorialCollectionId;
  readonly title: string;
  readonly subtitle: string;
  readonly paletteKey: EditorialCollectionPaletteKey;
  readonly artistNames: readonly string[];
  readonly trackCount: number;
  readonly previewTracks: readonly Track[];
}

export const EditorialCollectionSchema: z.ZodType<EditorialCollection> = z.strictObject({
  id: EditorialCollectionIdSchema,
  title: z.string().min(1),
  subtitle: z.string().min(1),
  paletteKey: EditorialCollectionPaletteKeySchema,
  artistNames: z.array(z.string().min(1)).max(MAX_FEATURED_ARTIST_LIMIT),
  trackCount: z.int().nonnegative(),
  previewTracks: z.array(TrackSchema),
});

export interface EditorialCollectionDetailResponse {
  readonly collection: EditorialCollection;
  readonly tracks: readonly Track[];
  readonly hideLiveRecordings: boolean;
  readonly familyMode: boolean;
  readonly generatedAt: string;
}

export const EditorialCollectionDetailResponseSchema: z.ZodType<EditorialCollectionDetailResponse> =
  z.strictObject({
    collection: EditorialCollectionSchema,
    tracks: z.array(TrackSchema),
    hideLiveRecordings: z.boolean(),
    familyMode: z.boolean(),
    generatedAt: z.string().min(1),
  });

export type HomeRecentlyPlayedItem =
  | {
      readonly kind: "album";
      readonly album: AlbumSummary;
      readonly lastPlayedAt: string;
    }
  | {
      readonly kind: "track";
      readonly track: Track;
      readonly lastPlayedAt: string;
    }
  | {
      readonly kind: "playlist";
      readonly playlist: PlaylistSummary;
      readonly lastPlayedAt: string;
    };

export const HomeRecentlyPlayedItemSchema: z.ZodType<HomeRecentlyPlayedItem> = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({
      kind: z.literal("album"),
      album: AlbumSummarySchema,
      lastPlayedAt: z.string().min(1),
    }),
    z.strictObject({
      kind: z.literal("track"),
      track: TrackSchema,
      lastPlayedAt: z.string().min(1),
    }),
    z.strictObject({
      kind: z.literal("playlist"),
      playlist: PlaylistSummarySchema,
      lastPlayedAt: z.string().min(1),
    }),
  ],
);

export interface HomeVibeCard {
  readonly vibe: Vibe;
  readonly trackCount: number;
  readonly artistNames: readonly string[];
}

export const HomeVibeCardSchema: z.ZodType<HomeVibeCard> = z.strictObject({
  vibe: VibeSchema,
  trackCount: z.int().nonnegative(),
  artistNames: z.array(z.string().min(1)).max(MAX_FEATURED_ARTIST_LIMIT),
});

export interface HomeFeedResponse {
  readonly recentlyPlayed: readonly HomeRecentlyPlayedItem[];
  readonly rediscover: readonly Track[];
  readonly recentlyAdded: readonly AlbumSummary[];
  readonly unheardGems: readonly Track[];
  readonly vibes: readonly HomeVibeCard[];
  readonly editorialCollections: readonly EditorialCollection[];
  readonly hideLiveRecordings: boolean;
  readonly familyMode: boolean;
  readonly generatedAt: string;
}

export const HomeFeedResponseSchema: z.ZodType<HomeFeedResponse> = z.strictObject({
  recentlyPlayed: z.array(HomeRecentlyPlayedItemSchema),
  rediscover: z.array(TrackSchema),
  recentlyAdded: z.array(AlbumSummarySchema),
  unheardGems: z.array(TrackSchema),
  vibes: z.array(HomeVibeCardSchema),
  editorialCollections: z.array(EditorialCollectionSchema),
  hideLiveRecordings: z.boolean(),
  familyMode: z.boolean(),
  generatedAt: z.string().min(1),
});

/**
 * Extracts up to `limit` distinct primary artist display names in ranked track order.
 * Strips duplicate case variants and skips `"Unknown Artist"` unless no other artist exists.
 */
export function extractFeaturedArtistNames(
  tracks: readonly Track[],
  limit: number = DEFAULT_FEATURED_ARTIST_LIMIT,
): readonly string[] {
  const cappedLimit = Math.max(0, Math.min(Math.floor(limit), MAX_FEATURED_ARTIST_LIMIT));
  if (cappedLimit === 0 || tracks.length === 0) {
    return [];
  }

  const seen = new Set<string>();
  const names: string[] = [];
  let unknownArtistFallback: string | null = null;

  for (const track of tracks) {
    const primary = extractPrimaryArtist(track.metadata.artist, track.metadata.albumArtist).trim();
    if (primary.length === 0) {
      continue;
    }
    const key = primary.toLowerCase();
    if (key === UNKNOWN_ARTIST_KEY) {
      if (unknownArtistFallback === null) {
        unknownArtistFallback = primary;
      }
      continue;
    }
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    names.push(primary);
    if (names.length >= cappedLimit) {
      return names;
    }
  }

  if (names.length === 0 && unknownArtistFallback !== null) {
    return [unknownArtistFallback];
  }

  return names;
}

/**
 * Extracts up to `limit` distinct primary artist display names ranked by frequency,
 * `liked` preference signal, and play activity across `tracks` (used for `HomeVibeCard`).
 */
export function extractRankedFeaturedArtistNames(
  tracks: readonly Track[],
  limit: number = DEFAULT_FEATURED_ARTIST_LIMIT,
): readonly string[] {
  const cappedLimit = Math.max(0, Math.min(Math.floor(limit), MAX_FEATURED_ARTIST_LIMIT));
  if (cappedLimit === 0 || tracks.length === 0) {
    return [];
  }

  const stats = new Map<string, { displayName: string; score: number; firstIndex: number }>();
  let unknownArtistFallback: string | null = null;

  for (let idx = 0; idx < tracks.length; idx += 1) {
    const track = tracks[idx];
    if (!track) {
      continue;
    }
    const primary = extractPrimaryArtist(track.metadata.artist, track.metadata.albumArtist).trim();
    if (primary.length === 0) {
      continue;
    }
    const key = primary.toLowerCase();
    if (key === UNKNOWN_ARTIST_KEY) {
      if (unknownArtistFallback === null) {
        unknownArtistFallback = primary;
      }
      continue;
    }

    const trackWeight =
      1 + (track.preference === "liked" ? 2.5 : 0) + Math.min(track.playCount, 25) * 0.25;

    const existing = stats.get(key);
    if (existing) {
      existing.score += trackWeight;
    } else {
      stats.set(key, {
        displayName: primary,
        score: trackWeight,
        firstIndex: idx,
      });
    }
  }

  if (stats.size === 0) {
    return unknownArtistFallback !== null ? [unknownArtistFallback] : [];
  }

  return Array.from(stats.values())
    .sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      return a.firstIndex - b.firstIndex;
    })
    .slice(0, cappedLimit)
    .map((entry) => entry.displayName);
}
