/**
 * Pure domain contracts and deterministic analyzers for `MetadataCleanupPlan`.
 *
 * Strictly non-destructive: plans describe SQLite `TrackMetadata` updates only
 * and never touch original audio files on disk (ADR 002).
 *
 * Invariant: Zero I/O or Node-only dependencies.
 */

import { z } from "zod";
import { extractPrimaryArtist } from "./artist.js";

const NonEmptyTrimmedStringSchema = z.string().trim().min(1);
const IsoTimestampSchema = z.string().min(1);
const ReleaseYearSchema = z.int().min(1000).max(9999);

export const MAX_CLEANUP_APPLY_ITEMS = 5000;
export const MAX_CLEANUP_HISTORY_LIMIT = 100;
export const DEFAULT_CLEANUP_HISTORY_LIMIT = 25;

export const MetadataCleanupCategorySchema = z.enum([
  "artist_alias",
  "title_cleanup",
  "year_normalization",
]);
export type MetadataCleanupCategory = z.infer<typeof MetadataCleanupCategorySchema>;

export const MetadataCleanupEditableFieldSchema = z.enum([
  "title",
  "artist",
  "album",
  "albumArtist",
  "year",
]);
export type MetadataCleanupEditableField = z.infer<typeof MetadataCleanupEditableFieldSchema>;

export const MetadataCleanupTrackSnapshotSchema = z.strictObject({
  trackId: NonEmptyTrimmedStringSchema,
  title: z.string(),
  artist: z.string().nullable(),
  album: z.string().nullable(),
  albumArtist: z.string().nullable(),
  year: ReleaseYearSchema.nullable(),
  changedFields: z.array(MetadataCleanupEditableFieldSchema).min(1).max(5).optional(),
});
export type MetadataCleanupTrackSnapshot = z.infer<typeof MetadataCleanupTrackSnapshotSchema>;

export const MetadataCleanupTrackDiffSchema = z.strictObject({
  trackId: NonEmptyTrimmedStringSchema,
  before: MetadataCleanupTrackSnapshotSchema,
  after: MetadataCleanupTrackSnapshotSchema,
});
export type MetadataCleanupTrackDiff = z.infer<typeof MetadataCleanupTrackDiffSchema>;

export const MetadataCleanupItemSchema = z.strictObject({
  id: NonEmptyTrimmedStringSchema.max(500),
  category: MetadataCleanupCategorySchema,
  summary: NonEmptyTrimmedStringSchema.max(500),
  reason: NonEmptyTrimmedStringSchema.max(300),
  beforeLabel: z.string().max(500),
  afterLabel: z.string().max(500),
  affectedTrackCount: z.int().positive(),
  changes: z.array(MetadataCleanupTrackDiffSchema).min(1),
});
export type MetadataCleanupItem = z.infer<typeof MetadataCleanupItemSchema>;

export const MetadataCleanupPlanSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  totalTrackCount: z.int().nonnegative(),
  totalItemCount: z.int().nonnegative(),
  artistAliases: z.array(MetadataCleanupItemSchema),
  titleCleanup: z.array(MetadataCleanupItemSchema),
  yearNormalization: z.array(MetadataCleanupItemSchema),
});
export type MetadataCleanupPlan = z.infer<typeof MetadataCleanupPlanSchema>;

export const CustomArtistMergeInputSchema = z
  .strictObject({
    sourceArtist: NonEmptyTrimmedStringSchema.max(300),
    targetArtist: NonEmptyTrimmedStringSchema.max(300),
  })
  .refine((val) => val.sourceArtist !== val.targetArtist, {
    message: "Source artist and target artist must be different",
    path: ["targetArtist"],
  });
export type CustomArtistMergeInput = z.infer<typeof CustomArtistMergeInputSchema>;

