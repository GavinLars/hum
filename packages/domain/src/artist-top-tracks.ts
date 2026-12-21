import { z } from "zod";
import { type AlbumSummary, AlbumSummarySchema, type Track, TrackSchema } from "./entities.js";
import { cleanArtistForLookup } from "./metadata-enrichment.js";

const IsoDateTimeSchema = z.iso.datetime({ offset: true });
const NonEmptyStringSchema = z.string().trim().min(1);

/**
 * External popularity data source persisted in `artist_top_tracks`.
 */
export const ArtistTopTrackSourceSchema = z.enum(["deezer", "listenbrainz"]);
export type ArtistTopTrackSource = z.infer<typeof ArtistTopTrackSourceSchema>;

/**
 * Cache row source stored in SQLite `artist_top_tracks`, including definitive misses (`not_found`).
 */
export const ArtistTopTrackCacheSourceSchema = z.enum(["deezer", "listenbrainz", "not_found"]);
export type ArtistTopTrackCacheSource = z.infer<typeof ArtistTopTrackCacheSourceSchema>;

/**
 * Origin of the ranked Artist Top Tracks list returned to clients.
 */
export const ArtistTopTracksOriginSchema = z.enum(["deezer", "listenbrainz", "library_fallback"]);
export type ArtistTopTracksOrigin = z.infer<typeof ArtistTopTracksOriginSchema>;

/**
 * Single cached popularity ranking row in SQLite for an artist's track.
 */
export interface ArtistTopTrack {
  readonly artistKey: string;
  readonly rank: number;
  readonly trackTitleNormalized: string;
  readonly rawTitle: string;
  readonly source: ArtistTopTrackSource;
  readonly fetchedAt: string;
}

export const ArtistTopTrackSchema: z.ZodType<ArtistTopTrack> = z.strictObject({
  artistKey: NonEmptyStringSchema.max(500),
  rank: z.int().positive(),
  trackTitleNormalized: NonEmptyStringSchema.max(500),
  rawTitle: NonEmptyStringSchema.max(500),
  source: ArtistTopTrackSourceSchema,
  fetchedAt: IsoDateTimeSchema,
});

/**
 * Owned library Track paired with its resolved 1-based popularity rank on an Artist page.
 */
export interface ArtistTopTrackItem {
  readonly rank: number;
  readonly track: Track;
}

export const ArtistTopTrackItemSchema: z.ZodType<ArtistTopTrackItem> = z.strictObject({
  rank: z.int().positive(),
  track: TrackSchema,
});

/**
 * Artist Top Tracks + Appears On response returned by `GET /api/artists/top-tracks`.
 */
export interface ArtistTopTracksResponse {
  readonly artist: string;
  readonly origin: ArtistTopTracksOrigin;
  readonly cached: boolean;
  readonly fetchedAt: string | null;
  readonly items: readonly ArtistTopTrackItem[];
  readonly totalMatched: number;
  readonly appearsOn: readonly AlbumSummary[];
}

export const ArtistTopTracksResponseSchema: z.ZodType<ArtistTopTracksResponse> = z.strictObject({
  artist: NonEmptyStringSchema.max(500),
  origin: ArtistTopTracksOriginSchema,
  cached: z.boolean(),
  fetchedAt: IsoDateTimeSchema.nullable(),
  items: z.array(ArtistTopTrackItemSchema),
  totalMatched: z.int().nonnegative(),
  appearsOn: z.array(AlbumSummarySchema),
});

export const DEFAULT_ARTIST_TOP_TRACKS_LIMIT = 20;
export const MAX_ARTIST_TOP_TRACKS_LIMIT = 50;

/**
 * 30-day TTL for positive external popularity cache entries.
 */
export const ARTIST_TOP_TRACKS_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * 7-day TTL for definitive `not_found` negative cache entries.
 */
export const ARTIST_TOP_TRACKS_NOT_FOUND_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * External ranked track entry returned by a popularity provider (Deezer / ListenBrainz).
 */
export interface ExternalRankedTrack {
  readonly rank: number;
  readonly title: string;
}

/**
 * Per-track listening stats used when falling back to personal `PlayEvent` + `liked` order.
 */
export interface ArtistTrackPlayStat {
  readonly playEventsCount: number;
  readonly listenedSeconds: number;
}

