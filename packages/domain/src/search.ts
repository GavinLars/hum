import { z } from "zod";
import {
  type AlbumSummary,
  AlbumSummarySchema,
  type ArtistSummary,
  ArtistSummarySchema,
  type Track,
  TrackSchema,
} from "./entities.js";
import { type PlaylistSummary, PlaylistSummarySchema } from "./playlist.js";
import { type SmartPlaylist, SmartPlaylistSchema } from "./smart-playlist.js";
import { type Vibe, VibeSchema } from "./vibe.js";

export const MAX_UNIVERSAL_SEARCH_QUERY_LENGTH = 500;
export const DEFAULT_UNIVERSAL_SEARCH_LIMIT = 8;
export const MAX_UNIVERSAL_SEARCH_LIMIT = 25;
export const MAX_SEARCH_QUERY_TOKENS = 10;

export const SearchTopResultSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("track"),
    track: TrackSchema,
  }),
  z.strictObject({
    kind: z.literal("album"),
    album: AlbumSummarySchema,
  }),
  z.strictObject({
    kind: z.literal("artist"),
    artist: ArtistSummarySchema,
  }),
  z.strictObject({
    kind: z.literal("playlist"),
    playlist: PlaylistSummarySchema,
  }),
  z.strictObject({
    kind: z.literal("smartPlaylist"),
    smartPlaylist: SmartPlaylistSchema,
  }),
  z.strictObject({
    kind: z.literal("vibe"),
    vibe: VibeSchema,
  }),
]);

export type SearchTopResult = z.infer<typeof SearchTopResultSchema>;

export interface UniversalSearchGroups {
  readonly tracks: readonly Track[];
  readonly albums: readonly AlbumSummary[];
  readonly artists: readonly ArtistSummary[];
  readonly playlists: readonly PlaylistSummary[];
  readonly smartPlaylists: readonly SmartPlaylist[];
  readonly vibes: readonly Vibe[];
}

export interface UniversalSearchResult extends UniversalSearchGroups {
  readonly query: string;
  readonly topResult: SearchTopResult | null;
}

export const UniversalSearchResultSchema: z.ZodType<UniversalSearchResult> = z.strictObject({
  query: z.string(),
  topResult: SearchTopResultSchema.nullable(),
  tracks: z.array(TrackSchema),
  albums: z.array(AlbumSummarySchema),
  artists: z.array(ArtistSummarySchema),
  playlists: z.array(PlaylistSummarySchema),
  smartPlaylists: z.array(SmartPlaylistSchema),
  vibes: z.array(VibeSchema),
});

/**
 * Normalizes arbitrary text for diacritic-, punctuation-, and case-insensitive search.
 * Apostrophes are stripped without splitting contractions (`don't` -> `dont`), while
 * other punctuation becomes spaces (`drop-dead` -> `drop dead`).
 */