export const ApplyMetadataCleanupInputSchema = z
  .strictObject({
    itemIds: z.array(NonEmptyTrimmedStringSchema.max(500)).max(MAX_CLEANUP_APPLY_ITEMS).optional(),
    customArtistMerge: CustomArtistMergeInputSchema.optional(),
  })
  .refine(
    (val) =>
      (val.itemIds !== undefined && val.itemIds.length > 0) || val.customArtistMerge !== undefined,
    {
      message: "Provide at least one cleanup item ID or a custom artist merge",
    },
  );
export type ApplyMetadataCleanupInput = z.infer<typeof ApplyMetadataCleanupInputSchema>;

export const MetadataCleanupBatchSchema = z.strictObject({
  id: NonEmptyTrimmedStringSchema,
  summary: NonEmptyTrimmedStringSchema.max(500),
  affectedTrackCount: z.int().nonnegative(),
  appliedAt: IsoTimestampSchema,
});
export type MetadataCleanupBatch = z.infer<typeof MetadataCleanupBatchSchema>;

export const ApplyMetadataCleanupResultSchema = z.strictObject({
  batch: MetadataCleanupBatchSchema.nullable(),
  appliedItemCount: z.int().nonnegative(),
  updatedTrackCount: z.int().nonnegative(),
});
export type ApplyMetadataCleanupResult = z.infer<typeof ApplyMetadataCleanupResultSchema>;

export const UndoMetadataCleanupResultSchema = z.strictObject({
  batchId: NonEmptyTrimmedStringSchema,
  restoredTrackCount: z.int().nonnegative(),
  summary: NonEmptyTrimmedStringSchema.max(500),
});
export type UndoMetadataCleanupResult = z.infer<typeof UndoMetadataCleanupResultSchema>;

export interface MetadataCleanupTrackInput {
  readonly id: string;
  readonly title: string;
  readonly artist: string | null;
  readonly album: string | null;
  readonly albumArtist: string | null;
  readonly year: number | null;
}

