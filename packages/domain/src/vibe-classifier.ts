import { z } from "zod";
import { type AudioFeatures, estimateHeuristicAudioFeatures } from "./audio-features.js";
import type { EqBands } from "./eq.js";
import { VIBE_IDS, type VibeId, VibeIdSchema } from "./vibe-id.js";
import { EXCLUDED_SEASONAL_GENRE_TERMS } from "./vibe.js";

const IsoDateTimeSchema = z.iso.datetime({ offset: true });
const NonEmptyStringSchema = z.string().trim().min(1);

/**
 * Provenance of a `track_tags` row: `'manual'` (user-assigned) or `'auto'` (classifier-assigned).
 */
export const TrackTagSourceSchema = z.enum(["manual", "auto"]);
export type TrackTagSource = z.infer<typeof TrackTagSourceSchema>;

/**
 * Explicit user override state for a canonical `Vibe` on a `Track`.
 * - `'pinned'`: user manually added the Vibe tag; auto-tagging will never remove it.
 * - `'suppressed'`: user manually removed the Vibe tag; auto-tagging will never re-add it.
 */
export const TrackVibeOverrideStateSchema = z.enum(["pinned", "suppressed"]);
export type TrackVibeOverrideState = z.infer<typeof TrackVibeOverrideStateSchema>;

export interface TrackVibeOverride {
  readonly trackId: string;
  readonly vibeId: VibeId;
  readonly state: TrackVibeOverrideState;
  readonly updatedAt: string;
}

export const TrackVibeOverrideSchema: z.ZodType<TrackVibeOverride> = z.strictObject({
  trackId: NonEmptyStringSchema,
  vibeId: VibeIdSchema,
  state: TrackVibeOverrideStateSchema,
  updatedAt: IsoDateTimeSchema,
});

/**
 * Minimum confidence score [0, 1] required for `classifyTrackVibes` to assign a canonical Vibe.
 */
export const AUTO_VIBE_CONFIDENCE_THRESHOLD = 0.55;

export interface VibeClassifierTrackInput {
  readonly title?: string | null | undefined;
  readonly album?: string | null | undefined;
  readonly durationSeconds: number;
  readonly genres: readonly string[];
}

export interface VibeClassifierAnalysisInput {
  readonly integratedLufs?: number | null | undefined;
  readonly autoEqBands?: EqBands | null | undefined;
  readonly audioFeatures?: AudioFeatures | null | undefined;
}

export interface VibeAssignmentScore {
  readonly vibeId: VibeId;
  readonly score: number;
}

export const VibeAssignmentScoreSchema: z.ZodType<VibeAssignmentScore> = z.strictObject({
  vibeId: VibeIdSchema,
  score: z.number().finite().min(0).max(1),
});

export interface ClassifyTrackVibesResult {
  readonly assignments: readonly VibeAssignmentScore[];
  readonly vibeIds: readonly VibeId[];
  readonly allScores: Readonly<Record<VibeId, number>>;
}

export interface AutoTagVibesRequest {
  readonly dryRun?: boolean | undefined;
  readonly onlyUntagged?: boolean | undefined;
}

export const AutoTagVibesRequestSchema: z.ZodType<AutoTagVibesRequest> = z.strictObject({
  dryRun: z.boolean().optional(),
  onlyUntagged: z.boolean().optional(),
});

export interface VibeCoverageStat {
  readonly vibeId: VibeId;
  readonly totalCount: number;
  readonly autoCount: number;
  readonly manualCount: number;
  readonly suppressedCount: number;
}

export const VibeCoverageStatSchema: z.ZodType<VibeCoverageStat> = z.strictObject({
  vibeId: VibeIdSchema,
  totalCount: z.int().nonnegative(),
  autoCount: z.int().nonnegative(),
  manualCount: z.int().nonnegative(),
  suppressedCount: z.int().nonnegative(),
});

export interface AutoTagVibesStatus {
  readonly totalTracks: number;
  readonly taggedTrackCount: number;
  readonly untaggedTrackCount: number;
  readonly autoTaggedTrackCount: number;
  readonly manualTaggedTrackCount: number;
  readonly pinnedOverrideCount: number;
  readonly suppressedOverrideCount: number;
  readonly perVibe: readonly VibeCoverageStat[];
}

