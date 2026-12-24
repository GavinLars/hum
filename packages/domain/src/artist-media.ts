import { z } from "zod";
import { normalizeArtistKey } from "./artist-top-tracks.js";
import { type ArtworkHash, ArtworkHashSchema } from "./entities.js";

const IsoDateTimeSchema = z.iso.datetime({ offset: true });
const NonEmptyStringSchema = z.string().trim().min(1);

export const MAX_ARTIST_BIO_LENGTH = 4000;
export const MAX_ARTIST_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MiB
export const MAX_ARTIST_HERO_VIDEO_BYTES = 25 * 1024 * 1024; // 25 MiB
export const DEFAULT_SIMILAR_ARTISTS_LIMIT = 12;
export const MAX_SIMILAR_ARTISTS_LIMIT = 50;
export const MAX_ARTIST_MEDIA_ENRICH_LIMIT = 500;

export const ARTIST_MEDIA_SOURCES = [
  "none",
  "deezer",
  "wikipedia",
  "theaudiodb",
  "mixed",
  "manual",
] as const;

export const ArtistMediaSourceSchema = z.enum(ARTIST_MEDIA_SOURCES);
export type ArtistMediaSource = z.infer<typeof ArtistMediaSourceSchema>;

export const SIMILAR_ARTIST_SOURCES = ["deezer", "local_features", "hybrid"] as const;
export const SimilarArtistSourceSchema = z.enum(SIMILAR_ARTIST_SOURCES);
export type SimilarArtistSource = z.infer<typeof SimilarArtistSourceSchema>;

export const ARTIST_MEDIA_ASSET_KINDS = [
  "portrait",
  "hero_image",
  "wordmark",
  "hero_video",
] as const;
export const ArtistMediaAssetKindSchema = z.enum(ARTIST_MEDIA_ASSET_KINDS);
export type ArtistMediaAssetKind = z.infer<typeof ArtistMediaAssetKindSchema>;

export const ArtistMediaVideoMimeTypeSchema = z.enum(["video/mp4"]);
export type ArtistMediaVideoMimeType = z.infer<typeof ArtistMediaVideoMimeTypeSchema>;

export const AccentHexSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, "accentHex must be a 6-digit hex color like #3b82f6")
  .transform((value) => value.toLowerCase());

/**
 * Owned similar artist returned inside `ArtistMedia.similarArtists`.
 */
export interface SimilarArtist {
  readonly artistKey: string;
  readonly displayName: string;
  readonly score: number;
  readonly source: SimilarArtistSource;
  readonly hasPortrait: boolean;
  readonly portraitUrl: string | null;
  readonly fallbackArtworkHash: ArtworkHash | null;
}

export const SimilarArtistSchema: z.ZodType<SimilarArtist> = z.strictObject({
  artistKey: NonEmptyStringSchema.max(500),
  displayName: NonEmptyStringSchema.max(500),
  score: z.number().finite().min(0).max(1),
  source: SimilarArtistSourceSchema,
  hasPortrait: z.boolean(),
  portraitUrl: NonEmptyStringSchema.max(2000).nullable(),
  fallbackArtworkHash: ArtworkHashSchema.nullable(),
});

/**
 * Editorial visuals, bio, and owned `SimilarArtist` links for an artist.
 */
export interface ArtistMedia {
  readonly artistKey: string;
  readonly displayName: string;
  readonly bio: string | null;
  readonly accentHex: string | null;
  readonly source: ArtistMediaSource;
  readonly manualOverride: boolean;
  readonly hasPortrait: boolean;
  readonly portraitUrl: string | null;
  readonly hasHeroImage: boolean;
  readonly heroImageUrl: string | null;
  readonly hasWordmark: boolean;
  readonly wordmarkUrl: string | null;
  readonly hasHeroVideo: boolean;
  readonly heroVideoUrl: string | null;
  readonly enrichedAt: string | null;
  readonly updatedAt: string;
  readonly similarArtists: readonly SimilarArtist[];
}

