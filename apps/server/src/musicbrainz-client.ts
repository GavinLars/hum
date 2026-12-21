import type { AlbumTrackPosition } from "@hum/db";
import {
  cleanAlbumTitleForLookup,
  cleanTrackTitleForLookup,
  normalizeMusicBrainzTags,
  parseReleaseYear,
} from "@hum/domain";
import { z } from "zod";

export const MIN_ACCEPTABLE_MATCH_SCORE = 70;
export const MAX_RETRY_AFTER_MS = 30_000;
export const BACKOFF_JITTER_RATIO = 0.25;
export const RELEASE_GROUP_SEARCH_LIMIT = 5;

const MusicBrainzTagSchema = z.object({
  name: z.string(),
  count: z.number().optional(),
});

const MusicBrainzReleaseGroupSchema = z.object({
  id: z.string().optional(),
  score: z.number().optional(),
  title: z.string().optional(),
  "primary-type": z.string().nullable().optional(),
  "secondary-types": z.array(z.string()).optional(),
  "first-release-date": z.string().nullable().optional(),
  tags: z.array(MusicBrainzTagSchema).optional(),
});

export const MusicBrainzReleaseGroupSearchResponseSchema = z.object({
  "release-groups": z.array(MusicBrainzReleaseGroupSchema).optional(),
});

const MusicBrainzReleaseSchema = z.object({
  id: z.string().optional(),
  score: z.number().optional(),
  title: z.string().optional(),
  date: z.string().nullable().optional(),
  "release-group": MusicBrainzReleaseGroupSchema.optional(),
  tags: z.array(MusicBrainzTagSchema).optional(),
});

export const MusicBrainzReleaseSearchResponseSchema = z.object({
  releases: z.array(MusicBrainzReleaseSchema).optional(),
});

const MusicBrainzMediaTrackSchema = z.object({
  position: z.number().optional(),
  number: z.string().optional(),
  title: z.string().optional(),
  recording: z.object({ title: z.string().optional() }).optional(),
});

const MusicBrainzMediaSchema = z.object({
  position: z.number().optional(),
  tracks: z.array(MusicBrainzMediaTrackSchema).optional(),
});

export const MusicBrainzReleaseDetailResponseSchema = z.object({
  id: z.string().optional(),
  status: z.string().optional(),
  media: z.array(MusicBrainzMediaSchema).optional(),
});

export const MusicBrainzReleaseBrowseResponseSchema = z.object({
  releases: z.array(MusicBrainzReleaseDetailResponseSchema).optional(),
});

export type MusicBrainzReleaseGroup = z.infer<typeof MusicBrainzReleaseGroupSchema>;
export type MusicBrainzRelease = z.infer<typeof MusicBrainzReleaseSchema>;
export type MusicBrainzReleaseDetail = z.infer<typeof MusicBrainzReleaseDetailResponseSchema>;

export interface MusicBrainzResolvedMetadata {
  readonly year: number | null;
  readonly genres: readonly string[];
  readonly releaseGroupId?: string | null | undefined;
  readonly releaseId?: string | null | undefined;
}

const PENALIZED_SECONDARY_TYPES = new Set([
  "compilation",
  "live",
  "remix",
  "dj-mix",
  "mixtape/street",
]);

function escapeLucenePhrase(value: string): string {
  return value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .trim();
}

export function buildReleaseGroupQuery(cleanedArtist: string, cleanedAlbum: string): string {
  return `releasegroup:"${escapeLucenePhrase(cleanedAlbum)}" AND artist:"${escapeLucenePhrase(cleanedArtist)}"`;
}

export function buildReleaseQuery(cleanedArtist: string, cleanedTitle: string): string {
  return `release:"${escapeLucenePhrase(cleanedTitle)}" AND artist:"${escapeLucenePhrase(cleanedArtist)}"`;
}

export function parseRetryAfterMs(
  headerValue: string | null,
  nowTimestampMs: number,
): number | null {
  if (!headerValue) {
    return null;
  }
  const trimmed = headerValue.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(MAX_RETRY_AFTER_MS, seconds * 1000);
    }
    return null;
  }
  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    const deltaMs = parsedDateMs - nowTimestampMs;
    if (deltaMs > 0) {
      return Math.min(MAX_RETRY_AFTER_MS, Math.ceil(deltaMs));
    }
  }
  return null;
}