export const AutoTagVibesStatusSchema: z.ZodType<AutoTagVibesStatus> = z.strictObject({
  totalTracks: z.int().nonnegative(),
  taggedTrackCount: z.int().nonnegative(),
  untaggedTrackCount: z.int().nonnegative(),
  autoTaggedTrackCount: z.int().nonnegative(),
  manualTaggedTrackCount: z.int().nonnegative(),
  pinnedOverrideCount: z.int().nonnegative(),
  suppressedOverrideCount: z.int().nonnegative(),
  perVibe: z.array(VibeCoverageStatSchema).length(VIBE_IDS.length),
});

export interface AutoTagVibeSample {
  readonly trackId: string;
  readonly title: string;
  readonly artist: string | null;
  readonly assignedVibes: readonly VibeId[];
  readonly removedVibes: readonly VibeId[];
}

export const AutoTagVibeSampleSchema: z.ZodType<AutoTagVibeSample> = z.strictObject({
  trackId: NonEmptyStringSchema,
  title: NonEmptyStringSchema.max(500),
  artist: NonEmptyStringSchema.max(500).nullable(),
  assignedVibes: z.array(VibeIdSchema).max(VIBE_IDS.length),
  removedVibes: z.array(VibeIdSchema).max(VIBE_IDS.length),
});

const PerVibeCountsSchema: z.ZodType<Readonly<Record<VibeId, number>>> = z.strictObject({
  car: z.int().nonnegative(),
  flight: z.int().nonnegative(),
  focus: z.int().nonnegative(),
  gym: z.int().nonnegative(),
  "late-night": z.int().nonnegative(),
  chill: z.int().nonnegative(),
  hype: z.int().nonnegative(),
});

export interface AutoTagVibesResult {
  readonly dryRun: boolean;
  readonly onlyUntagged: boolean;
  readonly evaluatedTrackCount: number;
  readonly updatedTrackCount: number;
  readonly addedAssignmentCount: number;
  readonly removedAssignmentCount: number;
  readonly skippedPinnedCount: number;
  readonly skippedSuppressedCount: number;
  readonly perVibeAssignedCounts: Readonly<Record<VibeId, number>>;
  readonly samples: readonly AutoTagVibeSample[];
  readonly status: AutoTagVibesStatus;
}

export const AutoTagVibesResultSchema: z.ZodType<AutoTagVibesResult> = z.strictObject({
  dryRun: z.boolean(),
  onlyUntagged: z.boolean(),
  evaluatedTrackCount: z.int().nonnegative(),
  updatedTrackCount: z.int().nonnegative(),
  addedAssignmentCount: z.int().nonnegative(),
  removedAssignmentCount: z.int().nonnegative(),
  skippedPinnedCount: z.int().nonnegative(),
  skippedSuppressedCount: z.int().nonnegative(),
  perVibeAssignedCounts: PerVibeCountsSchema,
  samples: z.array(AutoTagVibeSampleSchema).max(50),
  status: AutoTagVibesStatusSchema,
});

const GYM_GENRES = [
  "metal",
  "hardcore",
  "thrash",
  "hard rock",
  "punk",
  "pop punk",
  "rap",
  "trap",
  "hip-hop",
  "hip hop",
  "edm",
  "techno",
  "drum and bass",
  "drum & bass",
  "dnb",
  "dubstep",
  "phonk",
  "industrial",
  "garage rock",
  "workout",
] as const;

const HYPE_GENRES = [
  "hip-hop",
  "hip hop",
  "rap",
  "trap",
  "dance",
  "edm",
  "house",
  "pop",
  "electronic",
  "funk",
  "disco",
  "electropop",
  "dance-pop",
  "k-pop",
  "pop punk",
  "reggaeton",
  "club",
  "hyperpop",
] as const;

const CAR_GENRES = [
  "classic rock",
  "pop rock",
  "indie rock",
  "alternative",
  "alt-rock",
  "blues rock",
  "country rock",
  "country",
  "new wave",
  "soul",
  "pop",
  "rock",
  "funk",
  "synthpop",
  "synth-pop",
  "hip-hop",
  "hip hop",
  "r&b",
  "rnb",
] as const;

const CHILL_GENRES = [
  "chill",
  "acoustic",
  "folk",
  "indie folk",
  "indie pop",
  "reggae",
  "bossa",
  "ambient",
  "singer-songwriter",
  "lo-fi",
  "lofi",
  "chillhop",
  "downtempo",
  "jazz",
  "dream pop",
  "ballad",
  "soft rock",
] as const;