export const ArtistMediaSchema: z.ZodType<ArtistMedia> = z.strictObject({
  artistKey: NonEmptyStringSchema.max(500),
  displayName: NonEmptyStringSchema.max(500),
  bio: z.string().max(MAX_ARTIST_BIO_LENGTH).nullable(),
  accentHex: AccentHexSchema.nullable(),
  source: ArtistMediaSourceSchema,
  manualOverride: z.boolean(),
  hasPortrait: z.boolean(),
  portraitUrl: NonEmptyStringSchema.max(2000).nullable(),
  hasHeroImage: z.boolean(),
  heroImageUrl: NonEmptyStringSchema.max(2000).nullable(),
  hasWordmark: z.boolean(),
  wordmarkUrl: NonEmptyStringSchema.max(2000).nullable(),
  hasHeroVideo: z.boolean(),
  heroVideoUrl: NonEmptyStringSchema.max(2000).nullable(),
  enrichedAt: IsoDateTimeSchema.nullable(),
  updatedAt: IsoDateTimeSchema,
  similarArtists: z.array(SimilarArtistSchema),
});

/**
 * Admin manual override payload for `PATCH /api/admin/artists/:name/media`.
 */
export interface ArtistMediaOverrideInput {
  readonly displayName?: string | undefined;
  readonly bio?: string | null | undefined;
  readonly accentHex?: string | null | undefined;
  readonly manualOverride?: boolean | undefined;
  readonly clearPortrait?: boolean | undefined;
  readonly clearHeroImage?: boolean | undefined;
  readonly clearWordmark?: boolean | undefined;
  readonly clearHeroVideo?: boolean | undefined;
}

export const ArtistMediaOverrideInputSchema: z.ZodType<ArtistMediaOverrideInput> = z.strictObject({
  displayName: NonEmptyStringSchema.max(500).optional(),
  bio: z.string().trim().max(MAX_ARTIST_BIO_LENGTH).nullable().optional(),
  accentHex: AccentHexSchema.nullable().optional(),
  manualOverride: z.boolean().optional(),
  clearPortrait: z.boolean().optional(),
  clearHeroImage: z.boolean().optional(),
  clearWordmark: z.boolean().optional(),
  clearHeroVideo: z.boolean().optional(),
});

/**
 * Admin batch/single enrichment trigger payload for `POST /api/admin/artist-media/enrich`.
 */
export interface ArtistMediaEnrichRequest {
  readonly artist?: string | undefined;
  readonly force?: boolean | undefined;
  readonly limit?: number | undefined;
}

export const ArtistMediaEnrichRequestSchema: z.ZodType<ArtistMediaEnrichRequest> = z.strictObject({
  artist: NonEmptyStringSchema.max(500).optional(),
  force: z.boolean().optional(),
  limit: z.int().min(1).max(MAX_ARTIST_MEDIA_ENRICH_LIMIT).optional(),
});

/**
 * Result summary returned by `POST /api/admin/artist-media/enrich`.
 */
export interface ArtistMediaEnrichResult {
  readonly totalArtists: number;
  readonly processedCount: number;
  readonly enrichedCount: number;
  readonly skippedManualCount: number;
  readonly skippedExistingCount: number;
  readonly failedCount: number;
  readonly similarLinksUpdated: number;
}

export const ArtistMediaEnrichResultSchema: z.ZodType<ArtistMediaEnrichResult> = z.strictObject({
  totalArtists: z.int().nonnegative(),
  processedCount: z.int().nonnegative(),
  enrichedCount: z.int().nonnegative(),
  skippedManualCount: z.int().nonnegative(),
  skippedExistingCount: z.int().nonnegative(),
  failedCount: z.int().nonnegative(),
  similarLinksUpdated: z.int().nonnegative(),
});

