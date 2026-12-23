import { z } from "zod";
import type { EqBands } from "./eq.js";

/**
 * Canonical 24-key Camelot Wheel notation (`1A`–`12A` minor, `1B`–`12B` major)
 * used for harmonic compatibility scoring in `FlowOrder` and `DjSet` sequencing.
 */
export const CAMELOT_KEYS = [
  "1A",
  "2A",
  "3A",
  "4A",
  "5A",
  "6A",
  "7A",
  "8A",
  "9A",
  "10A",
  "11A",
  "12A",
  "1B",
  "2B",
  "3B",
  "4B",
  "5B",
  "6B",
  "7B",
  "8B",
  "9B",
  "10B",
  "11B",
  "12B",
] as const;

export const CamelotKeySchema = z.enum(CAMELOT_KEYS);
export type CamelotKey = z.infer<typeof CamelotKeySchema>;

export const AudioFeaturesSourceSchema = z.enum(["heuristic", "python_dsp"]);
export type AudioFeaturesSource = z.infer<typeof AudioFeaturesSourceSchema>;

export const AUDIO_FEATURES_BPM_MAX = 400;
export const HEURISTIC_BPM_MIN = 55;
export const HEURISTIC_BPM_MAX = 195;

export const AudioFeaturesBpmSchema: z.ZodType<number> = z
  .number()
  .finite()
  .positive("BPM must be greater than 0")
  .max(AUDIO_FEATURES_BPM_MAX, `BPM must be at most ${AUDIO_FEATURES_BPM_MAX}`);

export const AudioFeaturesUnitIntervalSchema: z.ZodType<number> = z
  .number()
  .finite()
  .min(0, "Value must be at least 0")
  .max(1, "Value must be at most 1");

export const AudioFeaturesSilenceMsSchema: z.ZodType<number> = z
  .int()
  .nonnegative("Silence duration in milliseconds must be >= 0");

/**
 * Extended acoustic descriptors stored alongside `TrackAudioAnalysis` in SQLite,
 * powering automatic `Vibe` tagging, `FlowOrder` sequencing, Desktop Crossfade
 * cueing, and `DjSet` curation.
 */
export interface AudioFeatures {
  readonly bpm: number | null;
  readonly musicalKey: CamelotKey | null;
  readonly energy: number | null;
  readonly valence: number | null;
  readonly introSilenceMs: number | null;
  readonly outroSilenceMs: number | null;
  readonly featuresSource: AudioFeaturesSource;
}

export const AudioFeaturesSchema: z.ZodType<AudioFeatures> = z.strictObject({
  bpm: AudioFeaturesBpmSchema.nullable(),
  musicalKey: CamelotKeySchema.nullable(),
  energy: AudioFeaturesUnitIntervalSchema.nullable(),
  valence: AudioFeaturesUnitIntervalSchema.nullable(),
  introSilenceMs: AudioFeaturesSilenceMsSchema.nullable(),
  outroSilenceMs: AudioFeaturesSilenceMsSchema.nullable(),
  featuresSource: AudioFeaturesSourceSchema,
});

export interface AudioFeaturesStatus {
  readonly totalTracks: number;
  readonly pythonDspCount: number;
  readonly heuristicCount: number;
  readonly unanalyzedCount: number;
}

export const AudioFeaturesStatusSchema: z.ZodType<AudioFeaturesStatus> = z.strictObject({
  totalTracks: z.int().nonnegative(),
  pythonDspCount: z.int().nonnegative(),
  heuristicCount: z.int().nonnegative(),
  unanalyzedCount: z.int().nonnegative(),
});

export interface EstimateMissingAudioFeaturesResult {
  readonly estimatedCount: number;
  readonly skippedPythonDspCount: number;
  readonly skippedExistingHeuristicCount: number;
  readonly status: AudioFeaturesStatus;
}

export const EstimateMissingAudioFeaturesResultSchema: z.ZodType<EstimateMissingAudioFeaturesResult> =
  z.strictObject({
    estimatedCount: z.int().nonnegative(),
    skippedPythonDspCount: z.int().nonnegative(),
    skippedExistingHeuristicCount: z.int().nonnegative(),
    status: AudioFeaturesStatusSchema,
  });

export interface HeuristicAudioFeaturesTrackInput {
  readonly durationSeconds: number;
  readonly genres: readonly string[];
}

export interface HeuristicAudioFeaturesAnalysisInput {
  readonly integratedLufs: number;
  readonly autoEqBands: EqBands;
}

