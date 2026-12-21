import { z } from "zod";
import { type AlbumSummary, AlbumSummarySchema, type Track, TrackSchema } from "./entities.js";
import { type PlaylistSummary, PlaylistSummarySchema } from "./playlist.js";
import { type Vibe, VibeSchema } from "./vibe.js";

export const DEFAULT_HOME_SHELF_LIMIT = 12;
export const MAX_HOME_SHELF_LIMIT = 30;
export const REDISCOVER_MIN_DAYS_UNPLAYED = 30;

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
}

export const HomeVibeCardSchema: z.ZodType<HomeVibeCard> = z.strictObject({
  vibe: VibeSchema,
  trackCount: z.int().nonnegative(),
});

export interface HomeFeedResponse {
  readonly recentlyPlayed: readonly HomeRecentlyPlayedItem[];
  readonly rediscover: readonly Track[];
  readonly recentlyAdded: readonly AlbumSummary[];
  readonly unheardGems: readonly Track[];
  readonly vibes: readonly HomeVibeCard[];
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
  hideLiveRecordings: z.boolean(),
  familyMode: z.boolean(),
  generatedAt: z.string().min(1),
});
