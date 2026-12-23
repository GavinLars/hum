import { describe, expect, it } from "vitest";
import type { AudioFeatures } from "./audio-features.js";
import {
  type FlowOrderTrackInput,
  computeFlowOrder,
  scoreBpmCompatibility,
  scoreCamelotCompatibility,
  scoreTransition,
} from "./flow-order.js";

function makeFeatures(overrides: Partial<AudioFeatures> = {}): AudioFeatures {
  return {
    bpm: 120,
    musicalKey: "8A",
    energy: 0.65,
    valence: 0.55,
    introSilenceMs: 200,
    outroSilenceMs: 300,
    featuresSource: "python_dsp",
    ...overrides,
  };
}

function makeTrack(
  id: string,
  overrides: Partial<Omit<FlowOrderTrackInput, "id">> = {},
): FlowOrderTrackInput {
  return {
    id,
    artist: `Artist ${id}`,
    albumArtist: null,
    genres: ["Pop"],
    integratedLufs: -11,
    audioFeatures: makeFeatures(),
    ...overrides,
  };
}

describe("FlowOrder Camelot & BPM scoring", () => {
  it("scores exact, relative major/minor, and ±1 Camelot steps highest", () => {
    const exact = scoreCamelotCompatibility("8A", "8A");
    const relative = scoreCamelotCompatibility("8A", "8B");
    const plusOne = scoreCamelotCompatibility("8A", "9A");
    const wrapAround = scoreCamelotCompatibility("12A", "1A");
    const distant = scoreCamelotCompatibility("8A", "2B");

    expect(exact).toEqual({ score: 1, harmonicMatch: true });
    expect(relative.harmonicMatch).toBe(true);
    expect(plusOne.harmonicMatch).toBe(true);
    expect(wrapAround.harmonicMatch).toBe(true);
    expect(distant.harmonicMatch).toBe(false);
    expect(exact.score).toBeGreaterThan(relative.score);
    expect(relative.score).toBeGreaterThan(distant.score);
    expect(plusOne.score).toBeGreaterThan(distant.score);
  });

  it("rewards BPM matches within ±8% as well as half-time and double-time alignment", () => {
    const exact = scoreBpmCompatibility(120, 120);
    const within8Pct = scoreBpmCompatibility(120, 128);
    const doubleTime = scoreBpmCompatibility(70, 140);
    const halfTime = scoreBpmCompatibility(140, 70);
    const mismatch = scoreBpmCompatibility(80, 130);

    expect(exact.tempoMatch).toBe(true);
    expect(within8Pct.tempoMatch).toBe(true);
    expect(doubleTime.tempoMatch).toBe(true);
    expect(halfTime.tempoMatch).toBe(true);
    expect(mismatch.tempoMatch).toBe(false);

    expect(exact.score).toBeGreaterThan(within8Pct.score);
    expect(doubleTime.score).toBeGreaterThan(0.9);
    expect(halfTime.score).toBeGreaterThan(0.9);
    expect(within8Pct.score).toBeGreaterThan(mismatch.score);
  });

  it("penalizes jarring energy jumps and back-to-back same-artist transitions", () => {
    const calmA = makeTrack("a", {
      artist: "Luna",
      audioFeatures: makeFeatures({ bpm: 90, musicalKey: "8A", energy: 0.2, valence: 0.4 }),
    });
    const calmB = makeTrack("b", {
      artist: "Nova",
      audioFeatures: makeFeatures({ bpm: 92, musicalKey: "9A", energy: 0.25, valence: 0.45 }),
    });
    const calmSameArtist = makeTrack("c", {
      artist: "Luna",
      audioFeatures: makeFeatures({ bpm: 92, musicalKey: "9A", energy: 0.25, valence: 0.45 }),
    });
    const hype = makeTrack("d", {
      artist: "Blitz",
      audioFeatures: makeFeatures({ bpm: 155, musicalKey: "2B", energy: 0.95, valence: 0.85 }),
    });

    const smoothPair = scoreTransition(calmA, calmB, "smooth");
    const sameArtistPair = scoreTransition(calmA, calmSameArtist, "smooth");
    const jarringPair = scoreTransition(calmA, hype, "smooth");

    expect(smoothPair.harmonicMatch).toBe(true);
    expect(smoothPair.tempoMatch).toBe(true);
    expect(smoothPair.score).toBeGreaterThan(jarringPair.score + 0.4);
    expect(smoothPair.score).toBeGreaterThan(sameArtistPair.score);
  });
});