interface GenreAcousticPrior {
  readonly keywords: readonly string[];
  readonly bpm: number;
  readonly energy: number;
  readonly valence: number;
}

const DEFAULT_GENRE_PRIOR: Readonly<{ bpm: number; energy: number; valence: number }> = {
  bpm: 112,
  energy: 0.55,
  valence: 0.52,
};

/**
 * Ordered genre acoustic priors used by `estimateHeuristicAudioFeatures`.
 * Multi-genre tracks blend all matching buckets deterministically.
 */
const GENRE_ACOUSTIC_PRIORS: readonly GenreAcousticPrior[] = [
  {
    keywords: ["drum and bass", "drum & bass", "dnb", "jungle", "breakbeat"],
    bpm: 172,
    energy: 0.87,
    valence: 0.56,
  },
  {
    keywords: ["dubstep", "trap", "phonk", "hyperpop"],
    bpm: 140,
    energy: 0.84,
    valence: 0.46,
  },
  {
    keywords: ["metal", "hardcore", "thrash", "deathcore", "metalcore", "heavy"],
    bpm: 142,
    energy: 0.9,
    valence: 0.36,
  },
  {
    keywords: ["pop punk", "skate punk", "punk", "post-hardcore", "emo"],
    bpm: 152,
    energy: 0.85,
    valence: 0.58,
  },
  {
    keywords: ["edm", "house", "techno", "trance", "dance", "club", "electronic", "electro"],
    bpm: 126,
    energy: 0.82,
    valence: 0.66,
  },
  {
    keywords: ["disco", "nu-disco", "funk", "synthpop", "synth-pop"],
    bpm: 118,
    energy: 0.76,
    valence: 0.78,
  },
  {
    keywords: ["k-pop", "dance-pop", "electropop", "pop"],
    bpm: 118,
    energy: 0.7,
    valence: 0.68,
  },
  {
    keywords: ["hard rock", "classic rock", "alt-rock", "alternative", "grunge", "rock"],
    bpm: 122,
    energy: 0.75,
    valence: 0.54,
  },
  {
    keywords: ["indie pop", "indie rock", "indie", "shoegaze", "dream pop"],
    bpm: 114,
    energy: 0.58,
    valence: 0.55,
  },
  {
    keywords: ["hip-hop", "hip hop", "rap", "boom bap"],
    bpm: 94,
    energy: 0.72,
    valence: 0.53,
  },
  {
    keywords: ["r&b", "rnb", "soul", "neo-soul", "motown"],
    bpm: 92,
    energy: 0.5,
    valence: 0.54,
  },
  {
    keywords: ["reggaeton", "latin", "salsa", "reggae", "ska", "afrobeat"],
    bpm: 98,
    energy: 0.68,
    valence: 0.74,
  },
  {
    keywords: ["country", "americana", "bluegrass"],
    bpm: 108,
    energy: 0.58,
    valence: 0.64,
  },
  {
    keywords: ["jazz", "blues", "bossa", "swing"],
    bpm: 96,
    energy: 0.42,
    valence: 0.54,
  },
  {
    keywords: ["folk", "acoustic", "singer-songwriter", "ballad"],
    bpm: 88,
    energy: 0.34,
    valence: 0.48,
  },
  {
    keywords: ["lo-fi", "lofi", "chillhop", "downtempo", "trip-hop", "chill"],
    bpm: 82,
    energy: 0.34,
    valence: 0.46,
  },
  {
    keywords: ["classical", "soundtrack", "orchestral", "piano", "score", "instrumental"],
    bpm: 84,
    energy: 0.3,
    valence: 0.44,
  },
  {
    keywords: ["ambient", "new age", "meditation", "sleep", "drone"],
    bpm: 72,
    energy: 0.18,
    valence: 0.42,
  },
];

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  const clamped = Math.max(min, Math.min(max, value));
  return Object.is(clamped, -0) ? 0 : clamped;
}

