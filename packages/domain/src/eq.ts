import { z } from "zod";
import { type AudioFeatures, AudioFeaturesSchema } from "./audio-features.js";

const IsoDateTimeSchema = z.iso.datetime({ offset: true });
const NonEmptyStringSchema = z.string().trim().min(1);

export const EQ_MIN_DB = -12;
export const EQ_MAX_DB = 12;

export const LOUDNESS_TARGET_LUFS = -11;
export const AUTO_EQ_PREAMP_MIN_DB = -4;
export const AUTO_EQ_PREAMP_MAX_DB = 6;
export const AUTO_EQ_BAND_MIN_DB = -3.5;
export const AUTO_EQ_BAND_MAX_DB = 3.5;
export const AUTO_EQ_MIDRANGE_MIN_DB = -0.8;
export const AUTO_EQ_AIR_MAX_DB = 1.5;
export const AUTO_EQ_CORRECTION_SCALE = 0.45;
export const AUTO_EQ_SILENCE_FLOOR_DB = -90;
export const INTEGRATED_LUFS_MIN = -120;
export const INTEGRATED_LUFS_MAX = 24;

export const EqBandKeySchema = z.enum(["hz60", "hz230", "hz910", "hz3600", "hz14000"]);
export type EqBandKey = z.infer<typeof EqBandKeySchema>;

export const EqFilterTypeSchema = z.enum(["lowshelf", "peaking", "highshelf"]);
export type EqFilterType = z.infer<typeof EqFilterTypeSchema>;

export interface EqBandDefinition {
  readonly key: EqBandKey;
  readonly frequencyHz: number;
  readonly label: string;
  readonly shortLabel: string;
  readonly filterType: EqFilterType;
  readonly q: number;
}

export const EQ_BAND_DEFINITIONS: readonly EqBandDefinition[] = [
  {
    key: "hz60",
    frequencyHz: 60,
    label: "60 Hz",
    shortLabel: "60",
    filterType: "lowshelf",
    q: 1,
  },
  {
    key: "hz230",
    frequencyHz: 230,
    label: "230 Hz",
    shortLabel: "230",
    filterType: "peaking",
    q: 1.1,
  },
  {
    key: "hz910",
    frequencyHz: 910,
    label: "910 Hz",
    shortLabel: "910",
    filterType: "peaking",
    q: 1.1,
  },
  {
    key: "hz3600",
    frequencyHz: 3600,
    label: "3.6 kHz",
    shortLabel: "3.6k",
    filterType: "peaking",
    q: 1.1,
  },
  {
    key: "hz14000",
    frequencyHz: 14000,
    label: "14 kHz",
    shortLabel: "14k",
    filterType: "highshelf",
    q: 1,
  },
] as const;

export const EqGainDbSchema: z.ZodType<number> = z
  .number()
  .finite()
  .min(EQ_MIN_DB, `EQ gain must be at least ${EQ_MIN_DB} dB`)
  .max(EQ_MAX_DB, `EQ gain must be at most ${EQ_MAX_DB} dB`);

export interface EqBands {
  readonly hz60: number;
  readonly hz230: number;
  readonly hz910: number;
  readonly hz3600: number;
  readonly hz14000: number;
}

export const EqBandsSchema: z.ZodType<EqBands> = z.strictObject({
  hz60: EqGainDbSchema,
  hz230: EqGainDbSchema,
  hz910: EqGainDbSchema,
  hz3600: EqGainDbSchema,
  hz14000: EqGainDbSchema,
});

export interface EqSettings {
  readonly bands: EqBands;
  readonly preampDb: number;
}

export const EqSettingsSchema: z.ZodType<EqSettings> = z.strictObject({
  bands: EqBandsSchema,
  preampDb: EqGainDbSchema,
});

export const FLAT_EQ_BANDS: EqBands = {
  hz60: 0,
  hz230: 0,
  hz910: 0,
  hz3600: 0,
  hz14000: 0,
};