const VARIOUS_ARTISTS_PATTERN = /^various(?:\s+artists?)?$/i;
const GENERIC_ALBUM_PATTERN = /^(?:unknown\s+album|singles?|misc|miscellaneous)$/i;
const LEADING_THE_PATTERN = /^the\s+(?=\S)/i;
const COMBINING_MARKS_PATTERN = /\p{M}+/gu;
const APOSTROPHE_PATTERN = /['’`]/g;
const NON_ALNUM_PATTERN = /[^\p{L}\p{N}]+/gu;

/**
 * Normalizes an artist name into a clustering key that collapses case,
 * diacritics, leading `"The "`, `&` vs `and`, apostrophes, and punctuation/spacing.
 */
export function normalizeArtistAliasKey(rawArtist: string): string {
  const trimmed = rawArtist.trim();
  if (trimmed.length === 0) {
    return "";
  }
  const strippedDiacritics = trimmed
    .normalize("NFKD")
    .replace(COMBINING_MARKS_PATTERN, "")
    .toLowerCase();
  const withoutThe = strippedDiacritics.replace(LEADING_THE_PATTERN, "");
  const unifiedAnd = withoutThe.replace(/\s*&\s*/g, " and ");
  const withoutApostrophes = unifiedAnd.replace(APOSTROPHE_PATTERN, "");
  return withoutApostrophes.replace(NON_ALNUM_PATTERN, " ").trim();
}

function toSnapshot(track: MetadataCleanupTrackInput): MetadataCleanupTrackSnapshot {
  return {
    trackId: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    albumArtist: track.albumArtist,
    year: track.year,
  };
}

function isMixedCase(value: string): boolean {
  return value !== value.toLowerCase() && value !== value.toUpperCase();
}

function describeArtistAliasReason(source: string, target: string): string {
  const sourceLower = source.toLowerCase();
  const targetLower = target.toLowerCase();
  if (sourceLower === targetLower) {
    return "Capitalization variant";
  }
  if (
    sourceLower.replace(LEADING_THE_PATTERN, "") === targetLower.replace(LEADING_THE_PATTERN, "")
  ) {
    return 'Leading "The " variant';
  }
  return "Punctuation or spacing variant";
}

/**
 * Clusters likely duplicate artist spellings across `artist` and `albumArtist`
 * and recommends merging each non-canonical variant into the most common spelling.
 */
export function analyzeArtistAliases(
  tracks: readonly MetadataCleanupTrackInput[],
): readonly MetadataCleanupItem[] {
  const countsByExact = new Map<string, number>();
  const clusterVariants = new Map<string, Set<string>>();

  for (const track of tracks) {
    const seenOnTrack = new Set<string>();
    const rawValues = [track.artist, track.albumArtist];
    for (const raw of rawValues) {
      const trimmed = raw?.trim() ?? "";
      if (trimmed.length === 0 || VARIOUS_ARTISTS_PATTERN.test(trimmed)) {
        continue;
      }
      if (seenOnTrack.has(trimmed)) {
        continue;
      }
      seenOnTrack.add(trimmed);
      countsByExact.set(trimmed, (countsByExact.get(trimmed) ?? 0) + 1);
      const key = normalizeArtistAliasKey(trimmed);
      if (key.length === 0) {
        continue;
      }
      let bucket = clusterVariants.get(key);
      if (!bucket) {
        bucket = new Set<string>();
        clusterVariants.set(key, bucket);
      }
      bucket.add(trimmed);
    }
  }

  const items: MetadataCleanupItem[] = [];

  for (const variants of clusterVariants.values()) {
    if (variants.size < 2) {
      continue;
    }

    const sortedVariants = [...variants].sort((a, b) => {
      const countDiff = (countsByExact.get(b) ?? 0) - (countsByExact.get(a) ?? 0);
      if (countDiff !== 0) {
        return countDiff;
      }
      const mixedDiff = Number(isMixedCase(b)) - Number(isMixedCase(a));
      if (mixedDiff !== 0) {
        return mixedDiff;
      }
      return a.localeCompare(b);
    });

    const canonical = sortedVariants[0];
    if (!canonical) {
      continue;
    }

    for (let i = 1; i < sortedVariants.length; i += 1) {
      const source = sortedVariants[i];
      if (!source) {
        continue;
      }
      const changes = buildCustomArtistMergeDiffs(tracks, source, canonical);
      if (changes.length === 0) {
        continue;
      }
      const reason = describeArtistAliasReason(source, canonical);
      items.push({
        id: `artist_alias:${encodeURIComponent(source)}->${encodeURIComponent(canonical)}`,
        category: "artist_alias",
        summary: `Merge "${source}" into "${canonical}"`,
        reason,
        beforeLabel: source,
        afterLabel: canonical,
        affectedTrackCount: changes.length,
        changes,
      });
    }
  }

  return items.sort(
    (a, b) =>
      b.affectedTrackCount - a.affectedTrackCount || a.beforeLabel.localeCompare(b.beforeLabel),
  );
}

/**
 * Builds deterministic per-track diffs for merging an exact trimmed `sourceArtist`
 * into `targetArtist` across both `artist` and `albumArtist`.
 */
export function buildCustomArtistMergeDiffs(
  tracks: readonly MetadataCleanupTrackInput[],
  sourceArtist: string,
  targetArtist: string,
): MetadataCleanupTrackDiff[] {
  const trimmedSource = sourceArtist.trim();
  const trimmedTarget = targetArtist.trim();
  if (trimmedSource.length === 0 || trimmedTarget.length === 0 || trimmedSource === trimmedTarget) {
    return [];
  }

  const diffs: MetadataCleanupTrackDiff[] = [];
  for (const track of tracks) {
    const matchesArtist = track.artist !== null && track.artist.trim() === trimmedSource;
    const matchesAlbumArtist =
      track.albumArtist !== null && track.albumArtist.trim() === trimmedSource;
    if (!matchesArtist && !matchesAlbumArtist) {
      continue;
    }
    const before = toSnapshot(track);
    const after: MetadataCleanupTrackSnapshot = {
      ...before,
      artist: matchesArtist ? trimmedTarget : before.artist,
      albumArtist: matchesAlbumArtist ? trimmedTarget : before.albumArtist,
    };
    diffs.push({
      trackId: track.id,
      before,
      after,
    });
  }
  return diffs;
}

/**
 * Legitimate parenthetical/bracketed markers that must NEVER be stripped as rip clutter.
 */
const PROTECTED_TITLE_SEGMENT_PATTERN =
  /\b(?:feat\.?|ft\.?|featuring|live|acoustic|remix|mix|edit|version|demo|unplugged|instrumental|karaoke|radio|clean|explicit|deluxe|bonus|interlude|intro|outro|reprise|cover|tribute|stripped|orchestral|symphonic|extended|club|dub|vip|bootleg|mashup|pt\.?|part)\b/i;

/**
 * Explicit allowlist of rip-clutter inner texts inside trailing `(...)` or `[...]`.
 */
const RIP_CLUTTER_INNER_PATTERNS: readonly RegExp[] = [
  /^official(?:\s+(?:hd|4k))?(?:\s+music)?\s+video$/i,
  /^official\s+audio$/i,
  /^official\s+lyric(?:s)?\s+video$/i,
  /^official\s+visualizer$/i,
  /^music\s+video$/i,
  /^lyric(?:s)?\s+video$/i,
  /^lyrics?$/i,
  /^audio(?:\s+only)?$/i,
  /^visualizer$/i,
  /^(?:full\s+)?(?:hd|hq|4k|1080p|720p)$/i,
  /^remastered(?:\s+(?:in\s+)?(?:19|20)\d{2})?$/i,
  /^(?:19|20)\d{2}\s+remaster(?:ed)?$/i,
];

const TRAILING_PAREN_OR_BRACKET_PATTERN = /\s*(?:\(([^()]+)\)|\[([^\[\]]+)\])\s*$/;

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isRipClutterSegment(innerText: string): boolean {
  const trimmed = innerText.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (PROTECTED_TITLE_SEGMENT_PATTERN.test(trimmed)) {
    return false;
  }
  return RIP_CLUTTER_INNER_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export interface CleanedTrackTitleResult {
  readonly cleanedTitle: string;
  readonly strippedArtistPrefix: boolean;
  readonly strippedClutterTags: readonly string[];
}

/**
 * Proposes a cleaned track title by stripping leading `"<artist> - "` prefixes
 * and trailing rip clutter while preserving legitimate parentheticals.
 */
export function cleanTrackTitleMetadata(
  title: string,
  artist: string | null,
  albumArtist: string | null,
): CleanedTrackTitleResult {
  const originalTrimmed = title.trim();
  if (originalTrimmed.length === 0) {
    return {
      cleanedTitle: title,
      strippedArtistPrefix: false,
      strippedClutterTags: [],
    };
  }

  let candidate = originalTrimmed;
  let strippedArtistPrefix = false;

  // 1. Strip leading "<artist> - " or "<albumArtist> - " prefix.
  const artistCandidates: string[] = [];
  const rawArtists = [artist, albumArtist, extractPrimaryArtist(artist, albumArtist)];
  for (const raw of rawArtists) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && !VARIOUS_ARTISTS_PATTERN.test(trimmed)) {
      if (!artistCandidates.some((existing) => existing.toLowerCase() === trimmed.toLowerCase())) {
        artistCandidates.push(trimmed);
      }
    }
  }
  // Try longest artist candidate first so full names match before shorter prefixes.
  artistCandidates.sort((a, b) => b.length - a.length);

  for (const artistCandidate of artistCandidates) {
    const prefixRegex = new RegExp(`^${escapeRegExp(artistCandidate)}\\s+[-–—]\\s+(.+)$`, "i");
    const match = prefixRegex.exec(candidate);
    if (match?.[1]) {
      const remainder = match[1].trim();
      if (remainder.length > 0 && /[\p{L}\p{N}]/u.test(remainder)) {
        candidate = remainder;
        strippedArtistPrefix = true;
        break;
      }
    }
  }

  // 2. Iteratively strip trailing rip-clutter parentheticals / brackets.
  const strippedClutterTags: string[] = [];
  while (true) {
    const match = TRAILING_PAREN_OR_BRACKET_PATTERN.exec(candidate);
    if (!match) {
      break;
    }
    const inner = match[1] ?? match[2] ?? "";
    if (!isRipClutterSegment(inner)) {
      break;
    }
    const remainder = candidate.slice(0, match.index).trim();
    if (remainder.length === 0 || !/[\p{L}\p{N}]/u.test(remainder)) {
      break;
    }
    strippedClutterTags.unshift(match[0].trim());
    candidate = remainder;
  }

  const normalizedCandidate = candidate.replace(/\s{2,}/g, " ").trim();
  if (normalizedCandidate.length === 0) {
    return {
      cleanedTitle: title,
      strippedArtistPrefix: false,
      strippedClutterTags: [],
    };
  }

  return {
    cleanedTitle: normalizedCandidate,
    strippedArtistPrefix,
    strippedClutterTags,
  };
}