function roundToDecimals(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function resolveGenrePrior(
  genres: readonly string[],
): Readonly<{ bpm: number; energy: number; valence: number; matched: boolean }> {
  const normalizedGenres = genres
    .map((genre) => genre.trim().toLowerCase())
    .filter((genre) => genre.length > 0);

  if (normalizedGenres.length === 0) {
    return { ...DEFAULT_GENRE_PRIOR, matched: false };
  }

  let bpmSum = 0;
  let energySum = 0;
  let valenceSum = 0;
  let matchCount = 0;

  for (const genre of normalizedGenres) {
    for (const prior of GENRE_ACOUSTIC_PRIORS) {
      if (prior.keywords.some((keyword) => genre.includes(keyword))) {
        bpmSum += prior.bpm;
        energySum += prior.energy;
        valenceSum += prior.valence;
        matchCount += 1;
        break;
      }
    }
  }

  if (matchCount === 0) {
    return { ...DEFAULT_GENRE_PRIOR, matched: false };
  }

  return {
    bpm: bpmSum / matchCount,
    energy: energySum / matchCount,
    valence: valenceSum / matchCount,
    matched: true,
  };
}

/**
 * Pure, deterministic baseline `AudioFeatures` estimator derived from existing
 * `TrackAudioAnalysis` (`integratedLufs` + 5-band `autoEqBands`), `genres`, and
 * `durationSeconds`. Leaves `musicalKey`, `introSilenceMs`, and `outroSilenceMs`
 * null until high-accuracy `python_dsp` analysis runs.
 */
export function estimateHeuristicAudioFeatures(
  track: HeuristicAudioFeaturesTrackInput,
  analysis?: HeuristicAudioFeaturesAnalysisInput | null | undefined,
): AudioFeatures {
  const prior = resolveGenrePrior(track.genres);
  const safeDuration =
    Number.isFinite(track.durationSeconds) && track.durationSeconds > 0
      ? track.durationSeconds
      : 210;

  let durationBpmDelta = 0;
  let durationEnergyDelta = 0;
  if (safeDuration >= 420) {
    // 7+ minute compositions (ambient, classical, prog) tend to pace slower.
    durationBpmDelta = -8;
    durationEnergyDelta = -0.05;
  } else if (safeDuration >= 300) {
    durationBpmDelta = -3;
    durationEnergyDelta = -0.02;
  } else if (safeDuration >= 90 && safeDuration <= 200) {
    // Tight 1.5–3.3 minute tracks skew slightly punchier and faster.
    durationBpmDelta = 4;
    durationEnergyDelta = 0.03;
  }

  let energy: number;
  let valence: number;
  let bpm: number;

  if (analysis !== null && analysis !== undefined) {
    // Map integrated LUFS [-24, -6] -> [0, 1].
    const lufsNorm = Number.isFinite(analysis.integratedLufs)
      ? clamp((analysis.integratedLufs + 24) / 18, 0, 1)
      : 0.55;

    // Remember: Auto-EQ gains are *corrections*, so negative hz60 means bass-heavy audio,
    // and negative hz3600/hz14000 means bright/crisp audio.
    const bassStrength = Number.isFinite(analysis.autoEqBands.hz60)
      ? clamp(-analysis.autoEqBands.hz60 / 3.5, -1, 1)
      : 0;
    const brightness =
      Number.isFinite(analysis.autoEqBands.hz3600) && Number.isFinite(analysis.autoEqBands.hz14000)
        ? clamp(-(analysis.autoEqBands.hz3600 + analysis.autoEqBands.hz14000) / 7, -1, 1)
        : 0;

    const genreWeight = prior.matched ? 0.55 : 0.35;
    const acousticWeight = 1 - genreWeight;
    const acousticEnergy = clamp(
      lufsNorm * 0.78 + (bassStrength + 1) * 0.07 + (brightness + 1) * 0.04,
      0,
      1,
    );

    energy = clamp(
      prior.energy * genreWeight + acousticEnergy * acousticWeight + durationEnergyDelta,
      0.05,
      0.98,
    );
    valence = clamp(
      prior.valence * 0.65 +
        (brightness * 0.5 + 0.5) * 0.23 +
        lufsNorm * 0.12 -
        Math.max(0, bassStrength - 0.5) * 0.06,
      0.05,
      0.95,
    );
    bpm = clamp(
      prior.bpm + (lufsNorm - 0.55) * 16 + bassStrength * 4 + durationBpmDelta,
      HEURISTIC_BPM_MIN,
      HEURISTIC_BPM_MAX,
    );
  } else {
    energy = clamp(prior.energy + durationEnergyDelta, 0.05, 0.98);
    valence = clamp(prior.valence, 0.05, 0.95);
    bpm = clamp(prior.bpm + durationBpmDelta, HEURISTIC_BPM_MIN, HEURISTIC_BPM_MAX);
  }

  return AudioFeaturesSchema.parse({
    bpm: roundToDecimals(bpm, 1),
    musicalKey: null,
    energy: roundToDecimals(energy, 3),
    valence: roundToDecimals(valence, 3),
    introSilenceMs: null,
    outroSilenceMs: null,
    featuresSource: "heuristic",
  });
}