describe("computeFlowOrder", () => {
  it("preserves anchorTrackId at index 0 and groups harmonically/rhythmically compatible tracks", () => {
    const tracks: FlowOrderTrackInput[] = [
      makeTrack("t1", {
        artist: "A1",
        audioFeatures: makeFeatures({ bpm: 120, musicalKey: "8A", energy: 0.7 }),
      }),
      makeTrack("t2", {
        artist: "A2",
        audioFeatures: makeFeatures({ bpm: 78, musicalKey: "2B", energy: 0.25 }),
      }),
      makeTrack("t3", {
        artist: "A3",
        audioFeatures: makeFeatures({ bpm: 124, musicalKey: "9A", energy: 0.72 }),
      }),
      makeTrack("t4", {
        artist: "A4",
        audioFeatures: makeFeatures({ bpm: 80, musicalKey: "3B", energy: 0.28 }),
      }),
      makeTrack("t5", {
        artist: "A5",
        audioFeatures: makeFeatures({ bpm: 118, musicalKey: "8B", energy: 0.68 }),
      }),
    ];

    const result = computeFlowOrder(tracks, { anchorTrackId: "t1", mode: "smooth" });
    expect(result.trackIds[0]).toBe("t1");
    expect(result.trackIds).toHaveLength(5);
    expect(new Set(result.trackIds)).toEqual(new Set(["t1", "t2", "t3", "t4", "t5"]));
    // High-energy 120 BPM cluster (t1, t3, t5) should stay together before shifting to 78-80 BPM (t2, t4).
    const firstThree = new Set(result.trackIds.slice(0, 3));
    expect(firstThree).toEqual(new Set(["t1", "t3", "t5"]));
    expect(result.summary.harmonicMatches).toBeGreaterThanOrEqual(2);
    expect(result.summary.tempoMatches).toBeGreaterThanOrEqual(2);
    expect(result.summary.analyzedTrackCount).toBe(5);
    expect(result.summary.transitionCount).toBe(4);
  });

  it("produces deterministic output across repeated calls", () => {
    const tracks: FlowOrderTrackInput[] = [
      makeTrack("a", { audioFeatures: makeFeatures({ bpm: 100, musicalKey: "5A", energy: 0.4 }) }),
      makeTrack("b", { audioFeatures: makeFeatures({ bpm: 104, musicalKey: "6A", energy: 0.5 }) }),
      makeTrack("c", {
        audioFeatures: makeFeatures({ bpm: 132, musicalKey: "11B", energy: 0.85 }),
      }),
      makeTrack("d", { audioFeatures: makeFeatures({ bpm: 128, musicalKey: "12B", energy: 0.8 }) }),
    ];

    const first = computeFlowOrder(tracks, { mode: "build" });
    const second = computeFlowOrder(tracks, { mode: "build" });
    expect(first).toEqual(second);
    expect(first.trackIds[0]).toBe("a");
  });

  it("supports wind_down mode starting from higher energy", () => {
    const tracks: FlowOrderTrackInput[] = [
      makeTrack("quiet", {
        audioFeatures: makeFeatures({ bpm: 78, musicalKey: "4A", energy: 0.2 }),
      }),
      makeTrack("mid", {
        audioFeatures: makeFeatures({ bpm: 105, musicalKey: "5A", energy: 0.55 }),
      }),
      makeTrack("peak", {
        audioFeatures: makeFeatures({ bpm: 128, musicalKey: "6A", energy: 0.92 }),
      }),
    ];

    const result = computeFlowOrder(tracks, { mode: "wind_down" });
    expect(result.trackIds).toEqual(["peak", "mid", "quiet"]);
  });

  it("gracefully handles tracks without AudioFeatures using genre and LUFS fallback", () => {
    const tracks: FlowOrderTrackInput[] = [
      makeTrack("jazz-1", {
        genres: ["Jazz", "Instrumental"],
        integratedLufs: -18,
        audioFeatures: null,
      }),
      makeTrack("metal-1", {
        genres: ["Metal", "Hard Rock"],
        integratedLufs: -7,
        audioFeatures: null,
      }),
      makeTrack("jazz-2", {
        genres: ["Jazz", "Acoustic"],
        integratedLufs: -17.5,
        audioFeatures: null,
      }),
      makeTrack("metal-2", {
        genres: ["Metal"],
        integratedLufs: -7.5,
        audioFeatures: null,
      }),
    ];

    const result = computeFlowOrder(tracks, { anchorTrackId: "jazz-1", mode: "smooth" });
    expect(result.trackIds).toHaveLength(4);
    expect(result.trackIds[0]).toBe("jazz-1");
    expect(result.trackIds[1]).toBe("jazz-2");
    expect(result.summary.analyzedTrackCount).toBe(0);
    expect(result.summary.averageScore).toBeGreaterThan(0);
  });

  it("sequences 150 tracks quickly and preserves all unique track IDs", () => {
    const camelotKeys = [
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
    ] as const;
    const tracks: FlowOrderTrackInput[] = Array.from({ length: 150 }, (_, idx) =>
      makeTrack(`track-${idx}`, {
        artist: `Artist ${idx % 25}`,
        genres: idx % 2 === 0 ? ["Electronic", "House"] : ["Indie", "Pop"],
        audioFeatures: makeFeatures({
          bpm: 80 + ((idx * 17) % 80),
          musicalKey: camelotKeys[idx % camelotKeys.length] ?? "8A",
          energy: 0.2 + ((idx * 13) % 75) / 100,
          valence: 0.25 + ((idx * 7) % 65) / 100,
        }),
      }),
    );

    const start = performance.now();
    const result = computeFlowOrder(tracks, { anchorTrackId: "track-0", mode: "smooth" });
    const elapsedMs = performance.now() - start;

    expect(result.trackIds).toHaveLength(150);
    expect(result.trackIds[0]).toBe("track-0");
    expect(new Set(result.trackIds).size).toBe(150);
    expect(elapsedMs).toBeLessThan(200);
  });

  it("handles empty/single-track lists cleanly and does not apply same-artist penalties to Unknown Artist tracks", () => {
    const empty = computeFlowOrder([]);
    expect(empty.trackIds).toEqual([]);
    expect(empty.summary.transitionCount).toBe(0);

    const single = computeFlowOrder([makeTrack("solo")]);
    expect(single.trackIds).toEqual(["solo"]);
    expect(single.summary.transitionCount).toBe(0);

    const features = makeFeatures({ bpm: 120, musicalKey: "8A", energy: 0.65, valence: 0.6 });
    const unknownA = makeTrack("u1", { artist: "Unknown Artist", audioFeatures: features });
    const unknownB = makeTrack("u2", { artist: "Unknown Artist", audioFeatures: features });
    const knownA = makeTrack("k1", { artist: "Known Band", audioFeatures: features });
    const knownB = makeTrack("k2", { artist: "Known Band", audioFeatures: features });

    expect(scoreTransition(unknownA, unknownB).score).toBeGreaterThan(
      scoreTransition(knownA, knownB).score,
    );
  });
});
