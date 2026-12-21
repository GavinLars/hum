import { z } from "zod";
import { normalizeArtistKey, normalizeTrackTitleForMatch } from "./artist-top-tracks.js";
import { extractPrimaryArtist } from "./artist.js";
import { RelativePathSchema, type Track, TrackSchema } from "./entities.js";

const IsoDateTimeSchema = z.iso.datetime({ offset: true });
const NonEmptyStringSchema = z.string().trim().min(1);

export const FAMILY_MODE_SETTING_KEY = "library.familyMode";

/**
 * Advisory classification on a Track (`'explicit' | 'clean' | 'unknown'`).
 */
export const ContentRatingSchema = z.enum(["explicit", "clean", "unknown"]);
export type ContentRating = z.infer<typeof ContentRatingSchema>;

/**
 * Origin of a Track's ContentRating (`'tag' | 'lyrics' | 'manual' | 'unknown'`).
 */
export const ContentRatingSourceSchema = z.enum(["tag", "lyrics", "manual", "unknown"]);
export type ContentRatingSource = z.infer<typeof ContentRatingSourceSchema>;

/**
 * Discriminant for how a CleanVariant provides clean audio.
 */
export const CleanVariantKindSchema = z.enum(["linked_track", "generated_audio"]);
export type CleanVariantKind = z.infer<typeof CleanVariantKindSchema>;

/**
 * Active audio variant requested for streaming or offline caching.
 */
export const StreamAudioVariantSchema = z.enum(["original", "clean"]);
export type StreamAudioVariant = z.infer<typeof StreamAudioVariantSchema>;

/**
 * Discriminated input payload for linking or registering a CleanVariant.
 */
export const CleanVariantInputSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("linked_track"),
    linkedTrackId: NonEmptyStringSchema.max(200),
  }),
  z.strictObject({
    kind: z.literal("generated_audio"),
    generatedAudioPath: RelativePathSchema,
  }),
]);
export type CleanVariantInput = z.infer<typeof CleanVariantInputSchema>;

/**
 * Persisted non-destructive CleanVariant record mapped 1:1 to an explicit Track.
 */
export const CleanVariantSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    trackId: NonEmptyStringSchema,
    kind: z.literal("linked_track"),
    linkedTrackId: NonEmptyStringSchema,
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  }),
  z.strictObject({
    trackId: NonEmptyStringSchema,
    kind: z.literal("generated_audio"),
    generatedAudioPath: RelativePathSchema,
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  }),
]);
export type CleanVariant = z.infer<typeof CleanVariantSchema>;

export const FamilyModeStatusSchema = z.strictObject({
  familyMode: z.boolean(),
  explicitTrackCount: z.int().nonnegative(),
  cleanedTrackCount: z.int().nonnegative(),
  uncleanedExplicitTrackCount: z.int().nonnegative(),
  linkedVariantCount: z.int().nonnegative(),
  generatedVariantCount: z.int().nonnegative(),
  unknownRatingCount: z.int().nonnegative(),
});
export type FamilyModeStatus = z.infer<typeof FamilyModeStatusSchema>;

export const FamilyModeReviewFilterSchema = z.enum(["all", "needs_clean", "cleaned"]);
export type FamilyModeReviewFilter = z.infer<typeof FamilyModeReviewFilterSchema>;

export const ExplicitTrackReviewItemSchema = z.strictObject({
  track: TrackSchema,
  cleanVariant: CleanVariantSchema.nullable(),
  linkedTrack: TrackSchema.nullable(),
  suggestedCleanTrack: TrackSchema.nullable(),
});
export type ExplicitTrackReviewItem = z.infer<typeof ExplicitTrackReviewItemSchema>;

export const FamilyModeReviewResponseSchema = z.strictObject({
  items: z.array(ExplicitTrackReviewItemSchema),
  totalCount: z.int().nonnegative(),
  status: FamilyModeStatusSchema,
});
export type FamilyModeReviewResponse = z.infer<typeof FamilyModeReviewResponseSchema>;