const LATE_NIGHT_GENRES = [
  "r&b",
  "rnb",
  "soul",
  "neo-soul",
  "lo-fi",
  "lofi",
  "downtempo",
  "trip-hop",
  "synthwave",
  "jazz",
  "blues",
  "dream pop",
  "shoegaze",
  "chillhop",
  "ambient",
  "indie",
  "alternative",
  "electronic",
] as const;

const FOCUS_GENRES = [
  "ambient",
  "classical",
  "instrumental",
  "lo-fi",
  "lofi",
  "soundtrack",
  "score",
  "minimal",
  "jazz",
  "downtempo",
  "piano",
  "orchestral",
  "chillhop",
  "new age",
  "study",
  "synthwave",
  "electronic",
] as const;

const FLIGHT_GENRES = [
  "ambient",
  "soundtrack",
  "score",
  "classical",
  "art rock",
  "psychedelic",
  "progressive",
  "prog",
  "post-rock",
  "folk",
  "indie folk",
  "jazz",
  "dream pop",
  "shoegaze",
  "downtempo",
  "acoustic",
  "singer-songwriter",
  "electronic",
] as const;

const VOCAL_HEAVY_NON_FOCUS_GENRES = [
  "rap",
  "hip-hop",
  "hip hop",
  "trap",
  "metal",
  "punk",
  "pop",
  "country",
  "disco",
  "reggaeton",
] as const;

const INSTRUMENTAL_TITLE_CUES = [
  "instrumental",
  "prelude",
  "nocturne",
  "etude",
  "étude",
  "suite",
  "overture",
  "interlude",
  "sonata",
  "symphony",
  "concerto",
  "theme from",
  "main title",
] as const;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  const clamped = Math.max(min, Math.min(max, value));
  return Object.is(clamped, -0) ? 0 : clamped;
}