export interface BackoffDelayInput {
  readonly retryIndex: number;
  readonly baseBackoffMs: number;
  readonly maxBackoffMs: number;
  readonly minRequestIntervalMs: number;
  readonly retryAfterMs: number | null;
  readonly randomValue: number;
}

export function computeBackoffDelayMs(input: BackoffDelayInput): number {
  const exponentialMs = Math.min(input.maxBackoffMs, input.baseBackoffMs * 2 ** input.retryIndex);
  const clampedRandom = Number.isFinite(input.randomValue)
    ? Math.min(1, Math.max(0, input.randomValue))
    : 0;
  const jitteredMs = Math.min(
    input.maxBackoffMs,
    Math.round(exponentialMs * (1 + clampedRandom * BACKOFF_JITTER_RATIO)),
  );
  const floorMs = Math.max(input.minRequestIntervalMs, jitteredMs);
  if (input.retryAfterMs !== null) {
    return Math.min(
      Math.max(input.maxBackoffMs, MAX_RETRY_AFTER_MS),
      Math.max(floorMs, input.retryAfterMs),
    );
  }
  return floorMs;
}

function scoreReleaseMetadata(params: {
  readonly mbScore: number;
  readonly primaryType: string;
  readonly secondaryTypes: readonly string[];
  readonly year: number | null;
  readonly genres: readonly string[];
  readonly candidateTitle: string;
  readonly normalizedExpected: string;
}): number {
  let rank = params.mbScore;
  if (params.primaryType === "album") {
    rank += 8;
  } else if (params.primaryType === "ep") {
    rank += 3;
  } else if (params.primaryType === "single") {
    rank += 2;
  }

  if (
    params.secondaryTypes.some((type) => PENALIZED_SECONDARY_TYPES.has(type.trim().toLowerCase()))
  ) {
    rank -= 10;
  }

  if (params.year !== null) {
    rank += 5;
  }
  if (params.genres.length > 0) {
    rank += 3;
  }
  if (params.candidateTitle.length > 0 && params.candidateTitle === params.normalizedExpected) {
    rank += 4;
  }

  return rank;
}

export function selectBestReleaseGroup(
  releaseGroups: readonly MusicBrainzReleaseGroup[],
  expectedAlbumTitle: string,
): MusicBrainzResolvedMetadata | null {
  const normalizedExpected = cleanAlbumTitleForLookup(expectedAlbumTitle).trim().toLowerCase();

  let bestRank = Number.NEGATIVE_INFINITY;
  let bestResult: MusicBrainzResolvedMetadata | null = null;

  for (const group of releaseGroups) {
    const mbScore = group.score ?? 100;
    if (!Number.isFinite(mbScore) || mbScore < MIN_ACCEPTABLE_MATCH_SCORE) {
      continue;
    }

    const year = parseReleaseYear(group["first-release-date"]);
    const genres = normalizeMusicBrainzTags(group.tags ?? []);
    if (year === null && genres.length === 0) {
      continue;
    }

    const rank = scoreReleaseMetadata({
      mbScore,
      primaryType: group["primary-type"]?.trim().toLowerCase() ?? "",
      secondaryTypes: group["secondary-types"] ?? [],
      year,
      genres,
      candidateTitle: group.title?.trim().toLowerCase() ?? "",
      normalizedExpected,
    });

    if (rank > bestRank) {
      bestRank = rank;
      const releaseGroupId = group.id?.trim();
      bestResult = {
        year,
        genres,
        releaseGroupId: releaseGroupId && releaseGroupId.length > 0 ? releaseGroupId : null,
      };
    }
  }

  return bestResult;
}