/**
 * Scans tracks for `"Artist - "` title prefixes and trailing rip-clutter tags.
 */
export function analyzeTitleCleanup(
  tracks: readonly MetadataCleanupTrackInput[],
): readonly MetadataCleanupItem[] {
  const items: MetadataCleanupItem[] = [];

  for (const track of tracks) {
    const result = cleanTrackTitleMetadata(track.title, track.artist, track.albumArtist);
    if (result.cleanedTitle === track.title) {
      continue;
    }

    const reasons: string[] = [];
    if (result.strippedArtistPrefix) {
      reasons.push('Stripped "Artist - " prefix');
    }
    if (result.strippedClutterTags.length > 0) {
      reasons.push(`Stripped ${result.strippedClutterTags.join(" ")}`);
    }
    const reason = reasons.length > 0 ? reasons.join(" · ") : "Cleaned title whitespace";
    const before = toSnapshot(track);
    const after: MetadataCleanupTrackSnapshot = {
      ...before,
      title: result.cleanedTitle,
    };

    items.push({
      id: `title_cleanup:${track.id}`,
      category: "title_cleanup",
      summary: `Clean title for "${track.title}"`,
      reason,
      beforeLabel: track.title,
      afterLabel: result.cleanedTitle,
      affectedTrackCount: 1,
      changes: [{ trackId: track.id, before, after }],
    });
  }

  return items.sort((a, b) => a.beforeLabel.localeCompare(b.beforeLabel));
}