export const LyricsProfanityScanResultSchema = z.strictObject({
  scannedCount: z.int().nonnegative(),
  markedExplicitCount: z.int().nonnegative(),
  markedCleanCount: z.int().nonnegative(),
  skippedManualCount: z.int().nonnegative(),
});
export type LyricsProfanityScanResult = z.infer<typeof LyricsProfanityScanResultSchema>;

export const ExternalCleanReleaseSourceSchema = z.enum(["itunes", "musicbrainz", "none"]);
export type ExternalCleanReleaseSource = z.infer<typeof ExternalCleanReleaseSourceSchema>;

export const ExternalCleanReleaseCandidateSchema = z.strictObject({
  title: NonEmptyStringSchema.max(500),
  artist: NonEmptyStringSchema.max(500),
  album: z.string().max(500).nullable(),
  releaseYear: z.int().min(1000).max(9999).nullable(),
  storeUrl: z.string().max(2000).nullable(),
  explicitness: z.enum(["cleaned", "notExplicit", "radioEdit"]),
});
export type ExternalCleanReleaseCandidate = z.infer<typeof ExternalCleanReleaseCandidateSchema>;

export const ExternalCleanReleaseLookupResultSchema = z.strictObject({
  trackId: NonEmptyStringSchema,
  source: ExternalCleanReleaseSourceSchema,
  found: z.boolean(),
  candidates: z.array(ExternalCleanReleaseCandidateSchema),
});
export type ExternalCleanReleaseLookupResult = z.infer<
  typeof ExternalCleanReleaseLookupResultSchema
>;

export interface ProfanityDetectionResult {
  readonly isExplicit: boolean;
  readonly matchedTerms: readonly string[];
}

export function isTrackExplicit(track: Pick<Track, "contentRating">): boolean {
  return track.contentRating === "explicit";
}

export function hasTrackCleanVariant(track: Pick<Track, "cleanVariantKind">): boolean {
  return track.cleanVariantKind === "linked_track" || track.cleanVariantKind === "generated_audio";
}

/**
 * Returns true when FamilyMode is active and the Track is explicit without a CleanVariant.
 */
export function isTrackHiddenInFamilyMode(
  track: Pick<Track, "contentRating" | "cleanVariantKind">,
  familyMode: boolean,
): boolean {
  if (!familyMode) {
    return false;
  }
  return isTrackExplicit(track) && !hasTrackCleanVariant(track);
}

/**
 * Returns true when FamilyMode is active and the Track will transparently swap to its CleanVariant.
 */
export function isTrackCleanSwappedInFamilyMode(
  track: Pick<Track, "contentRating" | "cleanVariantKind">,
  familyMode: boolean,
): boolean {
  if (!familyMode) {
    return false;
  }
  return isTrackExplicit(track) && hasTrackCleanVariant(track);
}

/**
 * Resolves the active StreamAudioVariant (`'clean'` vs `'original'`) for a Track.
 */
export function resolveTrackAudioVariant(
  track: Pick<Track, "contentRating" | "cleanVariantKind">,
  familyMode: boolean,
): StreamAudioVariant {
  return isTrackCleanSwappedInFamilyMode(track, familyMode) ? "clean" : "original";
}

/**
 * Strips synced LRC line timestamps (`[mm:ss.xx]`) and enhanced word timestamps (`<mm:ss.xx>`)
 * plus metadata header lines (`[ar:...]`, `[ti:...]`) before profanity analysis.
 */
function stripLrcMarkupForScan(rawText: string): string {
  const lines = rawText.split(/\r?\n/);
  const cleanedLines: string[] = [];
  for (const line of lines) {
    // Skip LRC metadata headers like [ar:Artist], [ti:Title], [al:Album], [by:Author]
    if (/^\s*\[(?:ar|ti|al|au|by|length|offset|re|ve):[^\]]*\]\s*$/i.test(line)) {
      continue;
    }
    const withoutTimestamps = line
      .replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g, " ")
      .replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, " ");
    cleanedLines.push(withoutTimestamps);
  }
  return cleanedLines.join("\n");
}

