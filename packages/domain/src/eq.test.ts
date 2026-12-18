import { describe, expect, it } from "vitest";
import {
  AUTO_EQ_BAND_MAX_DB,
  AUTO_EQ_BAND_MIN_DB,
  AUTO_EQ_PREAMP_MAX_DB,
  AUTO_EQ_PREAMP_MIN_DB,
  AUTO_EQ_REFERENCE_CURVE_DB,
  AudioAnalysisBatchStatusSchema,
  BUILT_IN_LISTENING_PROFILES,
  EQ_BAND_DEFINITIONS,
  EQ_MAX_DB,
  EQ_MIN_DB,
  EqBandsSchema,
  FLAT_EQ_BANDS,
  FLAT_EQ_SETTINGS,
  LOUDNESS_TARGET_LUFS,
  ListeningProfileSchema,
  type TrackAudioAnalysis,
  TrackAudioAnalysisSchema,
  TrackEqOverrideSchema,
  clampEqDb,
  computeAutoEqFromMeasurements,
  computeEffectiveEq,
  dbToLinearGain,
  getBuiltInListeningProfileSeed,
  isFlatEq,
} from "./index.js";

describe("@hum/domain EQ schemas and pure helpers", () => {
  it("defines the canonical 5-band equalizer frequencies and filter types", () => {
    expect(EQ_BAND_DEFINITIONS.map((b) => b.frequencyHz)).toEqual([60, 230, 910, 3600, 14000]);
    expect(EQ_BAND_DEFINITIONS.map((b) => b.filterType)).toEqual([
      "lowshelf",
      "peaking",
      "peaking",
      "peaking",
      "highshelf",
    ]);
  });

  it("seeds all seven built-in ListeningProfiles with valid bounds", () => {
    expect(BUILT_IN_LISTENING_PROFILES.map((p) => p.name)).toEqual([
      "Flat",
      "Car",
      "Over-Ear Headphones",
      "AirPods / Earbuds",
      "Phone Speaker",
      "Bluetooth Speaker",
      "Desktop",
    ]);
    for (const seed of BUILT_IN_LISTENING_PROFILES) {
      expect(EqBandsSchema.safeParse(seed.bands).success).toBe(true);
      expect(seed.preampDb).toBeGreaterThanOrEqual(EQ_MIN_DB);
      expect(seed.preampDb).toBeLessThanOrEqual(EQ_MAX_DB);
      expect(getBuiltInListeningProfileSeed(seed.id)).toEqual(seed);
    }
  });

  it("clamps EQ gains strictly to [-12, 12] dB and normalizes edge values", () => {
    expect(clampEqDb(0)).toBe(0);
    expect(clampEqDb(-0)).toBe(0);
    expect(clampEqDb(6.5)).toBe(6.5);
    expect(clampEqDb(-12)).toBe(-12);
    expect(clampEqDb(12)).toBe(12);
    expect(clampEqDb(18.5)).toBe(12);
    expect(clampEqDb(-25)).toBe(-12);
    expect(clampEqDb(Number.POSITIVE_INFINITY)).toBe(12);
    expect(clampEqDb(Number.NEGATIVE_INFINITY)).toBe(-12);
    expect(clampEqDb(Number.NaN)).toBe(0);
  });

  it("computes effective EQ by summing ListeningProfile and TrackEqOverride with [-12, 12] clamping", () => {
    const effective = computeEffectiveEq(
      {
        bands: { hz60: 8, hz230: -9, hz910: 2.5, hz3600: 12, hz14000: -12 },
        preampDb: -7,
      },
      {
        bands: { hz60: 7, hz230: -6, hz910: -1.5, hz3600: 3, hz14000: -4 },
        preampDb: -8,
      },
    );

    expect(effective).toEqual({
      bands: {
        hz60: 12,
        hz230: -12,
        hz910: 1,
        hz3600: 12,
        hz14000: -12,
      },
      preampDb: -12,
    });
  });

  it("handles null or undefined profile / override inputs cleanly", () => {
    expect(computeEffectiveEq(null, null)).toEqual(FLAT_EQ_SETTINGS);
    expect(computeEffectiveEq(undefined, undefined)).toEqual(FLAT_EQ_SETTINGS);

    const onlyOverride = computeEffectiveEq(null, {
      bands: { hz60: 3, hz230: 0, hz910: -2, hz3600: 1, hz14000: 4 },
      preampDb: -1,
    });
    expect(onlyOverride).toEqual({
      bands: { hz60: 3, hz230: 0, hz910: -2, hz3600: 1, hz14000: 4 },
      preampDb: -1,
    });
  });

  it("converts dB to linear gain and detects flat EQ settings", () => {
    expect(dbToLinearGain(0)).toBeCloseTo(1, 6);
    expect(dbToLinearGain(-6)).toBeCloseTo(0.501187, 5);
    expect(dbToLinearGain(6)).toBeCloseTo(1.995262, 5);
    expect(dbToLinearGain(30)).toBeCloseTo(dbToLinearGain(12), 6);

    expect(isFlatEq(FLAT_EQ_SETTINGS)).toBe(true);
    expect(
      isFlatEq({
        bands: { hz60: 0.5, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
        preampDb: 0,
      }),
    ).toBe(false);
    expect(
      isFlatEq({
        bands: FLAT_EQ_SETTINGS.bands,
        preampDb: -1,
      }),
    ).toBe(false);
  });

  it("validates ListeningProfile and TrackEqOverride schemas strictly", () => {
    const now = "2026-12-18T00:00:00.000Z";
    expect(
      ListeningProfileSchema.safeParse({
        id: "builtin-car",
        name: "Car",
        isBuiltIn: true,
        bands: { hz60: 3.5, hz230: -1.5, hz910: 1, hz3600: 2.5, hz14000: 2 },
        preampDb: -1.5,
        createdAt: now,
        updatedAt: now,
      }).success,
    ).toBe(true);

    expect(
      TrackEqOverrideSchema.safeParse({
        trackId: "track-1",
        bands: { hz60: 13, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
        preampDb: 0,
        updatedAt: now,
      }).success,
    ).toBe(false);
  });

  it("computes loudness normalization preamp targeting -11 LUFS clamped to [-4, +6] dB", () => {
    const flatBands = { hz60: -20, hz230: -20, hz910: -20, hz3600: -20, hz14000: -20 };

    expect(
      computeAutoEqFromMeasurements({
        integratedLufs: LOUDNESS_TARGET_LUFS,
        bandLevelsDb: flatBands,
      }).recommendedPreampDb,
    ).toBe(0);

    expect(
      computeAutoEqFromMeasurements({
        integratedLufs: -14.5,
        bandLevelsDb: flatBands,
      }).recommendedPreampDb,
    ).toBe(3.5);

    expect(
      computeAutoEqFromMeasurements({
        integratedLufs: -8.6,
        bandLevelsDb: flatBands,
      }).recommendedPreampDb,
    ).toBe(-2.4);

    // Very quiet master (-28 LUFS -> +17 dB raw) clamped safely to +6 dB
    expect(
      computeAutoEqFromMeasurements({
        integratedLufs: -28,
        bandLevelsDb: flatBands,
      }).recommendedPreampDb,
    ).toBe(AUTO_EQ_PREAMP_MAX_DB);

    // Very loud master (-5 LUFS -> -6 dB raw) clamped safely to -4 dB
    expect(
      computeAutoEqFromMeasurements({
        integratedLufs: -5,
        bandLevelsDb: flatBands,
      }).recommendedPreampDb,
    ).toBe(AUTO_EQ_PREAMP_MIN_DB);

    // Non-finite LUFS falls back safely to 0 dB
    expect(
      computeAutoEqFromMeasurements({
        integratedLufs: Number.NaN,
        bandLevelsDb: flatBands,
      }).recommendedPreampDb,
    ).toBe(0);
  });

  it("computes conservative 5-band Auto-EQ clamped strictly to [-3.5, +3.5] dB", () => {
    // Track matching the warm reference curve yields flat Auto-EQ
    const referenceMatched = computeAutoEqFromMeasurements({
      integratedLufs: -14,
      bandLevelsDb: {
        hz60: -20 + AUTO_EQ_REFERENCE_CURVE_DB.hz60,
        hz230: -20 + AUTO_EQ_REFERENCE_CURVE_DB.hz230,
        hz910: -20 + AUTO_EQ_REFERENCE_CURVE_DB.hz910,
        hz3600: -20 + AUTO_EQ_REFERENCE_CURVE_DB.hz3600,
        hz14000: -20 + AUTO_EQ_REFERENCE_CURVE_DB.hz14000,
      },
    });
    expect(referenceMatched.autoEqBands).toEqual(FLAT_EQ_BANDS);

    // Extreme bass-shy, ultra-bright track is clamped to [-3.5, +3.5] dB
    const extremeBright = computeAutoEqFromMeasurements({
      integratedLufs: -12,
      bandLevelsDb: {
        hz60: -45,
        hz230: -32,
        hz910: -22,
        hz3600: -10,
        hz14000: -5,
      },
    });
    expect(extremeBright.autoEqBands.hz60).toBe(AUTO_EQ_BAND_MAX_DB);
    expect(extremeBright.autoEqBands.hz14000).toBe(AUTO_EQ_BAND_MIN_DB);
    for (const def of EQ_BAND_DEFINITIONS) {
      const value = extremeBright.autoEqBands[def.key];
      expect(value).toBeGreaterThanOrEqual(AUTO_EQ_BAND_MIN_DB);
      expect(value).toBeLessThanOrEqual(AUTO_EQ_BAND_MAX_DB);
    }

    // Complete silence returns flat Auto-EQ bands without NaN
    const silent = computeAutoEqFromMeasurements({
      integratedLufs: -70,
      bandLevelsDb: { hz60: -91, hz230: -91, hz910: -91, hz3600: -91, hz14000: -91 },
    });
    expect(silent.autoEqBands).toEqual(FLAT_EQ_BANDS);

    // Single band at silence floor (e.g., ultrasonic roll-off) stays 0 while others still compute
    const bandLimited = computeAutoEqFromMeasurements({
      integratedLufs: -15,
      bandLevelsDb: {
        hz60: -24,
        hz230: -20,
        hz910: -20,
        hz3600: -16,
        hz14000: Number.NEGATIVE_INFINITY,
      },
    });
    expect(bandLimited.autoEqBands.hz14000).toBe(0);
    expect(bandLimited.autoEqBands.hz60).toBeGreaterThan(0);
    expect(bandLimited.autoEqBands.hz3600).toBeLessThan(0);
  });

  it("enforces manual override > Auto-EQ > flat precedence layered with ListeningProfile and loudness normalization", () => {
    const profile = {
      bands: { hz60: 3, hz230: -1, hz910: 0.5, hz3600: 2, hz14000: 1.5 },
      preampDb: -1.5,
    };
    const analysis: TrackAudioAnalysis = {
      trackId: "track-1",
      integratedLufs: -16,
      recommendedPreampDb: 5,
      autoEqBands: { hz60: 2, hz230: 0.5, hz910: -0.5, hz3600: -1, hz14000: -1.5 },
      analyzedAt: "2026-12-18T00:00:00.000Z",
    };
    const manualOverride = {
      bands: { hz60: -2, hz230: 1, hz910: 0, hz3600: 0.5, hz14000: 1 },
      preampDb: -2,
    };

    // 1. Auto-EQ ON + Loudness ON (no manual override)
    expect(
      computeEffectiveEq(profile, null, {
        trackAnalysis: analysis,
        autoEqEnabled: true,
        loudnessNormalizationEnabled: true,
      }),
    ).toEqual({
      bands: { hz60: 5, hz230: -0.5, hz910: 0, hz3600: 1, hz14000: 0 },
      preampDb: 3.5,
    });

    // 2. Manual TrackEqOverride takes precedence over Auto-EQ bands, while loudness preamp still layers when enabled
    expect(
      computeEffectiveEq(profile, manualOverride, {
        trackAnalysis: analysis,
        autoEqEnabled: true,
        loudnessNormalizationEnabled: true,
      }),
    ).toEqual({
      bands: { hz60: 1, hz230: 0, hz910: 0.5, hz3600: 2.5, hz14000: 2.5 },
      preampDb: 1.5,
    });

    // 3. Auto-EQ OFF + Loudness OFF falls back to ListeningProfile + flat
    expect(
      computeEffectiveEq(profile, null, {
        trackAnalysis: analysis,
        autoEqEnabled: false,
        loudnessNormalizationEnabled: false,
      }),
    ).toEqual(profile);

    // 4. Extreme combined preamp/bands remain clamped safely within [-12, +12] dB
    const loudProfile = {
      bands: { hz60: 11, hz230: -11, hz910: 0, hz3600: 11, hz14000: -11 },
      preampDb: 9,
    };
    const extremeAnalysis: TrackAudioAnalysis = {
      ...analysis,
      recommendedPreampDb: 6,
      autoEqBands: { hz60: 3.5, hz230: -3.5, hz910: 0, hz3600: 3.5, hz14000: -3.5 },
    };
    expect(
      computeEffectiveEq(loudProfile, null, {
        trackAnalysis: extremeAnalysis,
        autoEqEnabled: true,
        loudnessNormalizationEnabled: true,
      }),
    ).toEqual({
      bands: { hz60: 12, hz230: -11.8, hz910: 0, hz3600: 12, hz14000: -12 },
      preampDb: 12,
    });
  });

  it("validates TrackAudioAnalysis and AudioAnalysisBatchStatus schemas strictly", () => {
    const now = "2026-12-18T00:00:00.000Z";
    expect(
      TrackAudioAnalysisSchema.safeParse({
        trackId: "track-1",
        integratedLufs: -15.4,
        recommendedPreampDb: 1.4,
        autoEqBands: { hz60: 1.2, hz230: 0.3, hz910: -0.2, hz3600: -0.5, hz14000: -0.8 },
        analyzedAt: now,
      }).success,
    ).toBe(true);

    // Preamp outside [-6, 6] rejected
    expect(
      TrackAudioAnalysisSchema.safeParse({
        trackId: "track-1",
        integratedLufs: -25,
        recommendedPreampDb: 7,
        autoEqBands: FLAT_EQ_BANDS,
        analyzedAt: now,
      }).success,
    ).toBe(false);

    // Auto-EQ band outside [-3.5, 3.5] rejected
    expect(
      TrackAudioAnalysisSchema.safeParse({
        trackId: "track-1",
        integratedLufs: -14,
        recommendedPreampDb: 0,
        autoEqBands: { hz60: 4, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
        analyzedAt: now,
      }).success,
    ).toBe(false);

    expect(
      AudioAnalysisBatchStatusSchema.safeParse({
        state: "running",
        totalTracks: 100,
        analyzedTracks: 25,
        unanalyzedTracks: 75,
        queuedTracks: 73,
        activeTracks: 2,
        processedInBatch: 25,
        failedInBatch: 0,
        startedAt: now,
        finishedAt: null,
      }).success,
    ).toBe(true);
  });
});