/**
 * Curated dark-mode-friendly editorial palette used as a deterministic ambient tint
 * when no manual `accentHex` override is set.
 */
const EDITORIAL_ACCENT_PALETTE = [
  "#4f46e5",
  "#2563eb",
  "#0284c7",
  "#0d9488",
  "#059669",
  "#d97706",
  "#e11d48",
  "#9333ea",
  "#7c3aed",
  "#db2777",
  "#c2410c",
  "#475569",
] as const;

export function deriveEditorialAccentHex(artistKey: string): string {
  const normalized = normalizeArtistKey(artistKey);
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const index = (hash >>> 0) % EDITORIAL_ACCENT_PALETTE.length;
  return EDITORIAL_ACCENT_PALETTE[index] ?? "#4f46e5";
}

export function buildArtistMediaAssetUrl(
  displayName: string,
  kind: ArtistMediaAssetKind,
  versionTag?: string | null,
): string {
  const encodedArtist = encodeURIComponent(displayName);
  let segment: string;
  switch (kind) {
    case "portrait":
      segment = "portrait";
      break;
    case "hero_image":
      segment = "hero-image";
      break;
    case "wordmark":
      segment = "wordmark";
      break;
    case "hero_video":
      segment = "hero-video";
      break;
  }
  const suffix =
    typeof versionTag === "string" && versionTag.trim().length > 0
      ? `?v=${encodeURIComponent(versionTag.trim())}`
      : "";
  return `/api/artists/${encodedArtist}/${segment}${suffix}`;
}

export interface OwnedArtistSimilarityProfile {
  readonly artistKey: string;
  readonly genreCounts: Readonly<Record<string, number>>;
  readonly avgBpm: number | null;
  readonly avgEnergy: number | null;
  readonly avgValence: number | null;
}

export interface ComputedSimilarArtistLink {
  readonly similarArtistKey: string;
  readonly score: number;
  readonly source: SimilarArtistSource;
}

const MIN_LOCAL_SIMILARITY_THRESHOLD = 0.15;

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

function roundScore(value: number): number {
  return Math.round(clampUnit(value) * 10_000) / 10_000;
}

function computeGenreCosineSimilarity(
  left: Readonly<Record<string, number>>,
  right: Readonly<Record<string, number>>,
): number | null {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length === 0 || rightKeys.length === 0) {
    return null;
  }

  let dot = 0;
  let leftMagSq = 0;
  let rightMagSq = 0;

  for (const key of leftKeys) {
    const lv = left[key] ?? 0;
    if (lv <= 0) {
      continue;
    }
    leftMagSq += lv * lv;
    const rv = right[key] ?? 0;
    if (rv > 0) {
      dot += lv * rv;
    }
  }
  for (const key of rightKeys) {
    const rv = right[key] ?? 0;
    if (rv > 0) {
      rightMagSq += rv * rv;
    }
  }

  if (leftMagSq <= 0 || rightMagSq <= 0) {
    return null;
  }
  return clampUnit(dot / Math.sqrt(leftMagSq * rightMagSq));
}

function computeAudioFeaturesSimilarity(
  left: OwnedArtistSimilarityProfile,
  right: OwnedArtistSimilarityProfile,
): number | null {
  const diffsSq: number[] = [];

  if (left.avgBpm !== null && right.avgBpm !== null) {
    const leftBpm = clampUnit((left.avgBpm - 60) / 140);
    const rightBpm = clampUnit((right.avgBpm - 60) / 140);
    const diff = leftBpm - rightBpm;
    diffsSq.push(diff * diff);
  }
  if (left.avgEnergy !== null && right.avgEnergy !== null) {
    const diff = clampUnit(left.avgEnergy) - clampUnit(right.avgEnergy);
    diffsSq.push(diff * diff);
  }
  if (left.avgValence !== null && right.avgValence !== null) {
    const diff = clampUnit(left.avgValence) - clampUnit(right.avgValence);
    diffsSq.push(diff * diff);
  }

  if (diffsSq.length === 0) {
    return null;
  }
  const rms = Math.sqrt(diffsSq.reduce((acc, value) => acc + value, 0) / diffsSq.length);
  return clampUnit(1 - rms);
}