export function normalizeSearchText(input: string): string {
  return input
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Strips a leading `"the "` article from already-normalized text when followed by
 * additional characters, so `"The Beatles"` and `"Beatles"` match symmetrically.
 */
export function stripLeadingSearchArticle(normalized: string): string {
  if (normalized.startsWith("the ") && normalized.length > 4) {
    return normalized.slice(4).trim();
  }
  return normalized;
}

/**
 * Extracts normalized, deduplicated query tokens (with leading `"the "` stripped
 * when non-sole) for parameterized multi-token SQL matching.
 */
export function tokenizeSearchQuery(
  rawQuery: string,
  maxTokens: number = MAX_SEARCH_QUERY_TOKENS,
): readonly string[] {
  const normalized = stripLeadingSearchArticle(normalizeSearchText(rawQuery));
  if (normalized.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const part of normalized.split(" ")) {
    if (part.length === 0 || seen.has(part)) {
      continue;
    }
    seen.add(part);
    tokens.push(part);
    if (tokens.length >= maxTokens) {
      break;
    }
  }
  return tokens;
}

/**
 * Scores how strongly a single candidate string matches a raw search query.
 * Returns 0 for no match and up to 100 for exact normalized/article-stripped matches.
 */
export function scoreSearchField(candidate: string | null | undefined, rawQuery: string): number {
  if (!candidate) {
    return 0;
  }
  const normalizedQuery = normalizeSearchText(rawQuery);
  if (normalizedQuery.length === 0) {
    return 0;
  }
  const strippedQuery = stripLeadingSearchArticle(normalizedQuery);
  const normCand = normalizeSearchText(candidate);
  if (normCand.length === 0) {
    return 0;
  }
  const strippedCand = stripLeadingSearchArticle(normCand);

  if (normCand === normalizedQuery || strippedCand === strippedQuery) {
    return 100;
  }
  if (normCand.startsWith(normalizedQuery) || strippedCand.startsWith(strippedQuery)) {
    return 84;
  }
  if (
    ` ${normCand}`.includes(` ${strippedQuery}`) ||
    ` ${strippedCand}`.includes(` ${strippedQuery}`)
  ) {
    return 70;
  }
  if (normCand.includes(strippedQuery)) {
    return 56;
  }

  const queryTokens = tokenizeSearchQuery(rawQuery);
  if (queryTokens.length === 0) {
    return 0;
  }
  const allIncluded = queryTokens.every((token) => normCand.includes(token));
  if (!allIncluded) {
    return 0;
  }
  const padded = ` ${normCand}`;
  const allWordPrefixes = queryTokens.every((token) => padded.includes(` ${token}`));
  return allWordPrefixes ? 48 : 38;
}

interface ScoredCandidate {
  readonly result: SearchTopResult;
  readonly score: number;
  readonly priority: number;
}

/**
 * Picks the single best `Top Result` across all returned Universal Search groups.
 */
export function selectTopSearchResult(
  rawQuery: string,
  groups: UniversalSearchGroups,
): SearchTopResult | null {
  const candidates: ScoredCandidate[] = [];

  for (const artist of groups.artists) {
    const score = scoreSearchField(artist.artist, rawQuery);
    if (score > 0) {
      candidates.push({
        result: { kind: "artist", artist },
        score,
        priority: 60 + Math.min(artist.trackCount, 30),
      });
    }
  }

  for (const album of groups.albums) {
    const titleScore = scoreSearchField(album.album, rawQuery);
    const artistScore = scoreSearchField(album.artist, rawQuery) * 0.72;
    const score = Math.max(titleScore, artistScore);
    if (score > 0) {
      candidates.push({
        result: { kind: "album", album },
        score,
        priority: 50 + Math.min(album.trackCount, 20),
      });
    }
  }

  for (const track of groups.tracks) {
    const titleScore = scoreSearchField(track.metadata.title, rawQuery);
    const artistScore = scoreSearchField(track.metadata.artist, rawQuery) * 0.7;
    const albumScore = scoreSearchField(track.metadata.album, rawQuery) * 0.65;
    const combinedScore =
      scoreSearchField(
        `${track.metadata.title} ${track.metadata.artist ?? ""} ${track.metadata.album ?? ""}`,
        rawQuery,
      ) * 0.75;
    const score = Math.max(titleScore, artistScore, albumScore, combinedScore);
    if (score > 0) {
      candidates.push({
        result: { kind: "track", track },
        score,
        priority: 45 + Math.min(track.playCount, 25) + (track.preference === "liked" ? 5 : 0),
      });
    }
  }

  for (const playlist of groups.playlists) {
    const nameScore = scoreSearchField(playlist.name, rawQuery);
    const descScore = scoreSearchField(playlist.description, rawQuery) * 0.65;
    const score = Math.max(nameScore, descScore);
    if (score > 0) {
      candidates.push({
        result: { kind: "playlist", playlist },
        score,
        priority: 40,
      });
    }
  }

  for (const smartPlaylist of groups.smartPlaylists) {
    const score = scoreSearchField(smartPlaylist.name, rawQuery);
    if (score > 0) {
      candidates.push({
        result: { kind: "smartPlaylist", smartPlaylist },
        score,
        priority: 35,
      });
    }
  }

  for (const vibe of groups.vibes) {
    const labelScore = scoreSearchField(vibe.label, rawQuery);
    const idScore = scoreSearchField(vibe.id, rawQuery);
    const subScore = scoreSearchField(vibe.subtitle, rawQuery) * 0.6;
    const score = Math.max(labelScore, idScore, subScore);
    if (score > 0) {
      candidates.push({
        result: { kind: "vibe", vibe },
        score,
        priority: 30,
      });
    }
  }

  if (candidates.length === 0) {
    return null;
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return b.priority - a.priority;
  });

  return candidates[0]?.result ?? null;
}