const CONSENSUS_MIN_RATIO = 0.75;
const OUTLIER_MIN_CONSENSUS_COUNT = 3;

/**
 * Detects albums with missing track years alongside a consensus sibling year,
 * or single/minority outlier years contradicting a strong album consensus.
 */
export function analyzeYearNormalization(
  tracks: readonly MetadataCleanupTrackInput[],
): readonly MetadataCleanupItem[] {
  const albumGroups = new Map<
    string,
    {
      displayArtist: string;
      displayAlbum: string;
      tracks: MetadataCleanupTrackInput[];
    }
  >();

  for (const track of tracks) {
    const trimmedAlbum = track.album?.trim() ?? "";
    if (trimmedAlbum.length === 0 || GENERIC_ALBUM_PATTERN.test(trimmedAlbum)) {
      continue;
    }
    const primaryArtist = extractPrimaryArtist(track.artist, track.albumArtist);
    const artistKey = normalizeArtistAliasKey(primaryArtist);
    const albumKey = trimmedAlbum.toLowerCase();
    const groupKey = `${artistKey}::${albumKey}`;

    let group = albumGroups.get(groupKey);
    if (!group) {
      group = {
        displayArtist: primaryArtist.length > 0 ? primaryArtist : "Unknown Artist",
        displayAlbum: trimmedAlbum,
        tracks: [],
      };
      albumGroups.set(groupKey, group);
    }
    group.tracks.push(track);
  }

  const items: MetadataCleanupItem[] = [];

  for (const [groupKey, group] of albumGroups.entries()) {
    if (group.tracks.length < 2) {
      continue;
    }

    const yearCounts = new Map<number, number>();
    let tracksWithYear = 0;
    for (const track of group.tracks) {
      if (track.year !== null) {
        tracksWithYear += 1;
        yearCounts.set(track.year, (yearCounts.get(track.year) ?? 0) + 1);
      }
    }

    if (tracksWithYear === 0) {
      continue;
    }

    const sortedYears = [...yearCounts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    const topEntry = sortedYears[0];
    if (!topEntry) {
      continue;
    }
    const [consensusYear, consensusCount] = topEntry;

    // Require strict plurality (no tie for top year).
    const secondEntry = sortedYears[1];
    if (secondEntry && secondEntry[1] === consensusCount) {
      continue;
    }

    const consensusRatio = consensusCount / tracksWithYear;
    if (consensusRatio < CONSENSUS_MIN_RATIO) {
      continue;
    }

    const allowOutlierFix = consensusCount >= OUTLIER_MIN_CONSENSUS_COUNT;
    const changes: MetadataCleanupTrackDiff[] = [];
    let missingCount = 0;
    const outlierYears = new Set<number>();

    for (const track of group.tracks) {
      if (track.year === null) {
        missingCount += 1;
        const before = toSnapshot(track);
        changes.push({
          trackId: track.id,
          before,
          after: { ...before, year: consensusYear },
        });
      } else if (allowOutlierFix && track.year !== consensusYear) {
        outlierYears.add(track.year);
        const before = toSnapshot(track);
        changes.push({
          trackId: track.id,
          before,
          after: { ...before, year: consensusYear },
        });
      }
    }

    if (changes.length === 0) {
      continue;
    }

    const beforeParts: string[] = [];
    if (missingCount > 0) {
      beforeParts.push(`Missing (${missingCount})`);
    }
    if (outlierYears.size > 0) {
      beforeParts.push([...outlierYears].sort((a, b) => a - b).join(", "));
    }

    const reasonParts: string[] = [];
    if (missingCount > 0) {
      reasonParts.push(
        `Fill ${missingCount} missing ${missingCount === 1 ? "track" : "tracks"} from album consensus`,
      );
    }
    if (outlierYears.size > 0) {
      const outlierCount = changes.length - missingCount;
      reasonParts.push(
        `Fix ${outlierCount} outlier ${outlierCount === 1 ? "year" : "years"} (${consensusCount}/${tracksWithYear} tracks say ${consensusYear})`,
      );
    }

    items.push({
      id: `year_normalization:${encodeURIComponent(groupKey)}`,
      category: "year_normalization",
      summary: `${group.displayAlbum} — ${group.displayArtist}`,
      reason: reasonParts.join(" · "),
      beforeLabel: beforeParts.join(" / "),
      afterLabel: String(consensusYear),
      affectedTrackCount: changes.length,
      changes,
    });
  }

  return items.sort(
    (a, b) => b.affectedTrackCount - a.affectedTrackCount || a.summary.localeCompare(b.summary),
  );
}

/**
 * Computes a complete `MetadataCleanupPlan` across all three pure analyzers.
 */
export function buildMetadataCleanupPlan(
  tracks: readonly MetadataCleanupTrackInput[],
  generatedAt = new Date().toISOString(),
): MetadataCleanupPlan {
  const artistAliases = [...analyzeArtistAliases(tracks)];
  const titleCleanup = [...analyzeTitleCleanup(tracks)];
  const yearNormalization = [...analyzeYearNormalization(tracks)];

  return {
    generatedAt,
    totalTrackCount: tracks.length,
    totalItemCount: artistAliases.length + titleCleanup.length + yearNormalization.length,
    artistAliases,
    titleCleanup,
    yearNormalization,
  };
}