/**
 * Computes owned `SimilarArtist` links for `targetArtistKey` by blending matched external
 * related artist names (e.g. from Deezer) with local genre + `AudioFeatures` similarity
 * strictly across owned artists.
 */
export function computeOwnedSimilarArtists(params: {
  readonly targetArtistKey: string;
  readonly ownedArtists: readonly OwnedArtistSimilarityProfile[];
  readonly externalRelatedNames?: readonly string[] | undefined;
  readonly limit?: number | undefined;
}): readonly ComputedSimilarArtistLink[] {
  const targetKey = normalizeArtistKey(params.targetArtistKey);
  const limit = Math.max(
    0,
    Math.min(MAX_SIMILAR_ARTISTS_LIMIT, params.limit ?? DEFAULT_SIMILAR_ARTISTS_LIMIT),
  );
  if (targetKey.length === 0 || limit === 0) {
    return [];
  }

  const ownedByKey = new Map<string, OwnedArtistSimilarityProfile>();
  for (const artist of params.ownedArtists) {
    const key = normalizeArtistKey(artist.artistKey);
    if (key.length > 0 && !ownedByKey.has(key)) {
      ownedByKey.set(key, { ...artist, artistKey: key });
    }
  }

  const targetProfile = ownedByKey.get(targetKey) ?? null;

  // Map public related artist names strictly onto owned artist keys.
  const externalScoreByKey = new Map<string, number>();
  const externalNames = params.externalRelatedNames ?? [];
  let rank = 0;
  for (const rawName of externalNames) {
    const candidateKey = normalizeArtistKey(rawName);
    if (
      candidateKey.length === 0 ||
      candidateKey === targetKey ||
      !ownedByKey.has(candidateKey) ||
      externalScoreByKey.has(candidateKey)
    ) {
      continue;
    }
    const decayedScore = Math.max(0.55, 1 - rank * 0.03);
    externalScoreByKey.set(candidateKey, decayedScore);
    rank += 1;
  }

  const results: ComputedSimilarArtistLink[] = [];
  for (const [candidateKey, candidateProfile] of ownedByKey.entries()) {
    if (candidateKey === targetKey) {
      continue;
    }

    const externalScore = externalScoreByKey.get(candidateKey) ?? null;
    let localScore: number | null = null;

    if (targetProfile !== null) {
      const genreSim = computeGenreCosineSimilarity(
        targetProfile.genreCounts,
        candidateProfile.genreCounts,
      );
      const audioSim = computeAudioFeaturesSimilarity(targetProfile, candidateProfile);

      if (genreSim !== null && audioSim !== null) {
        localScore = genreSim * 0.7 + audioSim * 0.3;
      } else if (genreSim !== null) {
        localScore = genreSim;
      } else if (audioSim !== null) {
        localScore = audioSim * 0.6;
      }
    }

    if (externalScore !== null && localScore !== null && localScore >= 0.05) {
      results.push({
        similarArtistKey: candidateKey,
        score: roundScore(externalScore * 0.65 + localScore * 0.35),
        source: "hybrid",
      });
    } else if (externalScore !== null) {
      results.push({
        similarArtistKey: candidateKey,
        score: roundScore(externalScore * 0.9),
        source: "deezer",
      });
    } else if (localScore !== null && localScore >= MIN_LOCAL_SIMILARITY_THRESHOLD) {
      results.push({
        similarArtistKey: candidateKey,
        score: roundScore(localScore * 0.85),
        source: "local_features",
      });
    }
  }

  results.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return a.similarArtistKey.localeCompare(b.similarArtistKey);
  });

  return results.slice(0, limit);
}