function normalizeUnicodePunctuation(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[\u2018\u2019\u2032`]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-");
}

function foldToAlphanumericSpaces(input: string): string {
  return normalizeUnicodePunctuation(input)
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\+/g, " and ")
    .replace(/'/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Normalizes an artist name into a canonical lookup key used as `artist_top_tracks.artist_key`
 * and for comparing external provider artist search candidates.
 */
export function normalizeArtistKey(artist: string): string {
  const cleaned = cleanArtistForLookup(artist);
  return foldToAlphanumericSpaces(cleaned.length > 0 ? cleaned : artist);
}

/**
 * Strips leading English `"the "` from a normalized key when comparing artist variants
 * such as `"The Black Eyed Peas"` vs `"Black Eyed Peas"`.
 */
export function stripLeadingThe(normalizedKey: string): string {
  return normalizedKey.startsWith("the ") ? normalizedKey.slice(4).trim() : normalizedKey;
}

/**
 * Compares two artist names for popularity-provider artist selection.
 * Returns a match score (`100` exact key, `85` leading-article match, `0` no match).
 */
export function scoreArtistNameMatch(targetArtist: string, candidateArtist: string): number {
  const targetKey = normalizeArtistKey(targetArtist);
  const candidateKey = normalizeArtistKey(candidateArtist);
  if (targetKey.length === 0 || candidateKey.length === 0) {
    return 0;
  }
  if (targetKey === candidateKey) {
    return 100;
  }
  if (stripLeadingThe(targetKey) === stripLeadingThe(candidateKey)) {
    return 85;
  }
  return 0;
}

const TITLE_PAREN_STRIP_PATTERN =
  /\s*[([]\s*(?:(?:feat\.?|ft\.?|featuring|with)\s+[^)\]]+|(?:[^)\]]+?'s\s+version)|from\s+the\s+vault|\d+\s+minute\s+version|(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?(?:\s+(?:version|edition))?|(?:super\s+|digital\s+|complete\s+)?deluxe(?:\s+(?:edition|version))?|expanded(?:\s+(?:edition|version))?|(?:special|standard|collector'?s|legacy|platinum|tour|international|bonus\s+track)\s+(?:edition|version)|bonus\s+track(?:s)?|(?:explicit|clean)(?:\s+(?:version|edition))?|radio\s+edit|single\s+version|album\s+version|original\s+mix|mono|stereo|official\s+(?:audio|video|music\s+video|lyric\s+video)|audio|video|lyric\s+video|from\s+["']?[^)\]]+["']?)\s*[)\]]\s*$/i;

const TITLE_DASH_STRIP_PATTERN =
  /\s+-\s+(?:(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?(?:\s+(?:version|edition))?|radio\s+edit|single\s+version|album\s+version|original\s+mix|(?:explicit|clean)(?:\s+(?:version|edition))?|mono|stereo|from\s+the\s+vault|from\s+["']?.+|[\w\s']+?'s\s+version|bonus\s+track(?:s)?)\s*$/i;

const TITLE_BARE_FEAT_PATTERN = /\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i;

const ALTERNATE_VERSION_HINT_PATTERN =
  /\b(?:live|acoustic|remix|karaoke|instrumental|demo|sped\s+up|slowed|reverb|a\s+cappella|acapella|cover|tribute|commentary)\b/i;

function stripTitleNoiseSuffixes(rawTitle: string): string {
  const normalized = normalizeUnicodePunctuation(rawTitle).trim().replace(/\s+/g, " ");
  let current = normalized;
  while (current.length > 0) {
    let next = current;
    for (const pattern of [
      TITLE_PAREN_STRIP_PATTERN,
      TITLE_DASH_STRIP_PATTERN,
      TITLE_BARE_FEAT_PATTERN,
    ]) {
      const candidate = next.replace(pattern, "").trim();
      if (candidate.length > 0) {
        next = candidate;
      }
    }
    if (next === current) {
      break;
    }
    current = next;
  }
  return current.length > 0 ? current : normalized;
}

/**
 * Normalizes a track title into a canonical punctuation/edition-agnostic matching key.
 * Example: `"Blank Space (Taylor's Version)"` -> `"blank space"`,
 * `"Blinding Lights (feat. Rosalía) [Remastered 2020]"` -> `"blinding lights"`.
 */
export function normalizeTrackTitleForMatch(title: string): string {
  const stripped = stripTitleNoiseSuffixes(title);
  const folded = foldToAlphanumericSpaces(stripped);
  return folded.length > 0 ? folded : foldToAlphanumericSpaces(title);
}

function normalizeExactTitle(title: string): string {
  return foldToAlphanumericSpaces(title);
}

function hasAlternateVersionHint(title: string): boolean {
  return ALTERNATE_VERSION_HINT_PATTERN.test(normalizeUnicodePunctuation(title));
}

function scoreTitleMatch(
  ownedTitle: string,
  externalCoreNormalized: string,
  externalExactNormalized: string,
  externalHasAltHint: boolean,
): number {
  const ownedExact = normalizeExactTitle(ownedTitle);
  const ownedCore = normalizeTrackTitleForMatch(ownedTitle);
  if (ownedCore.length === 0 || externalCoreNormalized.length === 0) {
    return 0;
  }

  let baseScore = 0;
  if (externalExactNormalized.length > 0 && ownedExact === externalExactNormalized) {
    baseScore = 100;
  } else if (ownedCore === externalCoreNormalized) {
    baseScore = 90;
  } else {
    const ownedNoThe = stripLeadingThe(ownedCore);
    const externalNoThe = stripLeadingThe(externalCoreNormalized);
    if (ownedNoThe.length > 0 && ownedNoThe === externalNoThe) {
      baseScore = 82;
    } else if (
      ownedCore.length >= 6 &&
      externalCoreNormalized.length >= 6 &&
      (ownedCore.startsWith(`${externalCoreNormalized} `) ||
        externalCoreNormalized.startsWith(`${ownedCore} `))
    ) {
      const shorter = Math.min(ownedCore.length, externalCoreNormalized.length);
      const longer = Math.max(ownedCore.length, externalCoreNormalized.length);
      if (shorter / longer >= 0.55) {
        baseScore = 72;
      }
    }
  }

  if (baseScore === 0) {
    return 0;
  }

  // Prefer studio versions over live/remix/instrumental variants unless the external ranking asks for one.
  const ownedHasAltHint = hasAlternateVersionHint(ownedTitle);
  if (ownedHasAltHint && !externalHasAltHint) {
    return Math.max(1, baseScore - 25);
  }
  if (!ownedHasAltHint && externalHasAltHint) {
    return Math.max(1, baseScore - 15);
  }
  return baseScore;
}

function preferenceTieBreakWeight(preference: Track["preference"]): number {
  if (preference === "liked") {
    return 2;
  }
  if (preference === "neutral") {
    return 1;
  }
  return 0;
}

/**
 * Matches an ordered list of cached external popularity rankings against the user's owned `Track`s
 * for an artist. Each owned track appears at most once, ordered by real-world popularity rank.
 */
export function matchOwnedTracksToTopTracks(
  ownedTracks: readonly Track[],
  rankedEntries: readonly {
    readonly rank: number;
    readonly trackTitleNormalized: string;
    readonly rawTitle: string;
  }[],
  limit: number = MAX_ARTIST_TOP_TRACKS_LIMIT,
): readonly ArtistTopTrackItem[] {
  if (ownedTracks.length === 0 || rankedEntries.length === 0 || limit <= 0) {
    return [];
  }

  const orderedEntries = [...rankedEntries].sort((a, b) => a.rank - b.rank);
  const usedTrackIds = new Set<string>();
  const usedNormalizedTitles = new Set<string>();
  const matched: ArtistTopTrackItem[] = [];

  for (const entry of orderedEntries) {
    if (matched.length >= limit) {
      break;
    }

    const externalCore = entry.trackTitleNormalized.trim();
    if (externalCore.length > 0 && usedNormalizedTitles.has(externalCore)) {
      continue;
    }
    const externalExact = normalizeExactTitle(entry.rawTitle);
    const externalHasAltHint = hasAlternateVersionHint(entry.rawTitle);

    let bestTrack: Track | null = null;
    let bestScore = 0;

    for (const track of ownedTracks) {
      if (usedTrackIds.has(track.id)) {
        continue;
      }
      const ownedCore = normalizeTrackTitleForMatch(track.metadata.title);
      if (ownedCore.length > 0 && usedNormalizedTitles.has(ownedCore)) {
        continue;
      }
      const score = scoreTitleMatch(
        track.metadata.title,
        externalCore,
        externalExact,
        externalHasAltHint,
      );
      if (score <= 0) {
        continue;
      }
      if (bestTrack === null || score > bestScore) {
        bestTrack = track;
        bestScore = score;
        continue;
      }
      if (score === bestScore) {
        const prefDiff =
          preferenceTieBreakWeight(track.preference) -
          preferenceTieBreakWeight(bestTrack.preference);
        if (prefDiff > 0) {
          bestTrack = track;
          continue;
        }
        if (prefDiff === 0 && track.playCount > bestTrack.playCount) {
          bestTrack = track;
          continue;
        }
        if (
          prefDiff === 0 &&
          track.playCount === bestTrack.playCount &&
          track.id.localeCompare(bestTrack.id) < 0
        ) {
          bestTrack = track;
        }
      }
    }

    if (bestTrack !== null) {
      usedTrackIds.add(bestTrack.id);
      const bestCore = normalizeTrackTitleForMatch(bestTrack.metadata.title);
      if (bestCore.length > 0) {
        usedNormalizedTitles.add(bestCore);
      }
      if (externalCore.length > 0) {
        usedNormalizedTitles.add(externalCore);
      }
      matched.push({
        rank: matched.length + 1,
        track: bestTrack,
      });
    }
  }

  return matched;
}

/**
 * Fallback Top Tracks ranking used only when an artist is offline, external APIs fail, or
 * no external popularity data matched owned tracks. Ranks by personal `PlayEvent` history
 * and `liked` `Preference` (with `disliked` tracks placed last).
 */
export function rankArtistTracksByLibraryFallback(
  ownedTracks: readonly Track[],
  playStatsByTrackId?: ReadonlyMap<string, ArtistTrackPlayStat>,
  limit: number = MAX_ARTIST_TOP_TRACKS_LIMIT,
): readonly ArtistTopTrackItem[] {
  if (ownedTracks.length === 0 || limit <= 0) {
    return [];
  }

  const ranked = [...ownedTracks].sort((a, b) => {
    // Disliked tracks always sink to the bottom.
    const aDisliked = a.preference === "disliked" ? 1 : 0;
    const bDisliked = b.preference === "disliked" ? 1 : 0;
    if (aDisliked !== bDisliked) {
      return aDisliked - bDisliked;
    }

    const aStats = playStatsByTrackId?.get(a.id);
    const bStats = playStatsByTrackId?.get(b.id);
    const aPlays = Math.max(a.playCount, aStats?.playEventsCount ?? 0);
    const bPlays = Math.max(b.playCount, bStats?.playEventsCount ?? 0);
    if (bPlays !== aPlays) {
      return bPlays - aPlays;
    }

    const aSeconds = aStats?.listenedSeconds ?? 0;
    const bSeconds = bStats?.listenedSeconds ?? 0;
    if (bSeconds !== aSeconds) {
      return bSeconds - aSeconds;
    }

    const aLiked = a.preference === "liked" ? 1 : 0;
    const bLiked = b.preference === "liked" ? 1 : 0;
    if (bLiked !== aLiked) {
      return bLiked - aLiked;
    }

    const titleDiff = a.metadata.title.localeCompare(b.metadata.title, undefined, {
      sensitivity: "base",
    });
    if (titleDiff !== 0) {
      return titleDiff;
    }
    return a.id.localeCompare(b.id);
  });

  return ranked.slice(0, limit).map((track, index) => ({
    rank: index + 1,
    track,
  }));
}

/**
 * Extracts all individual artist credit names from a track's `artist` tag (primary + featured/collaborators)
 * so "Appears On" queries can detect genuine featured appearances without false substring matches.
 */
export function extractAllArtistCredits(rawArtist: string | null | undefined): readonly string[] {
  if (typeof rawArtist !== "string") {
    return [];
  }
  const trimmed = rawArtist.trim();
  if (trimmed.length === 0) {
    return [];
  }
  // Split on featured markers, semicolons, and comma-separated lists while preserving each token.
  const withoutParens = trimmed.replace(/[()[\]]/g, " ");
  const parts = withoutParens
    .split(/\s+(?:feat\.?|ft\.?|featuring|with)\s+|;\s*|,\s+|\s+&\s+|\s+x\s+/i)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const credits = new Set<string>();
  credits.add(trimmed);
  for (const part of parts) {
    credits.add(part);
  }
  return Array.from(credits);
}