export function selectBestRelease(
  releases: readonly MusicBrainzRelease[],
  expectedTitle: string,
): MusicBrainzResolvedMetadata | null {
  const normalizedExpected = cleanTrackTitleForLookup(expectedTitle).trim().toLowerCase();

  let bestRank = Number.NEGATIVE_INFINITY;
  let bestResult: MusicBrainzResolvedMetadata | null = null;

  for (const release of releases) {
    const mbScore = release.score ?? 100;
    if (!Number.isFinite(mbScore) || mbScore < MIN_ACCEPTABLE_MATCH_SCORE) {
      continue;
    }

    const group = release["release-group"];
    const year = parseReleaseYear(group?.["first-release-date"]) ?? parseReleaseYear(release.date);
    const combinedTags = [...(group?.tags ?? []), ...(release.tags ?? [])];
    const genres = normalizeMusicBrainzTags(combinedTags);
    if (year === null && genres.length === 0) {
      continue;
    }

    const rank = scoreReleaseMetadata({
      mbScore,
      primaryType: group?.["primary-type"]?.trim().toLowerCase() ?? "",
      secondaryTypes: group?.["secondary-types"] ?? [],
      year,
      genres,
      candidateTitle: (release.title ?? group?.title ?? "").trim().toLowerCase(),
      normalizedExpected,
    });

    if (rank > bestRank) {
      bestRank = rank;
      const releaseId = release.id?.trim();
      const releaseGroupId = group?.id?.trim();
      bestResult = {
        year,
        genres,
        releaseId: releaseId && releaseId.length > 0 ? releaseId : null,
        releaseGroupId: releaseGroupId && releaseGroupId.length > 0 ? releaseGroupId : null,
      };
    }
  }

  return bestResult;
}

/**
 * Extracts ordered `{ title, discNumber, trackNumber }` positions from a MusicBrainz release detail.
 * Preserves explicit per-disc `medium.position` and `track.position` values so multi-disc albums
 * sort canonically by `(discNumber, trackNumber)` and render clean disc headers.
 */
export function extractTrackPositionsFromRelease(
  release: MusicBrainzReleaseDetail,
): readonly AlbumTrackPosition[] {
  const mediaList = release.media ?? [];
  if (mediaList.length === 0) {
    return [];
  }

  const orderedMedia = [...mediaList].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const positions: AlbumTrackPosition[] = [];

  for (let mediaIdx = 0; mediaIdx < orderedMedia.length; mediaIdx += 1) {
    const medium = orderedMedia[mediaIdx];
    if (!medium) {
      continue;
    }
    const rawDiscPos = medium.position;
    const discNumber =
      typeof rawDiscPos === "number" &&
      Number.isInteger(rawDiscPos) &&
      rawDiscPos >= 1 &&
      rawDiscPos <= 999
        ? rawDiscPos
        : mediaIdx + 1;

    const orderedTracks = [...(medium.tracks ?? [])].sort(
      (a, b) => (a.position ?? 0) - (b.position ?? 0),
    );
    let discTrackIndex = 0;
    for (const track of orderedTracks) {
      discTrackIndex += 1;
      const rawTitle = (track.title ?? track.recording?.title ?? "").trim();
      if (rawTitle.length === 0) {
        continue;
      }
      const rawPos = track.position;
      const validPos =
        typeof rawPos === "number" && Number.isInteger(rawPos) && rawPos >= 1 && rawPos <= 9999
          ? rawPos
          : null;
      const trackNumber = validPos ?? discTrackIndex;
      if (trackNumber >= 1 && trackNumber <= 9999) {
        positions.push({
          title: rawTitle.slice(0, 500),
          discNumber,
          trackNumber,
        });
      }
    }
  }

  return positions;
}

/**
 * Picks the best candidate release tracklist from a MusicBrainz browse response,
 * preferring Official releases with complete track listings.
 */
export function selectBestReleaseTrackPositions(
  releases: readonly MusicBrainzReleaseDetail[],
): readonly AlbumTrackPosition[] {
  let bestScore = -1;
  let bestPositions: readonly AlbumTrackPosition[] = [];

  for (const release of releases) {
    const positions = extractTrackPositionsFromRelease(release);
    if (positions.length === 0) {
      continue;
    }
    const isOfficial = release.status?.trim().toLowerCase() === "official";
    const score = (isOfficial ? 10_000 : 0) + positions.length;
    if (score > bestScore) {
      bestScore = score;
      bestPositions = positions;
    }
  }

  return bestPositions;
}
