import { z } from "zod";
import type { Preference } from "./entities.js";
import { CrossfadeSecondsSchema } from "./profile.js";

export const HIDE_LIVE_RECORDINGS_SETTING_KEY = "library.hideLiveRecordings";

export const LibrarySettingsSchema = z.strictObject({
  hideLiveRecordings: z.boolean(),
  familyMode: z.boolean().default(false),
});

export type LibrarySettings = z.infer<typeof LibrarySettingsSchema>;

export const LibrarySettingsStatusSchema = z.strictObject({
  hideLiveRecordings: z.boolean(),
  hiddenLiveTrackCount: z.int().nonnegative(),
  likedLiveTrackCount: z.int().nonnegative(),
  familyMode: z.boolean().default(false),
  explicitTrackCount: z.int().nonnegative().default(0),
  cleanedTrackCount: z.int().nonnegative().default(0),
  uncleanedExplicitTrackCount: z.int().nonnegative().default(0),
  crossfadeSeconds: CrossfadeSecondsSchema.default(0),
  smartCrossfade: z.boolean().default(true),
});

export type LibrarySettingsStatus = z.infer<typeof LibrarySettingsStatusSchema>;

export const UpdateLibrarySettingsInputSchema = z
  .strictObject({
    hideLiveRecordings: z.boolean().optional(),
    familyMode: z.boolean().optional(),
    crossfadeSeconds: CrossfadeSecondsSchema.optional(),
    smartCrossfade: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one library setting field must be provided",
  });

export type UpdateLibrarySettingsInput = z.infer<typeof UpdateLibrarySettingsInputSchema>;

export interface LiveRecordingTarget {
  readonly title: string;
  readonly album?: string | null | undefined;
}

/**
 * Parenthetical or bracketed live tags such as:
 * - (Live), [Live]
 * - (Live at Red Rocks), [Live from Madison Square Garden]
 * - (Live London Sessions / 2013), (Live Projekt Revolution 2002)
 * - (Recorded Live at ...), (Acoustic Live), (BBC Radio 1 Live)
 *
 * Intentionally avoids mid-parenthetical producer/remix names like "(Amp Live Reanimation)".
 */
const PARENTHETICAL_LIVE_PATTERN =
  /(?:\(|\[)\s*(?:(?:recorded|acoustic|unplugged|bonus|studio|bbc(?:\s+radio\s+\d)?)\s+)?live(?:\s*(?:\)|\])|[\s\-–—:/,|@][^)\]]*(?:\)|\]))/i;

/**
 * Parenthetical/bracketed Unplugged tags like "(Unplugged)" or "[MTV Unplugged]".
 */
const PARENTHETICAL_UNPLUGGED_PATTERN =
  /(?:\(|\[)\s*(?:mtv\s+)?unplugged(?:\s*(?:\)|\])|[\s\-–—:/,|@][^)\]]*(?:\)|\]))/i;

/**
 * Delimited suffix/segment tags outside parentheses such as:
 * - "Song - Live"
 * - "Song - Live Version"
 * - "Song — Live Acoustic"
 * - "Song / Live at Red Rocks"
 * - "Song - Live 2023"
 */
const DELIMITED_LIVE_SUFFIX_PATTERN =
  /(?:^|\s)[-–—|/]\s*(?:recorded\s+)?live(?:\s*(?:$|[-–—|/,:@(\[]|\b(?:at|from|in|on|version|ver\.?|acoustic|session|sessions|recording|recorded|performance|concert|tour|unplugged|set|show|broadcast|radio|festival|medley|bonus|edit|mix|19\d\d|20\d\d)\b))/i;

/**
 * Standalone live recording phrases with word boundaries.
 */
const STANDALONE_LIVE_PHRASE_PATTERNS: readonly RegExp[] = [
  /\bmtv\s+unplugged\b/i,
  /\btiny\s+desk(?:\s+concert)?\b/i,
  /\bbbc\s+(?:radio\s+\d\s+)?live(?:\s+lounge)?\b/i,
  /\blive\s+(?:session|sessions|version|acoustic|recording|recordings|performance|performances|concert|concerts|lounge|bootleg|bootlegs)\b/i,
  /\brecorded\s+live\b/i,
  /\blive\s+(?:at|from)\s+\S+/i,
];

/**
 * "Live in <place/year>" and "Live on <show>" with false-positive guards for common
 * studio-song idioms like "Live in the Moment", "Live in Peace", or "Live on the Edge".
 */
const LIVE_IN_PATTERN =
  /\blive\s+in\s+(?!the\s+(?:moment|past|present|dark|light|shadows)\b|peace\b|fear\b|harmony\b|love\b|vain\b|denial\b|silence\b|darkness\b|color\b|colour\b|hope\b|truth\b|sin\b|hell\b|heaven\b|dreams\b|my\s+head\b|your\s+head\b|a\s+(?:dream|world)\b|this\s+world\b)\S+/i;

const LIVE_ON_PATTERN =
  /\blive\s+on\s+(?!the\s+edge\b|forever\b|my\s+own\b|your\s+own\b|our\s+own\b|their\s+own\b|borrowed\s+time\b|love\b|hope\b|air\b|a\s+prayer\b)\S+/i;

function matchesLiveRecordingText(rawText: string | null | undefined): boolean {
  if (typeof rawText !== "string") {
    return false;
  }
  const text = rawText.trim();
  if (text.length === 0) {
    return false;
  }

  if (PARENTHETICAL_LIVE_PATTERN.test(text) || PARENTHETICAL_UNPLUGGED_PATTERN.test(text)) {
    return true;
  }
  if (DELIMITED_LIVE_SUFFIX_PATTERN.test(text)) {
    return true;
  }
  for (const pattern of STANDALONE_LIVE_PHRASE_PATTERNS) {
    if (pattern.test(text)) {
      return true;
    }
  }
  if (LIVE_IN_PATTERN.test(text) || LIVE_ON_PATTERN.test(text)) {
    return true;
  }

  return false;
}

/**
 * Canonical detector for live concert/session recordings based on Track title and album.
 * Uses strict word/delimiter boundaries to avoid false positives on studio titles such as
 * "Alive", "Live Forever", "Stayin' Alive", "Livin' on a Prayer", or "Delivery".
 */
export function isLiveRecordingTrack(target: LiveRecordingTarget): boolean {
  return matchesLiveRecordingText(target.title) || matchesLiveRecordingText(target.album);
}

/**
 * Canonical liked-override visibility predicate:
 * A track is hidden only when `hideLiveRecordings` is enabled AND it is detected as a live
 * recording AND its Preference is NOT `"liked"`.
 */
export function shouldHideLiveRecordingTrack(
  target: LiveRecordingTarget & { readonly preference: Preference },
  hideLiveRecordings: boolean,
): boolean {
  if (!hideLiveRecordings) {
    return false;
  }
  if (target.preference === "liked") {
    return false;
  }
  return isLiveRecordingTrack(target);
}
