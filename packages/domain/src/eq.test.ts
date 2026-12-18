import { describe, expect, it } from "vitest";
import {
  BUILT_IN_LISTENING_PROFILES,
  EQ_BAND_DEFINITIONS,
  EQ_MAX_DB,
  EQ_MIN_DB,
  EqBandsSchema,
  FLAT_EQ_SETTINGS,
  ListeningProfileSchema,
  TrackEqOverrideSchema,
  clampEqDb,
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

  it("seeds all five built-in ListeningProfiles with valid bounds", () => {
    expect(BUILT_IN_LISTENING_PROFILES.map((p) => p.name)).toEqual([
      "Flat",
      "Car",
      "Headphones",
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
});
