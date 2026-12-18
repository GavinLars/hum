import { z } from "zod";

const IsoDateTimeSchema = z.iso.datetime({ offset: true });
const NonEmptyStringSchema = z.string().trim().min(1);

export const EQ_MIN_DB = -12;
export const EQ_MAX_DB = 12;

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
    name: "Headphones",
    bands: { hz60: 2, hz230: 0.5, hz910: 0, hz3600: 1.5, hz14000: 2.5 },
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

export function getBuiltInListeningProfileSeed(
  id: string,
): BuiltInListeningProfileSeed | undefined {
  return BUILT_IN_LISTENING_PROFILES.find((seed) => seed.id === id);
}

/**
 * Clamps a gain value in dB to the safe equalizer range [-12, +12].
 * Non-finite inputs (NaN, +/-Infinity) fall back safely: NaN -> 0, +Infinity -> +12, -Infinity -> -12.
 */
export function clampEqDb(value: number): number {
  if (Number.isNaN(value)) {
    return 0;
  }
  const clamped = Math.max(EQ_MIN_DB, Math.min(EQ_MAX_DB, value));
  return Object.is(clamped, -0) ? 0 : clamped;
}

/**
 * Combines the active ListeningProfile with an optional TrackEqOverride,
 * clamping every band and preamp gain safely within [-12, +12] dB.
 */
export function computeEffectiveEq(
  profile: EqSettings | null | undefined,
  trackOverride: EqSettings | null | undefined,
): EqSettings {
  const baseBands = profile?.bands ?? FLAT_EQ_BANDS;
  const overrideBands = trackOverride?.bands ?? FLAT_EQ_BANDS;
  const basePreamp = profile?.preampDb ?? 0;
  const overridePreamp = trackOverride?.preampDb ?? 0;

  return {
    bands: {
      hz60: clampEqDb(baseBands.hz60 + overrideBands.hz60),
      hz230: clampEqDb(baseBands.hz230 + overrideBands.hz230),
      hz910: clampEqDb(baseBands.hz910 + overrideBands.hz910),
      hz3600: clampEqDb(baseBands.hz3600 + overrideBands.hz3600),
      hz14000: clampEqDb(baseBands.hz14000 + overrideBands.hz14000),
    },
    preampDb: clampEqDb(basePreamp + overridePreamp),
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
