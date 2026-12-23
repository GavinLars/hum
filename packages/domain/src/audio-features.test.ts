import { describe, expect, it } from "vitest";
import {
  AudioFeaturesSchema,
  AudioFeaturesSourceSchema,
  AudioFeaturesStatusSchema,
  CAMELOT_KEYS,
  CamelotKeySchema,
  EstimateMissingAudioFeaturesResultSchema,
  FLAT_EQ_BANDS,
  TrackAudioAnalysisSchema,
  estimateHeuristicAudioFeatures,
} from "./index.js";

describe("@hum/domain AudioFeatures schemas & heuristic estimator", () => {
  it("validates all 24 Camelot keys and rejects invalid key strings", () => {
    expect(CAMELOT_KEYS).toHaveLength(24);
    for (const key of CAMELOT_KEYS) {
      expect(CamelotKeySchema.safeParse(key).success).toBe(true);
    }

    for (const invalid of ["0A", "13A", "13B", "8a", "8b", "C major", "Am", "", "1C"]) {
      expect(CamelotKeySchema.safeParse(invalid).success).toBe(false);
    }
  });

  it("enforces strict bounds on AudioFeaturesSchema and TrackAudioAnalysisSchema", () => {
    expect(AudioFeaturesSourceSchema.options).toEqual(["heuristic", "python_dsp"]);

    const validDsp = {
      bpm: 124.5,
      musicalKey: "8A" as const,
      energy: 0.78,
      valence: 0.62,
      introSilenceMs: 350,
      outroSilenceMs: 1200,
      featuresSource: "python_dsp" as const,
    };
    expect(AudioFeaturesSchema.parse(validDsp)).toEqual(validDsp);

    // Reject non-positive BPM, out-of-range energy/valence, negative or fractional silence ms, and extra keys
    expect(AudioFeaturesSchema.safeParse({ ...validDsp, bpm: 0 }).success).toBe(false);
    expect(AudioFeaturesSchema.safeParse({ ...validDsp, bpm: -120 }).success).toBe(false);
    expect(AudioFeaturesSchema.safeParse({ ...validDsp, energy: -0.01 }).success).toBe(false);
    expect(AudioFeaturesSchema.safeParse({ ...validDsp, energy: 1.01 }).success).toBe(false);
    expect(AudioFeaturesSchema.safeParse({ ...validDsp, valence: -0.1 }).success).toBe(false);
    expect(AudioFeaturesSchema.safeParse({ ...validDsp, valence: 1.2 }).success).toBe(false);
    expect(AudioFeaturesSchema.safeParse({ ...validDsp, introSilenceMs: -1 }).success).toBe(false);
    expect(AudioFeaturesSchema.safeParse({ ...validDsp, introSilenceMs: 12.5 }).success).toBe(
      false,
    );
    expect(AudioFeaturesSchema.safeParse({ ...validDsp, outroSilenceMs: -5 }).success).toBe(false);
    expect(AudioFeaturesSchema.safeParse({ ...validDsp, extraField: true }).success).toBe(false);

    // TrackAudioAnalysis accepts omitted, null, or full audioFeatures
    const baseAnalysis = {
      trackId: "trk-1",
      integratedLufs: -11.5,
      recommendedPreampDb: 0.5,
      autoEqBands: FLAT_EQ_BANDS,
      analyzedAt: "2026-12-22T00:00:00.000Z",
    };
    expect(TrackAudioAnalysisSchema.safeParse(baseAnalysis).success).toBe(true);
    expect(
      TrackAudioAnalysisSchema.safeParse({ ...baseAnalysis, audioFeatures: null }).success,
    ).toBe(true);
    expect(
      TrackAudioAnalysisSchema.safeParse({ ...baseAnalysis, audioFeatures: validDsp }).success,
    ).toBe(true);

    // Status & batch result schemas validate cleanly
    const status = {
      totalTracks: 100,
      pythonDspCount: 25,
      heuristicCount: 60,
      unanalyzedCount: 15,
    };
    expect(AudioFeaturesStatusSchema.parse(status)).toEqual(status);
    expect(
      EstimateMissingAudioFeaturesResultSchema.parse({
        estimatedCount: 15,
        skippedPythonDspCount: 25,
        skippedExistingHeuristicCount: 60,
        status: { totalTracks: 100, pythonDspCount: 25, heuristicCount: 75, unanalyzedCount: 0 },
      }).estimatedCount,
    ).toBe(15);
  });

  it("deterministically differentiates acoustic profiles across genres, LUFS, EQ shape, and duration", () => {
    const quietAmbient = estimateHeuristicAudioFeatures(
      { durationSeconds: 480, genres: ["Ambient", "Drone"] },
      {
        integratedLufs: -22,
        autoEqBands: { hz60: 2.2, hz230: 0.4, hz910: 0, hz3600: 1.8, hz14000: 1.5 },
      },
    );
    const loudEdm = estimateHeuristicAudioFeatures(
      { durationSeconds: 185, genres: ["EDM", "Dance"] },
      {
        integratedLufs: -7.5,
        autoEqBands: { hz60: -2.4, hz230: -0.2, hz910: 0, hz3600: -1.8, hz14000: -1.5 },
      },
    );
    const hipHop = estimateHeuristicAudioFeatures(
      { durationSeconds: 215, genres: ["Hip-Hop"] },
      {
        integratedLufs: -9.5,
        autoEqBands: { hz60: -2.5, hz230: 0, hz910: 0, hz3600: -0.4, hz14000: 0.2 },
      },
    );
    const darkMetal = estimateHeuristicAudioFeatures(
      { durationSeconds: 240, genres: ["Metal"] },
      {
        integratedLufs: -7,
        autoEqBands: { hz60: -1.5, hz230: 0, hz910: 0, hz3600: -1.0, hz14000: 0.5 },
      },
    );
    const discoFunk = estimateHeuristicAudioFeatures(
      { durationSeconds: 205, genres: ["Disco", "Funk"] },
      {
        integratedLufs: -10,
        autoEqBands: { hz60: -1.2, hz230: 0, hz910: 0, hz3600: -1.5, hz14000: -1.2 },
      },
    );

    // Deterministic repeatability
    expect(
      estimateHeuristicAudioFeatures(
        { durationSeconds: 185, genres: ["EDM", "Dance"] },
        {
          integratedLufs: -7.5,
          autoEqBands: { hz60: -2.4, hz230: -0.2, hz910: 0, hz3600: -1.8, hz14000: -1.5 },
        },
      ),
    ).toEqual(loudEdm);

    // Heuristic estimator populates baseline bpm, energy, valence and leaves DSP-only fields null
    for (const features of [quietAmbient, loudEdm, hipHop, darkMetal, discoFunk]) {
      expect(features.featuresSource).toBe("heuristic");
      expect(features.musicalKey).toBeNull();
      expect(features.introSilenceMs).toBeNull();
      expect(features.outroSilenceMs).toBeNull();
      expect(features.bpm).not.toBeNull();
      expect(features.energy).not.toBeNull();
      expect(features.valence).not.toBeNull();
      expect(AudioFeaturesSchema.safeParse(features).success).toBe(true);
    }

    // Ordering invariants across contrasting acoustic profiles
    expect(loudEdm.energy ?? 0).toBeGreaterThan((quietAmbient.energy ?? 1) + 0.5);
    expect(loudEdm.bpm ?? 0).toBeGreaterThan((quietAmbient.bpm ?? 999) + 45);
    expect(hipHop.bpm ?? 999).toBeLessThan(loudEdm.bpm ?? 0);
    expect(hipHop.energy ?? 0).toBeGreaterThan((quietAmbient.energy ?? 1) + 0.35);
    expect(discoFunk.valence ?? 0).toBeGreaterThan(darkMetal.valence ?? 1);
  });

  it("handles missing analysis, empty genres, and non-finite inputs safely", () => {
    const noAnalysis = estimateHeuristicAudioFeatures({
      durationSeconds: 195,
      genres: [],
    });
    expect(noAnalysis.featuresSource).toBe("heuristic");
    expect(noAnalysis.bpm).toBeGreaterThan(0);
    expect(noAnalysis.energy).toBeGreaterThanOrEqual(0);
    expect(noAnalysis.energy).toBeLessThanOrEqual(1);
    expect(noAnalysis.valence).toBeGreaterThanOrEqual(0);
    expect(noAnalysis.valence).toBeLessThanOrEqual(1);

    const nonFinite = estimateHeuristicAudioFeatures(
      { durationSeconds: Number.NaN, genres: ["Unknown Local Genre"] },
      {
        integratedLufs: Number.NaN,
        autoEqBands: {
          hz60: Number.POSITIVE_INFINITY,
          hz230: 0,
          hz910: 0,
          hz3600: Number.NaN,
          hz14000: Number.NEGATIVE_INFINITY,
        },
      },
    );
    expect(AudioFeaturesSchema.safeParse(nonFinite).success).toBe(true);
  });
});