export const FLAT_EQ_SETTINGS: EqSettings = {
  bands: FLAT_EQ_BANDS,
  preampDb: 0,
};

export const ListeningProfileNameSchema = NonEmptyStringSchema.max(100);

/**
 * A named output-device equalizer profile stored in SQLite.
 */
export interface ListeningProfile {
  readonly id: string;
  readonly name: string;
  readonly isBuiltIn: boolean;
  readonly bands: EqBands;
  readonly preampDb: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const ListeningProfileSchema: z.ZodType<ListeningProfile> = z.strictObject({
  id: NonEmptyStringSchema.max(200),
  name: ListeningProfileNameSchema,
  isBuiltIn: z.boolean(),
  bands: EqBandsSchema,
  preampDb: EqGainDbSchema,
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});

/**
 * Per-track fine-tuning EQ offsets stored in SQLite and combined with the active ListeningProfile.
 */
export interface TrackEqOverride {
  readonly trackId: string;
  readonly bands: EqBands;
  readonly preampDb: number;
  readonly updatedAt: string;
}

export const TrackEqOverrideSchema: z.ZodType<TrackEqOverride> = z.strictObject({
  trackId: NonEmptyStringSchema.max(200),
  bands: EqBandsSchema,
  preampDb: EqGainDbSchema,
  updatedAt: IsoDateTimeSchema,
});

export const IntegratedLufsSchema: z.ZodType<number> = z
  .number()
  .finite()
  .min(INTEGRATED_LUFS_MIN, `Integrated LUFS must be at least ${INTEGRATED_LUFS_MIN}`)
  .max(INTEGRATED_LUFS_MAX, `Integrated LUFS must be at most ${INTEGRATED_LUFS_MAX}`);

export const AutoEqPreampDbSchema: z.ZodType<number> = z
  .number()
  .finite()
  .min(-6, "Recommended preamp must be at least -6 dB")
  .max(AUTO_EQ_PREAMP_MAX_DB, `Recommended preamp must be at most ${AUTO_EQ_PREAMP_MAX_DB} dB`);

export const AutoEqBandGainDbSchema: z.ZodType<number> = z
  .number()
  .finite()
  .min(AUTO_EQ_BAND_MIN_DB, `Auto-EQ band gain must be at least ${AUTO_EQ_BAND_MIN_DB} dB`)
  .max(AUTO_EQ_BAND_MAX_DB, `Auto-EQ band gain must be at most ${AUTO_EQ_BAND_MAX_DB} dB`);

export const AutoEqBandsSchema: z.ZodType<EqBands> = z.strictObject({
  hz60: AutoEqBandGainDbSchema,
  hz230: AutoEqBandGainDbSchema,
  hz910: AutoEqBandGainDbSchema,
  hz3600: AutoEqBandGainDbSchema,
  hz14000: AutoEqBandGainDbSchema,
});

/**
 * Read-only FFmpeg acoustic analysis cached in SQLite for a Track,
 * powering automatic loudness normalization and per-track Auto-EQ.
 */
export interface TrackAudioAnalysis {
  readonly trackId: string;
  readonly integratedLufs: number;
  readonly recommendedPreampDb: number;
  readonly autoEqBands: EqBands;
  readonly analyzedAt: string;
  readonly loudnessAnalyzed?: boolean | undefined;
  readonly audioFeatures?: AudioFeatures | null | undefined;
}

export const TrackAudioAnalysisSchema: z.ZodType<TrackAudioAnalysis> = z.strictObject({
  trackId: NonEmptyStringSchema.max(200),
  integratedLufs: IntegratedLufsSchema,
  recommendedPreampDb: AutoEqPreampDbSchema,
  autoEqBands: AutoEqBandsSchema,
  analyzedAt: IsoDateTimeSchema,
  loudnessAnalyzed: z.boolean().optional(),
  audioFeatures: AudioFeaturesSchema.nullable().optional(),
});

export const AudioAnalysisBatchStateSchema = z.enum(["idle", "running", "completed"]);
export type AudioAnalysisBatchState = z.infer<typeof AudioAnalysisBatchStateSchema>;

export interface AudioAnalysisBatchStatus {
  readonly state: AudioAnalysisBatchState;
  readonly totalTracks: number;
  readonly analyzedTracks: number;
  readonly unanalyzedTracks: number;
  readonly queuedTracks: number;
  readonly activeTracks: number;
  readonly processedInBatch: number;
  readonly failedInBatch: number;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

export const AudioAnalysisBatchStatusSchema: z.ZodType<AudioAnalysisBatchStatus> = z.strictObject({
  state: AudioAnalysisBatchStateSchema,
  totalTracks: z.int().nonnegative(),
  analyzedTracks: z.int().nonnegative(),
  unanalyzedTracks: z.int().nonnegative(),
  queuedTracks: z.int().nonnegative(),
  activeTracks: z.int().nonnegative(),
  processedInBatch: z.int().nonnegative(),
  failedInBatch: z.int().nonnegative(),
  startedAt: IsoDateTimeSchema.nullable(),
  finishedAt: IsoDateTimeSchema.nullable(),
});

/**
 * Gentle zero-mean warm spectral reference curve (in relative dB across the 5 equal-octave bands)
 * used to compute subtle, musical Auto-EQ corrections.
 */
export const AUTO_EQ_REFERENCE_CURVE_DB: EqBands = {
  hz60: 1.5,
  hz230: 0.5,
  hz910: 0,
  hz3600: -0.5,
  hz14000: -1.5,
};

export interface AutoEqMeasurementsInput {
  readonly integratedLufs: number;
  readonly bandLevelsDb: EqBands;
}

export interface ComputedAutoEq {
  readonly integratedLufs: number;
  readonly recommendedPreampDb: number;
  readonly autoEqBands: EqBands;
}

export interface ComputeEffectiveEqOptions {
  readonly trackAnalysis?: TrackAudioAnalysis | null | undefined;
  readonly autoEqEnabled?: boolean | undefined;
  readonly loudnessNormalizationEnabled?: boolean | undefined;
}

export interface BuiltInListeningProfileSeed {
  readonly id: string;
  readonly name: string;
  readonly bands: EqBands;
  readonly preampDb: number;
}

export const DEFAULT_LISTENING_PROFILE_ID = "builtin-flat";

export const BUILT_IN_LISTENING_PROFILES: readonly BuiltInListeningProfileSeed[] = [
  {
    id: "builtin-flat",
    name: "Flat",
    bands: { hz60: 0, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
    preampDb: 0,
  },
  {
    id: "builtin-car",
    name: "Car",
    bands: { hz60: 3.5, hz230: -1.5, hz910: 1, hz3600: 2.5, hz14000: 2 },
    preampDb: -1.5,
  },
  {
    id: "builtin-headphones",
    name: "Over-Ear Headphones",
    bands: { hz60: 2, hz230: 0.5, hz910: 0, hz3600: 1.5, hz14000: 2.5 },
    preampDb: -1,
  },
  {
    id: "builtin-airpods",
    name: "AirPods / Earbuds",
    bands: { hz60: 1.5, hz230: 0, hz910: 0, hz3600: 0.5, hz14000: 1.5 },
    preampDb: -0.5,
  },
  {
    id: "builtin-phone-speaker",
    name: "Phone Speaker",
    bands: { hz60: -3.5, hz230: 2, hz910: 1.5, hz3600: 2.5, hz14000: 1 },
    preampDb: -1,
  },
  {
    id: "builtin-bluetooth-speaker",
    name: "Bluetooth Speaker",
    bands: { hz60: 4, hz230: 1.5, hz910: 0.5, hz3600: 2, hz14000: 3 },
    preampDb: -2,
  },
  {
    id: "builtin-desktop",
    name: "Desktop",
    bands: { hz60: 1.5, hz230: -1, hz910: 0.5, hz3600: 1.5, hz14000: 1 },
    preampDb: -0.5,
  },
] as const;

/**
 * Extracts the canonical built-in ListeningProfile seed ID from either a default-profile ID
 * (`"builtin-car"`) or a profile-namespaced ID (`"<profileId>:builtin-car"`).
 */
export function canonicalBuiltInListeningProfileId(id: string): string {
  const colonIdx = id.lastIndexOf(":");
  return colonIdx >= 0 ? id.slice(colonIdx + 1) : id;
}

export function getBuiltInListeningProfileSeed(
  id: string,
): BuiltInListeningProfileSeed | undefined {
  const canonicalId = canonicalBuiltInListeningProfileId(id);
  return BUILT_IN_LISTENING_PROFILES.find((seed) => seed.id === canonicalId);
}

function clampRange(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) {
    return 0;
  }
  const clamped = Math.max(min, Math.min(max, value));
  return Object.is(clamped, -0) ? 0 : clamped;
}

function roundToTenth(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Clamps a gain value in dB to the safe equalizer range [-12, +12].
 * Non-finite inputs (NaN, +/-Infinity) fall back safely: NaN -> 0, +Infinity -> +12, -Infinity -> -12.
 */
export function clampEqDb(value: number): number {
  return clampRange(value, EQ_MIN_DB, EQ_MAX_DB);
}

/**
 * Computes conservative loudness normalization preamp (targeting -14 LUFS, clamped to [-6, +6] dB)
 * and 5-band Auto-EQ gains (compared against the gentle warm reference curve, scaled by 0.45x,
 * clamped to [-3.5, +3.5] dB) from raw FFmpeg acoustic measurements.
 */
export function computeAutoEqFromMeasurements(input: AutoEqMeasurementsInput): ComputedAutoEq {
  const safeLufs = Number.isFinite(input.integratedLufs)
    ? roundToTenth(clampRange(input.integratedLufs, INTEGRATED_LUFS_MIN, INTEGRATED_LUFS_MAX))
    : LOUDNESS_TARGET_LUFS;

  const recommendedPreampDb = Number.isFinite(input.integratedLufs)
    ? roundToTenth(
        clampRange(
          LOUDNESS_TARGET_LUFS - input.integratedLufs,
          AUTO_EQ_PREAMP_MIN_DB,
          AUTO_EQ_PREAMP_MAX_DB,
        ),
      )
    : 0;

  const bandEntries: readonly (readonly [EqBandKey, number])[] = [
    ["hz60", input.bandLevelsDb.hz60],
    ["hz230", input.bandLevelsDb.hz230],
    ["hz910", input.bandLevelsDb.hz910],
    ["hz3600", input.bandLevelsDb.hz3600],
    ["hz14000", input.bandLevelsDb.hz14000],
  ];

  const activeLevels = bandEntries
    .map(([, level]) => level)
    .filter((level) => Number.isFinite(level) && level > AUTO_EQ_SILENCE_FLOOR_DB);

  if (activeLevels.length === 0) {
    return {
      integratedLufs: safeLufs,
      recommendedPreampDb,
      autoEqBands: FLAT_EQ_BANDS,
    };
  }

  const meanLevelDb = activeLevels.reduce((sum, level) => sum + level, 0) / activeLevels.length;

  const computeBandGain = (key: EqBandKey, measuredDb: number): number => {
    if (!Number.isFinite(measuredDb) || measuredDb <= AUTO_EQ_SILENCE_FLOOR_DB) {
      return 0;
    }
    const relativeDb = measuredDb - meanLevelDb;
    const deviationDb = AUTO_EQ_REFERENCE_CURVE_DB[key] - relativeDb;
    const scaled = deviationDb * AUTO_EQ_CORRECTION_SCALE;
    const minDb =
      key === "hz230" || key === "hz910" ? AUTO_EQ_MIDRANGE_MIN_DB : AUTO_EQ_BAND_MIN_DB;
    const maxDb = key === "hz14000" ? AUTO_EQ_AIR_MAX_DB : AUTO_EQ_BAND_MAX_DB;
    return roundToTenth(clampRange(scaled, minDb, maxDb));
  };

  return {
    integratedLufs: safeLufs,
    recommendedPreampDb,
    autoEqBands: {
      hz60: computeBandGain("hz60", input.bandLevelsDb.hz60),
      hz230: computeBandGain("hz230", input.bandLevelsDb.hz230),
      hz910: computeBandGain("hz910", input.bandLevelsDb.hz910),
      hz3600: computeBandGain("hz3600", input.bandLevelsDb.hz3600),
      hz14000: computeBandGain("hz14000", input.bandLevelsDb.hz14000),
    },
  };
}

/**
 * Combines the active ListeningProfile with:
 * - manual TrackEqOverride if present, otherwise analyzed Auto-EQ bands when autoEqEnabled is true
 * - analyzed loudness normalization recommendedPreampDb when loudnessNormalizationEnabled is true
 * Clamping every band and preamp gain safely within [-12, +12] dB.
 */
export function computeEffectiveEq(
  profile: EqSettings | null | undefined,
  trackOverride: EqSettings | null | undefined,
  options?: ComputeEffectiveEqOptions | undefined,
): EqSettings {
  const baseBands = profile?.bands ?? FLAT_EQ_BANDS;
  const basePreamp = profile?.preampDb ?? 0;

  const analysis = options?.trackAnalysis ?? null;
  const useAutoBands =
    trackOverride === null || trackOverride === undefined
      ? options?.autoEqEnabled === true && analysis !== null
      : false;

  const protectedAutoBands: EqBands =
    useAutoBands && analysis
      ? {
          hz60: analysis.autoEqBands.hz60,
          hz230: Math.max(AUTO_EQ_MIDRANGE_MIN_DB, analysis.autoEqBands.hz230),
          hz910: Math.max(AUTO_EQ_MIDRANGE_MIN_DB, analysis.autoEqBands.hz910),
          hz3600: analysis.autoEqBands.hz3600,
          hz14000: Math.min(AUTO_EQ_AIR_MAX_DB, analysis.autoEqBands.hz14000),
        }
      : FLAT_EQ_BANDS;

  const perTrackBands = trackOverride?.bands ?? protectedAutoBands;
  const perTrackManualPreamp = trackOverride?.preampDb ?? 0;
  const loudnessPreamp =
    options?.loudnessNormalizationEnabled === true && analysis !== null
      ? Number.isFinite(analysis.integratedLufs)
        ? roundToTenth(
            clampRange(
              LOUDNESS_TARGET_LUFS - analysis.integratedLufs,
              AUTO_EQ_PREAMP_MIN_DB,
              AUTO_EQ_PREAMP_MAX_DB,
            ),
          )
        : analysis.recommendedPreampDb
      : 0;

  return {
    bands: {
      hz60: clampEqDb(baseBands.hz60 + perTrackBands.hz60),
      hz230: clampEqDb(baseBands.hz230 + perTrackBands.hz230),
      hz910: clampEqDb(baseBands.hz910 + perTrackBands.hz910),
      hz3600: clampEqDb(baseBands.hz3600 + perTrackBands.hz3600),
      hz14000: clampEqDb(baseBands.hz14000 + perTrackBands.hz14000),
    },
    preampDb: clampEqDb(basePreamp + perTrackManualPreamp + loudnessPreamp),
  };
}

/**
 * Converts a clamped gain in dB into a linear gain multiplier for a Web Audio GainNode.
 */
export function dbToLinearGain(db: number): number {
  return 10 ** (clampEqDb(db) / 20);
}

/**
 * Returns true when every EQ band and preamp gain is 0 dB.
 */
export function isFlatEq(settings: EqSettings): boolean {
  return (
    settings.preampDb === 0 &&
    settings.bands.hz60 === 0 &&
    settings.bands.hz230 === 0 &&
    settings.bands.hz910 === 0 &&
    settings.bands.hz3600 === 0 &&
    settings.bands.hz14000 === 0
  );
}
