import { describe, expect, it } from "vitest";
import {
  AUTO_VIBE_CONFIDENCE_THRESHOLD,
  type AudioFeatures,
  VIBE_IDS,
  classifyTrackVibes,
} from "./index.js";

function makeFeatures(overrides: Partial<AudioFeatures>): AudioFeatures {
  return {
    bpm: 112,
    musicalKey: "8A",
    energy: 0.55,
    valence: 0.52,
    introSilenceMs: 100,
    outroSilenceMs: 250,
    featuresSource: "python_dsp",
    ...overrides,
  };
}

describe("classifyTrackVibes", () => {
  it("assigns gym and hype to high-BPM, high-energy workout / EDM / rap tracks", () => {
    const result = classifyTrackVibes(
      {
        title: "PR Mode",
        album: "Heavy Sets",
        durationSeconds: 195,
        genres: ["Trap", "EDM"],
      },
      {
        integratedLufs: -8.2,
        autoEqBands: { hz60: -2.4, hz230: -0.4, hz910: 0, hz3600: -0.8, hz14000: -0.6 },
        audioFeatures: makeFeatures({ bpm: 146, energy: 0.91, valence: 0.64 }),
      },
    );

    expect(result.vibeIds).toContain("gym");
    expect(result.vibeIds).toContain("hype");
    expect(result.vibeIds).not.toContain("chill");
    expect(result.vibeIds).not.toContain("focus");
    expect(result.allScores.gym).toBeGreaterThanOrEqual(AUTO_VIBE_CONFIDENCE_THRESHOLD);
    expect(result.allScores.hype).toBeGreaterThanOrEqual(AUTO_VIBE_CONFIDENCE_THRESHOLD);
  });

  it("assigns car (and multi-vibe hype when energetic) to driving classic rock / road-trip anthems", () => {
    const result = classifyTrackVibes(
      {
        title: "Highway Horizon",
        album: "Open Road",
        durationSeconds: 230,
        genres: ["Classic Rock", "Pop Rock"],
      },
      {
        integratedLufs: -10.5,
        audioFeatures: makeFeatures({ bpm: 122, energy: 0.74, valence: 0.72 }),
      },
    );

    expect(result.vibeIds).toContain("car");
    expect(result.vibeIds).not.toContain("chill");
    expect(result.vibeIds).not.toContain("focus");
  });

  it("assigns chill and late-night to mellow nocturnal R&B / lo-fi grooves", () => {
    const result = classifyTrackVibes(
      {
        title: "Midnight Velvet",
        album: "After Hours",
        durationSeconds: 245,
        genres: ["R&B", "Lo-Fi"],
      },
      {
        integratedLufs: -14.2,
        audioFeatures: makeFeatures({ bpm: 84, energy: 0.34, valence: 0.38 }),
      },
    );

    expect(result.vibeIds).toContain("late-night");
    expect(result.vibeIds).toContain("chill");
    expect(result.vibeIds).not.toContain("gym");
    expect(result.vibeIds).not.toContain("hype");
  });

  it("assigns focus and flight (and chill) to long-form ambient / classical / soundtrack pieces", () => {
    const result = classifyTrackVibes(
      {
        title: "Nocturne in Drift",
        album: "Original Motion Picture Score",
        durationSeconds: 360,
        genres: ["Ambient", "Soundtrack"],
      },
      {
        integratedLufs: -17.5,
        audioFeatures: makeFeatures({ bpm: 74, energy: 0.22, valence: 0.36 }),
      },
    );

    expect(result.vibeIds).toContain("focus");
    expect(result.vibeIds).toContain("flight");
    expect(result.vibeIds).toContain("chill");
    expect(result.vibeIds).not.toContain("gym");
    expect(result.vibeIds).not.toContain("hype");
    expect(result.vibeIds).not.toContain("car");
  });

  it("recognizes instrumental title cues for focus even on sparse genre metadata", () => {
    const result = classifyTrackVibes(
      {
        title: "Study Piano Prelude (Instrumental)",
        album: "Solo Works",
        durationSeconds: 215,
        genres: [],
      },
      {
        integratedLufs: -16.0,
        audioFeatures: makeFeatures({ bpm: 88, energy: 0.28, valence: 0.45 }),
      },
    );

    expect(result.vibeIds).toContain("focus");
  });

  it("falls back cleanly to heuristic AudioFeatures when no analysis row exists yet", () => {
    const gymTrack = classifyTrackVibes({
      title: "Steel Tempo",
      durationSeconds: 180,
      genres: ["Metal", "Hard Rock"],
    });
    expect(gymTrack.vibeIds).toContain("gym");

    const chillTrack = classifyTrackVibes({
      title: "Porch Light",
      durationSeconds: 235,
      genres: ["Acoustic", "Indie Folk"],
    });
    expect(chillTrack.vibeIds).toContain("chill");
    expect(chillTrack.vibeIds).toContain("flight");
  });

  it("excludes seasonal/holiday genres from automatic non-holiday Vibe assignments", () => {
    const holidayTrack = classifyTrackVibes(
      {
        title: "Winter Sleigh Bells",
        durationSeconds: 190,
        genres: ["Pop", "Christmas"],
      },
      {
        integratedLufs: -9.5,
        audioFeatures: makeFeatures({ bpm: 132, energy: 0.85, valence: 0.9 }),
      },
    );

    expect(holidayTrack.vibeIds).toEqual([]);
    expect(holidayTrack.assignments).toEqual([]);
    for (const vibeId of VIBE_IDS) {
      expect(holidayTrack.allScores[vibeId]).toBe(0);
    }
  });

  it("returns deterministic, bounded [0, 1] scores sorted descending by confidence", () => {
    const input = {
      title: "Neon Drive",
      album: "Night Signals",
      durationSeconds: 240,
      genres: ["Synthwave", "Electronic"],
    };
    const analysis = {
      integratedLufs: -11.8,
      audioFeatures: makeFeatures({ bpm: 108, energy: 0.56, valence: 0.46 }),
    };

    const first = classifyTrackVibes(input, analysis);
    const second = classifyTrackVibes(input, analysis);
    expect(first).toEqual(second);

    for (const vibeId of VIBE_IDS) {
      expect(first.allScores[vibeId]).toBeGreaterThanOrEqual(0);
      expect(first.allScores[vibeId]).toBeLessThanOrEqual(1);
    }

    for (let i = 1; i < first.assignments.length; i += 1) {
      const prev = first.assignments[i - 1];
      const curr = first.assignments[i];
      if (prev && curr) {
        expect(prev.score).toBeGreaterThanOrEqual(curr.score);
      }
    }
  });
});
