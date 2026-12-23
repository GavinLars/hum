import { openHumDatabase } from "@hum/db";
import { describe, expect, it } from "vitest";
import { createPlaylistEngine } from "./engine.js";

describe("PlaylistEngine.computeFlowOrder", () => {
  it("hydrates SQLite AudioFeatures, genres, and LUFS and sequences tracks deterministically", () => {
    const db = openHumDatabase({ path: ":memory:" });
    try {
      const root = db.libraryRoots.create({
        name: "Music",
        kind: "watched",
        path: "/music",
      });

      const t1 = db.tracks.upsertTrack({
        libraryRootId: root.id,
        relativePath: "a.opus",
        contentHash: "h1",
        codec: "opus",
        bitrateKbps: 160,
        durationSeconds: 210,
        sizeBytes: 1000,
        mtimeMs: 1,
        metadata: {
          title: "Warmup",
          artist: "Alpha",
          album: "Set",
          albumArtist: null,
          discNumber: 1,
          trackNumber: 1,
          year: 2024,
          genres: ["House"],
        },
      });
      const t2 = db.tracks.upsertTrack({
        libraryRootId: root.id,
        relativePath: "b.opus",
        contentHash: "h2",
        codec: "opus",
        bitrateKbps: 160,
        durationSeconds: 210,
        sizeBytes: 1000,
        mtimeMs: 1,
        metadata: {
          title: "Acoustic Break",
          artist: "Beta",
          album: "Set",
          albumArtist: null,
          discNumber: 1,
          trackNumber: 2,
          year: 2024,
          genres: ["Acoustic"],
        },
      });
      const t3 = db.tracks.upsertTrack({
        libraryRootId: root.id,
        relativePath: "c.opus",
        contentHash: "h3",
        codec: "opus",
        bitrateKbps: 160,
        durationSeconds: 210,
        sizeBytes: 1000,
        mtimeMs: 1,
        metadata: {
          title: "Club Followup",
          artist: "Gamma",
          album: "Set",
          albumArtist: null,
          discNumber: 1,
          trackNumber: 3,
          year: 2024,
          genres: ["House"],
        },
      });

      db.eq.upsertTrackAudioFeatures(t1.id, {
        bpm: 124,
        musicalKey: "8A",
        energy: 0.78,
        valence: 0.65,
        introSilenceMs: 100,
        outroSilenceMs: 200,
        featuresSource: "python_dsp",
      });
      db.eq.upsertTrackAudioFeatures(t2.id, {
        bpm: 80,
        musicalKey: "2B",
        energy: 0.22,
        valence: 0.35,
        introSilenceMs: 100,
        outroSilenceMs: 200,
        featuresSource: "python_dsp",
      });
      db.eq.upsertTrackAudioFeatures(t3.id, {
        bpm: 126,
        musicalKey: "9A",
        energy: 0.8,
        valence: 0.68,
        introSilenceMs: 100,
        outroSilenceMs: 200,
        featuresSource: "python_dsp",
      });

      const engine = createPlaylistEngine({ sqlite: db.queryClient });
      const result = engine.computeFlowOrder({
        trackIds: [t1.id, t2.id, t3.id],
        anchorTrackId: t1.id,
        mode: "smooth",
      });

      expect(result.mode).toBe("smooth");
      expect(result.trackIds).toEqual([t1.id, t3.id, t2.id]);
      expect(result.summary.analyzedTrackCount).toBe(3);
      expect(result.summary.harmonicMatches).toBeGreaterThanOrEqual(1);
      expect(result.summary.tempoMatches).toBeGreaterThanOrEqual(1);
      expect(result.summary.transitionCount).toBe(2);
    } finally {
      db.close();
    }
  });
});
