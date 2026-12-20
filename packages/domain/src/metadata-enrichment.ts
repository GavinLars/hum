import { z } from "zod";
import { extractPrimaryArtist } from "./artist.js";

const IsoDateTimeSchema = z.iso.datetime({ offset: true });

export const MetadataEnrichmentStateSchema = z.enum(["idle", "running", "completed"]);
export type MetadataEnrichmentState = z.infer<typeof MetadataEnrichmentStateSchema>;

export interface MetadataEnrichmentStatus {
  readonly state: MetadataEnrichmentState;
  readonly totalAlbums: number;
  readonly processedAlbums: number;
  readonly updatedTracks: number;
  readonly skippedAlbums: number;
  readonly failedAlbums: number;
  readonly attempted: number;
  readonly enriched: number;
  readonly stillMissed: number;
  readonly overwrite: boolean;
  readonly retryMissed: boolean;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

export const MetadataEnrichmentStatusSchema: z.ZodType<MetadataEnrichmentStatus> = z.strictObject({
  state: MetadataEnrichmentStateSchema,
  totalAlbums: z.int().nonnegative(),
  processedAlbums: z.int().nonnegative(),
  updatedTracks: z.int().nonnegative(),
  skippedAlbums: z.int().nonnegative(),
  failedAlbums: z.int().nonnegative(),
  attempted: z.int().nonnegative(),
  enriched: z.int().nonnegative(),
  stillMissed: z.int().nonnegative(),
  overwrite: z.boolean(),
  retryMissed: z.boolean(),
  startedAt: IsoDateTimeSchema.nullable(),
  finishedAt: IsoDateTimeSchema.nullable(),
});

export interface MusicBrainzTagInput {
  readonly name: string;
  readonly count?: number | undefined;
}

export const DEFAULT_MAX_ENRICHED_GENRES = 3;

const RELEASE_YEAR_PATTERN = /^(\d{4})(?:-\d{2}(?:-\d{2})?)?$/;
const MIN_VALID_RELEASE_YEAR = 1800;
const MAX_VALID_RELEASE_YEAR = 2100;

/**
 * Parses a MusicBrainz `first-release-date` string (e.g. `"1980"`, `"1980-07"`, `"1980-07-25"`)
 * into a validated 4-digit release year, or `null` if missing or invalid.
 */
export function parseReleaseYear(rawDate: string | null | undefined): number | null {
  if (typeof rawDate !== "string") {
    return null;
  }
  const trimmed = rawDate.trim();
  const match = RELEASE_YEAR_PATTERN.exec(trimmed);
  if (!match) {
    return null;
  }
  const yearText = match[1];
  if (yearText === undefined) {
    return null;
  }
  const year = Number.parseInt(yearText, 10);
  if (!Number.isInteger(year) || year < MIN_VALID_RELEASE_YEAR || year > MAX_VALID_RELEASE_YEAR) {
    return null;
  }
  return year;
}

/**
 * Strips common remaster/edition/explicit/featured-artist suffixes in parentheses, brackets, or
 * trailing dash segments from an album or track title before querying MusicBrainz so original
 * studio releases match accurately while keeping SQLite `TrackMetadata` untouched.
 */
const EDITION_NOISE_CORE =
  "(?:(?:\\d{4}\\s+)?remaster(?:ed)?(?:\\s+\\d{4})?(?:\\s+(?:version|edition))?|(?:super\\s+|digital\\s+|complete\\s+)?deluxe(?:\\s+(?:edition|version))?|expanded(?:\\s+(?:edition|version))?|(?:special|standard|collector'?s|legacy|platinum|tour|international|target\\s+exclusive|apple\\s+music)\\s+(?:edition|version)|(?:\\d+(?:st|nd|rd|th)\\s+)?anniversary(?:\\s+(?:edition|version))?|bonus\\s+track(?:s)?(?:\\s+(?:version|edition))?|(?:explicit|clean)(?:\\s+(?:version|edition))?|reissue|single|ep|(?:disc|cd)\\s*\\d+|official\\s+(?:audio|video|music\\s+video|lyric\\s+video))";

const PAREN_EDITION_SUFFIX_PATTERN = new RegExp(
  `\\s*[([]\\s*(?:${EDITION_NOISE_CORE}|(?:feat\\.?|ft\\.?|featuring|with)\\s+[^)\\]]+)\\s*[)\\]]\\s*$`,
  "i",
);

const DASH_EDITION_SUFFIX_PATTERN = new RegExp(`\\s+[-–—]\\s+${EDITION_NOISE_CORE}\\s*$`, "i");

const BARE_FEAT_SUFFIX_PATTERN = /\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i;

const TRACK_PAREN_NOISE_SUFFIX_PATTERN =
  /\s*[([]\s*(?:radio\s+edit|single\s+version|album\s+version|original\s+mix|mono|stereo|live|acoustic|audio|video|lyric\s+video)\s*[)\]]\s*$/i;

const TRACK_DASH_NOISE_SUFFIX_PATTERN =
  /\s+[-–—]\s+(?:radio\s+edit|single\s+version|album\s+version|original\s+mix|mono|stereo|live|acoustic)\s*$/i;

const ARTIST_CHANNEL_NOISE_SUFFIX_PATTERN = /(?:\s+[-–—]\s+topic|\s*[([]\s*official\s*[)\]])\s*$/i;

function stripTrailingPatterns(input: string, patterns: readonly RegExp[]): string {
  const original = input.trim().replace(/\s+/g, " ");
  let current = original;
  while (current.length > 0) {
    let next = current;
    for (const pattern of patterns) {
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
  return current.length > 0 ? current : original;
}

export function cleanAlbumTitleForLookup(album: string): string {
  return stripTrailingPatterns(album, [
    PAREN_EDITION_SUFFIX_PATTERN,
    DASH_EDITION_SUFFIX_PATTERN,
    BARE_FEAT_SUFFIX_PATTERN,
  ]);
}

/**
 * Strips common edition, explicit, radio-edit, and featured-artist noise suffixes from a Track
 * title before querying MusicBrainz release fallback lookups.
 */
export function cleanTrackTitleForLookup(title: string): string {
  return stripTrailingPatterns(title, [
    PAREN_EDITION_SUFFIX_PATTERN,
    TRACK_PAREN_NOISE_SUFFIX_PATTERN,
    DASH_EDITION_SUFFIX_PATTERN,
    TRACK_DASH_NOISE_SUFFIX_PATTERN,
    BARE_FEAT_SUFFIX_PATTERN,
  ]);
}

/**
 * Normalizes an artist name for MusicBrainz lookup by removing channel noise (e.g. ` - Topic`)
 * and featured/collaborator suffixes while preserving canonical comma-containing artist names.
 */
export function cleanArtistForLookup(artist: string): string {
  const original = artist.trim().replace(/\s+/g, " ");
  if (original.length === 0) {
    return "";
  }
  const withoutChannelNoise = stripTrailingPatterns(original, [
    ARTIST_CHANNEL_NOISE_SUFFIX_PATTERN,
  ]);
  const primary = extractPrimaryArtist(withoutChannelNoise);
  const cleaned = (primary.length > 0 ? primary : withoutChannelNoise).replace(/\s+/g, " ").trim();
  return cleaned.length > 0 ? cleaned : original;
}

export const GENERIC_GENRE_VALUES = ["music", "unknown", "unknown genre"] as const;
const GENERIC_GENRE_NAMES = new Set<string>(GENERIC_GENRE_VALUES);

/**
 * Returns true if a single genre string is empty or a generic placeholder such as `"Music"`.
 */
export function isGenericGenre(genre: string): boolean {
  const normalized = genre.trim().toLowerCase();
  return normalized.length === 0 || GENERIC_GENRE_NAMES.has(normalized);
}

/**
 * Returns true when a Track has no genres or only generic placeholder genres (e.g. `["Music"]`),
 * meaning MusicBrainz enrichment may replace them without overwriting user-customized genres.
 */
export function hasOnlyGenericOrEmptyGenres(genres: readonly string[]): boolean {
  return genres.every((genre) => isGenericGenre(genre));
}

/**
 * Canonical mapping from normalized lowercase MusicBrainz tags to clean display genres.
 * Unrecognized noise tags (nationalities, decades, "seen live", etc.) are omitted.
 */
const CANONICAL_GENRE_MAP: Readonly<Record<string, string>> = {
  // Rock & Alternative
  rock: "Rock",
  "classic rock": "Classic Rock",
  "hard rock": "Hard Rock",
  "arena rock": "Rock",
  "album rock": "Rock",
  "blues rock": "Blues Rock",
  "blues-rock": "Blues Rock",
  "southern rock": "Southern Rock",
  "garage rock": "Garage Rock",
  "psychedelic rock": "Psychedelic Rock",
  "psych rock": "Psychedelic Rock",
  "progressive rock": "Progressive Rock",
  "prog rock": "Progressive Rock",
  "folk rock": "Folk Rock",
  "soft rock": "Soft Rock",
  "glam rock": "Glam Rock",
  "surf rock": "Surf Rock",
  "stoner rock": "Stoner Rock",
  "post-rock": "Post-Rock",
  "post rock": "Post-Rock",
  "art rock": "Art Rock",
  "heartland rock": "Rock",
  "roots rock": "Rock",
  "country rock": "Country Rock",
  "pop rock": "Pop Rock",
  "pop-rock": "Pop Rock",
  "rock and roll": "Rock",
  "rock & roll": "Rock",
  "rock n roll": "Rock",
  "rock 'n' roll": "Rock",
  alternative: "Alternative",
  "alternative rock": "Alternative",
  "alt rock": "Alternative",
  "alt-rock": "Alternative",
  "indie rock": "Indie Rock",
  indie: "Indie",
  "indie pop": "Indie Pop",
  "indie folk": "Indie Folk",
  grunge: "Grunge",
  britpop: "Britpop",
  shoegaze: "Shoegaze",
  "new wave": "New Wave",
  punk: "Punk",
  "punk rock": "Punk",
  "pop punk": "Pop Punk",
  "pop-punk": "Pop Punk",
  "post-punk": "Post-Punk",
  "post punk": "Post-Punk",
  "hardcore punk": "Punk",
  "skate punk": "Punk",
  emo: "Emo",
  "rap rock": "Rock",

  // Metal
  metal: "Metal",
  "heavy metal": "Metal",
  "thrash metal": "Metal",
  "nu metal": "Metal",
  "nu-metal": "Metal",
  "alternative metal": "Metal",
  "alt metal": "Metal",
  "rap metal": "Metal",
  "progressive metal": "Metal",
  "prog metal": "Metal",
  "death metal": "Metal",
  "black metal": "Metal",
  "doom metal": "Metal",
  "power metal": "Metal",
  metalcore: "Metal",
  "industrial metal": "Metal",
  "glam metal": "Hard Rock",
  "hair metal": "Hard Rock",
  "speed metal": "Metal",
  "groove metal": "Metal",
  "sludge metal": "Metal",
  "symphonic metal": "Metal",

  // Pop
  pop: "Pop",
  "synth-pop": "Pop",
  synthpop: "Pop",
  electropop: "Pop",
  "dance-pop": "Pop",
  "dance pop": "Pop",
  "dream pop": "Pop",
  "art pop": "Pop",
  "chamber pop": "Pop",
  "power pop": "Pop Rock",
  "k-pop": "Pop",
  kpop: "Pop",
  "j-pop": "Pop",
  jpop: "Pop",
  "teen pop": "Pop",
  "bubblegum pop": "Pop",
  hyperpop: "Pop",
  "adult contemporary": "Pop",
  disco: "Disco",

  // Hip-Hop, R&B, Soul, Funk
  "hip-hop": "Hip-Hop",
  "hip hop": "Hip-Hop",
  hiphop: "Hip-Hop",
  rap: "Hip-Hop",
  trap: "Hip-Hop",
  "boom bap": "Hip-Hop",
  "east coast hip hop": "Hip-Hop",
  "west coast hip hop": "Hip-Hop",
  "southern hip hop": "Hip-Hop",
  "gangsta rap": "Hip-Hop",
  "conscious hip hop": "Hip-Hop",
  "alternative hip hop": "Hip-Hop",
  "pop rap": "Hip-Hop",
  "r&b": "R&B",
  rnb: "R&B",
  "rhythm and blues": "R&B",
  "rhythm & blues": "R&B",
  "contemporary r&b": "R&B",
  "neo soul": "Soul",
  "neo-soul": "Soul",
  soul: "Soul",
  motown: "Soul",
  funk: "Funk",
  gospel: "Gospel",

  // Electronic & Dance
  electronic: "Electronic",
  electronica: "Electronic",
  edm: "Electronic",
  electro: "Electronic",
  industrial: "Electronic",
  idm: "Electronic",
  synthwave: "Electronic",
  chillwave: "Electronic",
  downtempo: "Electronic",
  "trip-hop": "Electronic",
  "trip hop": "Electronic",
  dubstep: "Electronic",
  "drum and bass": "Electronic",
  "drum & bass": "Electronic",
  dnb: "Electronic",
  techno: "Electronic",
  trance: "Electronic",
  breakbeat: "Electronic",
  "uk garage": "Electronic",
  dance: "Dance",
  club: "Dance",
  house: "House",
  "deep house": "House",
  "tech house": "House",
  "progressive house": "House",
  ambient: "Ambient",
  "lo-fi": "Lo-Fi",
  lofi: "Lo-Fi",
  "lo fi": "Lo-Fi",

  // Country, Folk, Blues, Jazz
  country: "Country",
  "country pop": "Country",
  "alt-country": "Country",
  "alternative country": "Country",
  "outlaw country": "Country",
  "contemporary country": "Country",
  bluegrass: "Country",
  americana: "Country",
  folk: "Folk",
  "contemporary folk": "Folk",
  "singer-songwriter": "Folk",
  acoustic: "Folk",
  blues: "Blues",
  jazz: "Jazz",
  "smooth jazz": "Jazz",
  "jazz fusion": "Jazz",
  bebop: "Jazz",
  swing: "Jazz",
  "bossa nova": "Jazz",
  "big band": "Jazz",

  // Reggae, Latin, Classical, Soundtrack
  reggae: "Reggae",
  ska: "Reggae",
  dub: "Reggae",
  dancehall: "Reggae",
  latin: "Latin",
  "latin pop": "Latin",
  reggaeton: "Latin",
  salsa: "Latin",
  bachata: "Latin",
  flamenco: "Latin",
  afrobeats: "Afrobeats",
  afrobeat: "Afrobeats",
  classical: "Classical",
  orchestral: "Classical",
  baroque: "Classical",
  opera: "Classical",
  soundtrack: "Soundtrack",
  "film score": "Soundtrack",
  score: "Soundtrack",
  musical: "Soundtrack",
};

function normalizeTagLookupKey(rawTag: string): string {
  return rawTag.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Maps a single raw MusicBrainz tag name to a canonical display genre, or `null` if the tag
 * is not a recognized musical genre (e.g., `"80s"`, `"australian"`, `"seen live"`).
 */
export function normalizeMusicBrainzGenre(rawTag: string): string | null {
  const key = normalizeTagLookupKey(rawTag);
  if (key.length === 0) {
    return null;
  }
  return CANONICAL_GENRE_MAP[key] ?? null;
}

/**
 * Aggregates, scores, and deduplicates MusicBrainz tags into up to `maxGenres` clean
 * canonical genres ordered by vote weight descending (with deterministic alphabetical tie-breaking).
 */
export function normalizeMusicBrainzTags(
  tags: readonly MusicBrainzTagInput[],
  maxGenres: number = DEFAULT_MAX_ENRICHED_GENRES,
): readonly string[] {
  const cappedLimit = Math.max(0, Math.trunc(maxGenres));
  if (cappedLimit === 0 || tags.length === 0) {
    return [];
  }

  const weights = new Map<string, number>();
  for (const tag of tags) {
    const rawCount = tag.count;
    const weight = rawCount === undefined ? 1 : rawCount;
    if (!Number.isFinite(weight) || weight <= 0) {
      continue;
    }
    const canonical = normalizeMusicBrainzGenre(tag.name);
    if (canonical === null) {
      continue;
    }
    weights.set(canonical, (weights.get(canonical) ?? 0) + weight);
  }

  return Array.from(weights.entries())
    .sort((a, b) => {
      if (b[1] !== a[1]) {
        return b[1] - a[1];
      }
      return a[0].localeCompare(b[0]);
    })
    .slice(0, cappedLimit)
    .map(([genre]) => genre);
}