interface ProfanityPatternEntry {
  readonly label: string;
  readonly pattern: RegExp;
}

/**
 * Strict word-boundary explicit profanity patterns.
 * Intentionally excludes ambiguous substrings (no Scunthorpe false positives like "classic",
 * "assassin", "cocktail", "peacock", "dickens", "shutter", "shirt", "bass", "grass", "pass").
 */
const EXPLICIT_LYRICS_PATTERNS: readonly ProfanityPatternEntry[] = [
  {
    label: "fuck",
    pattern: /\b(?:mother)?fuck(?:er|ers|ed|ing|in'?|s|ed-?up|wit|head|face|boy|boi|tard)?\b/i,
  },
  {
    label: "shit",
    pattern:
      /\b(?:bull|horse|dip|bat|dog|ape|chicken)?shit(?:s|ty|tier|tiest|ting|ted|head|show|hole)?\b/i,
  },
  {
    label: "bitch",
    pattern: /\b(?:son\s+of\s+a\s+)?bitch(?:es|ed|ing|in'?|y)?\b/i,
  },
  {
    label: "asshole",
    pattern: /\basshole(?:s)?\b/i,
  },
  {
    label: "cunt",
    pattern: /\bcunt(?:s)?\b/i,
  },
  {
    label: "pussy",
    pattern: /\bpussy\b/i,
  },
  {
    label: "cock",
    pattern: /\bcock(?:s|sucker|suckers)?\b/i,
  },
  {
    label: "dick",
    pattern: /\bdick(?:s|head|heads)\b/i,
  },
  {
    label: "whore",
    pattern: /\bwhore(?:s)?\b/i,
  },
  {
    label: "slut",
    pattern: /\bslut(?:s|ty)?\b/i,
  },
  {
    label: "n-word",
    pattern: /\bnigg(?:a|as|az|er|ers)\b/i,
  },
  {
    label: "f-slur",
    pattern: /\bfaggot(?:s)?\b/i,
  },
  {
    label: "goddamn",
    pattern: /\bgoddamn(?:ed|it)?\b/i,
  },
  {
    label: "bastard",
    pattern: /\bbastard(?:s)?\b/i,
  },
  {
    label: "mf",
    pattern: /\bmuthafuck(?:a|as|er|ers|ing|in'?)?\b/i,
  },
];

/**
 * Pure profanity detector over plain or synced LRC lyrics with word-boundary guards.
 */
export function detectExplicitLyrics(
  rawLyrics: string | null | undefined,
): ProfanityDetectionResult {
  if (typeof rawLyrics !== "string") {
    return { isExplicit: false, matchedTerms: [] };
  }
  const stripped = stripLrcMarkupForScan(rawLyrics).trim();
  if (stripped.length === 0) {
    return { isExplicit: false, matchedTerms: [] };
  }

  // Normalize curly apostrophes to straight apostrophes for consistent boundary matching.
  const normalized = stripped.replace(/[\u2018\u2019]/g, "'");
  const matchedTerms: string[] = [];

  for (const entry of EXPLICIT_LYRICS_PATTERNS) {
    if (entry.pattern.test(normalized)) {
      matchedTerms.push(entry.label);
    }
  }

  return {
    isExplicit: matchedTerms.length > 0,
    matchedTerms,
  };
}

/**
 * Matches clean-version indicators in a Track title or album name:
 * `(Clean)`, `[Clean Version]`, `(Radio Edit)`, `- Clean`, `- Radio Edit`, `(Edited)`, etc.
 */
const CLEAN_MARKER_PATTERN =
  /(?:\(|\[)\s*(?:clean(?:\s+(?:version|edit|radio\s+edit|mix|ver\.?))?|radio\s+edit|edited(?:\s+version)?|censored(?:\s+version)?)\s*(?:\)|\])|(?:^|\s)[-–—|/]\s*(?:clean(?:\s+(?:version|edit|radio\s+edit))?|radio\s+edit|edited(?:\s+version)?)(?:\s*$)/i;

const EXPLICIT_MARKER_PATTERN =
  /(?:\(|\[)\s*(?:explicit(?:\s+(?:version|edit|mix))?|dirty(?:\s+(?:version|edit))?|uncensored)\s*(?:\)|\])|(?:^|\s)[-–—|/]\s*(?:explicit(?:\s+version)?|dirty(?:\s+version)?|uncensored)(?:\s*$)/i;

export function hasCleanVersionMarker(title: string, album?: string | null): boolean {
  if (CLEAN_MARKER_PATTERN.test(title)) {
    return true;
  }
  if (typeof album === "string" && album.trim().length > 0 && CLEAN_MARKER_PATTERN.test(album)) {
    return true;
  }
  return false;
}

export function hasExplicitVersionMarker(title: string, album?: string | null): boolean {
  if (EXPLICIT_MARKER_PATTERN.test(title)) {
    return true;
  }
  if (typeof album === "string" && album.trim().length > 0 && EXPLICIT_MARKER_PATTERN.test(album)) {
    return true;
  }
  return false;
}

/**
 * Normalizes a Track title for pairing an explicit Track with its owned clean counterpart,
 * stripping both clean/radio-edit/explicit markers and standard edition suffixes.
 */
export function normalizeTrackTitleForCleanPair(title: string): string {
  const withoutMarkers = title
    .replace(CLEAN_MARKER_PATTERN, " ")
    .replace(EXPLICIT_MARKER_PATTERN, " ")
    .trim();
  return normalizeTrackTitleForMatch(withoutMarkers);
}

export interface CleanPairCandidateMatch {
  readonly track: Track;
  readonly score: number;
  readonly hasExplicitCleanMarker: boolean;
}

/**
 * Finds and ranks owned clean-track candidates in the library matching an explicit Track
 * by primary artist + normalized base title.
 */
export function findOwnedCleanVariantCandidates(
  explicitTrack: Track,
  libraryTracks: readonly Track[],
): readonly CleanPairCandidateMatch[] {
  const targetTitle = normalizeTrackTitleForCleanPair(explicitTrack.metadata.title);
  if (targetTitle.length === 0) {
    return [];
  }
  const targetArtistKey = normalizeArtistKey(
    extractPrimaryArtist(explicitTrack.metadata.artist, explicitTrack.metadata.albumArtist),
  );

  const matches: CleanPairCandidateMatch[] = [];

  for (const candidate of libraryTracks) {
    if (candidate.id === explicitTrack.id || candidate.missing) {
      continue;
    }
    if (candidate.contentRating === "explicit") {
      continue;
    }
    if (hasExplicitVersionMarker(candidate.metadata.title, candidate.metadata.album)) {
      continue;
    }

    const candidateTitle = normalizeTrackTitleForCleanPair(candidate.metadata.title);
    if (candidateTitle !== targetTitle) {
      continue;
    }

    const candidateArtistKey = normalizeArtistKey(
      extractPrimaryArtist(candidate.metadata.artist, candidate.metadata.albumArtist),
    );
    if (targetArtistKey.length > 0 && candidateArtistKey !== targetArtistKey) {
      continue;
    }

    const hasMarker = hasCleanVersionMarker(candidate.metadata.title, candidate.metadata.album);
    const isMarkedClean = candidate.contentRating === "clean";
    // Require either an explicit clean/radio-edit marker or a clean contentRating so we never
    // blindly suggest a random duplicate explicit rip whose rating happens to be 'unknown'.
    if (!hasMarker && !isMarkedClean) {
      continue;
    }

    let score = 0;
    if (hasMarker) {
      score += 100;
    }
    if (isMarkedClean) {
      score += 60;
    }
    const durationDiff = Math.abs(candidate.durationSeconds - explicitTrack.durationSeconds);
    if (durationDiff <= 5) {
      score += 25;
    } else if (durationDiff <= 20) {
      score += 10;
    }

    matches.push({
      track: candidate,
      score,
      hasExplicitCleanMarker: hasMarker,
    });
  }

  return matches.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return a.track.metadata.title.localeCompare(b.track.metadata.title);
  });
}