function roundScore(value: number): number {
  const rounded = Math.round(clamp(value, 0, 1) * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function matchesAnyKeyword(haystack: readonly string[], keywords: readonly string[]): boolean {
  for (const item of haystack) {
    for (const keyword of keywords) {
      if (item.includes(keyword)) {
        return true;
      }
    }
  }
  return false;
}

function gaussianProximity(value: number, center: number, spread: number): number {
  const delta = (value - center) / spread;
  return Math.exp(-0.5 * delta * delta);
}

/**
 * Pure, deterministic multi-label `Vibe` classifier across all 7 canonical `Vibe`s
 * (`car`, `flight`, `focus`, `gym`, `late-night`, `chill`, `hype`).
 *
 * Uses `AudioFeatures` (`bpm`, `energy`, `valence`), `TrackAudioAnalysis` (`integratedLufs`,
 * 5-band `autoEqBands`), `genres`, `durationSeconds`, and title/album cues—falling back to
 * `estimateHeuristicAudioFeatures` when `AudioFeatures` have not yet been persisted.
 */
export function classifyTrackVibes(
  track: VibeClassifierTrackInput,
  analysis?: VibeClassifierAnalysisInput | null | undefined,
): ClassifyTrackVibesResult {
  const normalizedGenres = track.genres
    .map((genre) => genre.trim().toLowerCase())
    .filter((genre) => genre.length > 0);

  // Exclude seasonal/holiday tracks from automatic non-holiday Vibe assignments.
  if (matchesAnyKeyword(normalizedGenres, EXCLUDED_SEASONAL_GENRE_TERMS)) {
    const zeroScores: Record<VibeId, number> = {
      car: 0,
      flight: 0,
      focus: 0,
      gym: 0,
      "late-night": 0,
      chill: 0,
      hype: 0,
    };
    return {
      assignments: [],
      vibeIds: [],
      allScores: zeroScores,
    };
  }

  const safeDuration =
    Number.isFinite(track.durationSeconds) && track.durationSeconds > 0
      ? track.durationSeconds
      : 210;

  const heuristicFallback = estimateHeuristicAudioFeatures(
    { durationSeconds: safeDuration, genres: normalizedGenres },
    analysis?.integratedLufs !== null &&
      analysis?.integratedLufs !== undefined &&
      analysis?.autoEqBands !== null &&
      analysis?.autoEqBands !== undefined
      ? {
          integratedLufs: analysis.integratedLufs,
          autoEqBands: analysis.autoEqBands,
        }
      : null,
  );

  const features = analysis?.audioFeatures ?? null;
  const bpm = features?.bpm ?? heuristicFallback.bpm ?? 112;
  const energy = features?.energy ?? heuristicFallback.energy ?? 0.55;
  const valence = features?.valence ?? heuristicFallback.valence ?? 0.52;

  const lufs =
    analysis?.integratedLufs !== null &&
    analysis?.integratedLufs !== undefined &&
    Number.isFinite(analysis.integratedLufs)
      ? analysis.integratedLufs
      : null;

  // Negative hz60 Auto-EQ correction indicates naturally bass-heavy material.
  const bassStrength =
    analysis?.autoEqBands !== null &&
    analysis?.autoEqBands !== undefined &&
    Number.isFinite(analysis.autoEqBands.hz60)
      ? clamp(-analysis.autoEqBands.hz60 / 3.5, -1, 1)
      : 0;

  const titleAndAlbum = [track.title ?? "", track.album ?? ""]
    .map((text) => text.trim().toLowerCase())
    .filter((text) => text.length > 0);
  const hasInstrumentalCue =
    matchesAnyKeyword(titleAndAlbum, INSTRUMENTAL_TITLE_CUES) ||
    matchesAnyKeyword(normalizedGenres, [
      "instrumental",
      "classical",
      "ambient",
      "soundtrack",
      "score",
      "piano",
    ]);

  const isGymGenre = matchesAnyKeyword(normalizedGenres, GYM_GENRES);
  const isHypeGenre = matchesAnyKeyword(normalizedGenres, HYPE_GENRES);
  const isCarGenre = matchesAnyKeyword(normalizedGenres, CAR_GENRES);
  const isChillGenre = matchesAnyKeyword(normalizedGenres, CHILL_GENRES);
  const isLateNightGenre = matchesAnyKeyword(normalizedGenres, LATE_NIGHT_GENRES);
  const isFocusGenre = matchesAnyKeyword(normalizedGenres, FOCUS_GENRES);
  const isFlightGenre = matchesAnyKeyword(normalizedGenres, FLIGHT_GENRES);
  const isVocalHeavyNonFocus =
    matchesAnyKeyword(normalizedGenres, VOCAL_HEAVY_NON_FOCUS_GENRES) && !hasInstrumentalCue;

  // 1. Gym: high energy + driving tempo / heavy bass / workout genres
  let gymScore = 0.08;
  gymScore += clamp((energy - 0.52) / 0.36, 0, 1) * 0.42;
  gymScore += clamp((bpm - 108) / 42, 0, 1) * 0.22;
  if (isGymGenre) {
    gymScore += 0.24;
  }
  if (lufs !== null && lufs >= -11.5) {
    gymScore += 0.06;
  }
  if (bassStrength > 0.25) {
    gymScore += 0.06;
  }
  if (safeDuration >= 90 && safeDuration <= 300) {
    gymScore += 0.04;
  }
  if (energy < 0.58) {
    gymScore -= 0.25;
  }
  if (hasInstrumentalCue && !isGymGenre) {
    gymScore -= 0.2;
  }

  // 2. Hype: peak energy + upbeat/anthem feel + dance/hip-hop/pop/electronic genres
  let hypeScore = 0.08;
  hypeScore += clamp((energy - 0.5) / 0.36, 0, 1) * 0.36;
  hypeScore += clamp((valence - 0.35) / 0.45, 0, 1) * 0.16;
  hypeScore += gaussianProximity(bpm, 124, 30) * 0.16;
  if (isHypeGenre) {
    hypeScore += 0.24;
  }
  if (lufs !== null && lufs >= -11.5) {
    hypeScore += 0.06;
  }
  if (safeDuration <= 265) {
    hypeScore += 0.04;
  }
  if (energy < 0.56) {
    hypeScore -= 0.24;
  }

  // 3. Car: cruising mid-to-high energy, accessible driving BPM & duration, singalong/driving genres
  let carScore = 0.12;
  carScore += gaussianProximity(energy, 0.68, 0.22) * 0.3;
  carScore += gaussianProximity(bpm, 118, 26) * 0.2;
  carScore += clamp((valence - 0.32) / 0.48, 0, 1) * 0.1;
  if (isCarGenre) {
    carScore += 0.22;
  }
  if (safeDuration >= 150 && safeDuration <= 340) {
    carScore += 0.08;
  }
  if (energy < 0.35 || bpm < 78) {
    carScore -= 0.24;
  }
  if (hasInstrumentalCue && !isCarGenre) {
    carScore -= 0.16;
  }

  // 4. Chill: lower-to-mid energy, relaxed tempo, warm acoustic/lo-fi/mellow genres
  let chillScore = 0.08;
  chillScore += clamp((0.66 - energy) / 0.44, 0, 1) * 0.4;
  chillScore += clamp((118 - bpm) / 42, 0, 1) * 0.22;
  if (isChillGenre) {
    chillScore += 0.24;
  }
  if (lufs !== null && lufs <= -11.5) {
    chillScore += 0.06;
  }
  if (energy >= 0.66) {
    chillScore -= 0.28;
  }
  if (bpm >= 132) {
    chillScore -= 0.15;
  }

  // 5. Late Night: moody/velvet mid-to-low energy, lower-to-mid valence, nocturnal genres
  let lateNightScore = 0.08;
  lateNightScore += gaussianProximity(energy, 0.4, 0.2) * 0.3;
  lateNightScore += clamp((0.68 - valence) / 0.4, 0, 1) * 0.18;
  lateNightScore += gaussianProximity(bpm, 94, 24) * 0.16;
  if (isLateNightGenre) {
    lateNightScore += 0.24;
  }
  if (safeDuration >= 195) {
    lateNightScore += 0.06;
  }
  if (energy >= 0.74) {
    lateNightScore -= 0.26;
  }
  if (valence >= 0.78 && energy >= 0.65) {
    lateNightScore -= 0.16;
  }

  // 6. Focus: instrumental/ambient/classical/lo-fi/steady non-distracting flow
  let focusScore = 0.06;
  focusScore += clamp((0.62 - energy) / 0.42, 0, 1) * 0.26;
  focusScore += gaussianProximity(bpm, 94, 28) * 0.14;
  if (isFocusGenre) {
    focusScore += 0.32;
  }
  if (hasInstrumentalCue) {
    focusScore += 0.2;
  }
  if (lufs !== null && lufs <= -12) {
    focusScore += 0.06;
  }
  if (isVocalHeavyNonFocus) {
    focusScore -= 0.35;
  }
  if (energy >= 0.72 && !hasInstrumentalCue) {
    focusScore -= 0.22;
  }

  // 7. Flight: cohesive atmospheric/long-form/relaxing album listening
  let flightScore = 0.08;
  flightScore += gaussianProximity(energy, 0.42, 0.24) * 0.26;
  if (isFlightGenre) {
    flightScore += 0.26;
  }
  if (safeDuration >= 240) {
    flightScore += 0.18;
  } else if (safeDuration >= 195) {
    flightScore += 0.08;
  }
  if (safeDuration >= 320) {
    flightScore += 0.08;
  }
  if (lufs !== null && lufs <= -11.5) {
    flightScore += 0.06;
  }
  if (bpm <= 116) {
    flightScore += 0.06;
  }
  if (safeDuration < 160 && energy >= 0.72) {
    flightScore -= 0.25;
  }
  if (isGymGenre && !isFlightGenre && energy >= 0.78) {
    flightScore -= 0.2;
  }

  const allScores: Record<VibeId, number> = {
    car: roundScore(carScore),
    flight: roundScore(flightScore),
    focus: roundScore(focusScore),
    gym: roundScore(gymScore),
    "late-night": roundScore(lateNightScore),
    chill: roundScore(chillScore),
    hype: roundScore(hypeScore),
  };

  const assignments: VibeAssignmentScore[] = VIBE_IDS.filter(
    (vibeId) => allScores[vibeId] >= AUTO_VIBE_CONFIDENCE_THRESHOLD,
  )
    .map((vibeId) => ({
      vibeId,
      score: allScores[vibeId],
    }))
    .sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      return VIBE_IDS.indexOf(a.vibeId) - VIBE_IDS.indexOf(b.vibeId);
    });

  return {
    assignments,
    vibeIds: assignments.map((item) => item.vibeId),
    allScores,
  };
}
