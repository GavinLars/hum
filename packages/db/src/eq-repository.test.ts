import { createRequire } from "node:module";
import type { DatabaseSync, DatabaseSyncOptions } from "node:sqlite";
import {
  BUILT_IN_LISTENING_PROFILES,
  canonicalBuiltInListeningProfileId,
  getBuiltInListeningProfileSeed,
} from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { type HumDatabase, HumDatabaseError, openHumDatabase } from "./index.js";
import { HUM_MIGRATIONS, runMigrations } from "./migrations.js";

const openDbs: HumDatabase[] = [];

function createTestDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDbs.push(db);
  return db;
}

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
});

describe("@hum/db EqRepository", () => {
  it("seeds the seven built-in ListeningProfiles in canonical order", () => {
    const db = createTestDb();
    const profiles = db.eq.listProfiles();

    expect(profiles.map((p) => p.name)).toEqual(BUILT_IN_LISTENING_PROFILES.map((p) => p.name));
    expect(profiles.every((p) => p.isBuiltIn)).toBe(true);
    expect(profiles.find((p) => p.name === "Car")?.bands.hz60).toBe(3.5);
  });

  it("supports custom ListeningProfile CRUD and rejects duplicate names case-insensitively", () => {
    const db = createTestDb();

    const custom = db.eq.createProfile({
      name: "Late Night Studio",
      bands: { hz60: 2, hz230: -1, hz910: 0.5, hz3600: 1.5, hz14000: -0.5 },
      preampDb: -1,
    });
    expect(custom.isBuiltIn).toBe(false);
    expect(custom.name).toBe("Late Night Studio");
    expect(db.eq.getProfileById(custom.id)).toEqual(custom);

    expect(() =>
      db.eq.createProfile({
        name: "late night studio",
        bands: { hz60: 0, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
        preampDb: 0,
      }),
    ).toThrow(HumDatabaseError);

    const updated = db.eq.updateProfile(custom.id, {
      name: "Studio Monitors",
      bands: { hz60: 1, hz230: 0, hz910: 0, hz3600: 2, hz14000: 1 },
      preampDb: -0.5,
    });
    expect(updated?.name).toBe("Studio Monitors");
    expect(updated?.bands.hz3600).toBe(2);

    expect(db.eq.deleteProfile(custom.id)).toBe(true);
    expect(db.eq.deleteProfile(custom.id)).toBe(false);
    expect(db.eq.getProfileById(custom.id)).toBeNull();
  });

  it("allows tuning built-in profile EQ gains but blocks deleting or renaming built-in profiles", () => {
    const db = createTestDb();
    const car = db.eq.getProfileById("builtin-car");
    expect(car?.name).toBe("Car");

    const tuned = db.eq.updateProfile("builtin-car", {
      bands: { hz60: 5, hz230: -2, hz910: 0, hz3600: 3, hz14000: 1 },
      preampDb: -2.5,
    });
    expect(tuned?.bands.hz60).toBe(5);
    expect(tuned?.preampDb).toBe(-2.5);

    expect(() => db.eq.updateProfile("builtin-car", { name: "My Truck" })).toThrow(
      HumDatabaseError,
    );
    expect(() => db.eq.deleteProfile("builtin-car")).toThrow(HumDatabaseError);
  });

  it("persists, updates, resets, and cascades TrackEqOverride rows", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });
    const track = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "ambient/drift.flac",
      contentHash: "hash-drift",
      codec: "flac",
      bitrateKbps: 900,
      durationSeconds: 210,
      sizeBytes: 12_345_678,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Drift",
        artist: "Aether",
        album: "Stillness",
        albumArtist: "Aether",
        trackNumber: 1,
        year: 2025,
        genres: ["ambient"],
      },
    });

    expect(db.eq.getTrackOverride(track.id)).toBeNull();

    const saved = db.eq.upsertTrackOverride(track.id, {
      bands: { hz60: 2.5, hz230: -1, hz910: 0, hz3600: 1.5, hz14000: 3 },
      preampDb: -1,
    });
    expect(saved.trackId).toBe(track.id);
    expect(saved.bands.hz60).toBe(2.5);
    expect(db.eq.getTrackOverride(track.id)).toEqual(saved);

    const updated = db.eq.upsertTrackOverride(track.id, {
      bands: { hz60: -3, hz230: 0, hz910: 2, hz3600: 0, hz14000: 1 },
      preampDb: 0,
    });
    expect(updated.bands.hz60).toBe(-3);
    expect(updated.bands.hz910).toBe(2);

    expect(db.eq.deleteTrackOverride(track.id)).toBe(true);
    expect(db.eq.deleteTrackOverride(track.id)).toBe(false);
    expect(db.eq.getTrackOverride(track.id)).toBeNull();

    // Missing Track should raise NOT_FOUND
    expect(() =>
      db.eq.upsertTrackOverride("nonexistent-track", {
        bands: { hz60: 0, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
        preampDb: 0,
      }),
    ).toThrow(HumDatabaseError);

    // Cascade delete when library root / track is removed
    db.eq.upsertTrackOverride(track.id, {
      bands: { hz60: 4, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
      preampDb: -1,
    });
    db.libraryRoots.delete(root.id);
    expect(db.eq.getTrackOverride(track.id)).toBeNull();
  });

  it("persists, updates, counts, lists unanalyzed, and cascades TrackAudioAnalysis rows", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music-analysis",
      kind: "watched",
    });

    const trackA = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "a.flac",
      contentHash: "hash-a",
      codec: "flac",
      bitrateKbps: 900,
      durationSeconds: 180,
      sizeBytes: 10_000_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Track A",
        artist: "Artist",
        album: "Album",
        albumArtist: "Artist",
        trackNumber: 1,
        year: 2024,
        genres: ["rock"],
      },
    });

    const trackB = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "b.flac",
      contentHash: "hash-b",
      codec: "flac",
      bitrateKbps: 900,
      durationSeconds: 180,
      sizeBytes: 10_000_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Track B",
        artist: "Artist",
        album: "Album",
        albumArtist: "Artist",
        trackNumber: 2,
        year: 2024,
        genres: ["rock"],
      },
    });

    expect(db.eq.getTrackAudioAnalysis(trackA.id)).toBeNull();
    expect(db.eq.getAudioAnalysisCounts()).toEqual({
      totalTracks: 2,
      analyzedTracks: 0,
      unanalyzedTracks: 2,
    });
    expect(db.eq.listUnanalyzedTrackIds()).toEqual([trackA.id, trackB.id].sort());

    const saved = db.eq.upsertTrackAudioAnalysis(trackA.id, {
      integratedLufs: -18.2,
      recommendedPreampDb: 4.2,
      autoEqBands: { hz60: 1.5, hz230: 0.4, hz910: -0.2, hz3600: -0.6, hz14000: -1.1 },
    });
    expect(saved.trackId).toBe(trackA.id);
    expect(saved.integratedLufs).toBe(-18.2);
    expect(saved.recommendedPreampDb).toBe(4.2);
    expect(db.eq.getTrackAudioAnalysis(trackA.id)).toEqual(saved);

    expect(db.eq.getAudioAnalysisCounts()).toEqual({
      totalTracks: 2,
      analyzedTracks: 1,
      unanalyzedTracks: 1,
    });
    expect(db.eq.listUnanalyzedTrackIds()).toEqual([trackB.id]);

    // Idempotent update overwrites cleanly
    const updated = db.eq.upsertTrackAudioAnalysis(trackA.id, {
      integratedLufs: -12.5,
      recommendedPreampDb: -1.5,
      autoEqBands: { hz60: -0.5, hz230: 0, hz910: 0.2, hz3600: 0.5, hz14000: 0.8 },
    });
    expect(updated.recommendedPreampDb).toBe(-1.5);
    expect(db.eq.getTrackAudioAnalysis(trackA.id)).toEqual(updated);

    // Out-of-bounds values rejected
    expect(() =>
      db.eq.upsertTrackAudioAnalysis(trackB.id, {
        integratedLufs: -14,
        recommendedPreampDb: 8,
        autoEqBands: { hz60: 0, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
      }),
    ).toThrow(HumDatabaseError);

    expect(() =>
      db.eq.upsertTrackAudioAnalysis(trackB.id, {
        integratedLufs: -14,
        recommendedPreampDb: 0,
        autoEqBands: { hz60: 4.5, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
      }),
    ).toThrow(HumDatabaseError);

    // Unknown track fails with NOT_FOUND
    expect(() =>
      db.eq.upsertTrackAudioAnalysis("missing-track", {
        integratedLufs: -14,
        recommendedPreampDb: 0,
        autoEqBands: { hz60: 0, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
      }),
    ).toThrow(HumDatabaseError);

    // Cascade delete cleans up track_audio_analysis
    db.libraryRoots.delete(root.id);
    expect(db.eq.getTrackAudioAnalysis(trackA.id)).toBeNull();
    expect(db.eq.getAudioAnalysisCounts()).toEqual({
      totalTracks: 0,
      analyzedTracks: 0,
      unanalyzedTracks: 0,
    });
  });

  it("migrates a legacy 5-profile DB to seed AirPods / Earbuds and Phone Speaker and rename Headphones without touching custom profiles", () => {
    const nodeRequire = createRequire(import.meta.url);
    const sqliteMod = nodeRequire("node:sqlite") as {
      readonly DatabaseSync: new (path: string, options?: DatabaseSyncOptions) => DatabaseSync;
    };
    const legacyClient = new sqliteMod.DatabaseSync(":memory:", {
      enableForeignKeyConstraints: true,
    });

    try {
      // Apply migrations 0001..0007 manually to simulate a pre-Ticket-020 database.
      legacyClient.exec(`
        CREATE TABLE __hum_migrations (id TEXT PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL);
      `);
      for (const migration of HUM_MIGRATIONS) {
        if (migration.id === "0008_seed_mobile_eq_profiles") {
          break;
        }
        if (migration.apply) {
          migration.apply(legacyClient);
        } else {
          legacyClient.exec(migration.sql);
        }
        legacyClient
          .prepare("INSERT INTO __hum_migrations (id, applied_at) VALUES (?, ?)")
          .run(migration.id, "2026-12-17T00:00:00.000Z");
      }

      // Reset listening_profiles to the legacy 5 profiles (old "Headphones" name + user-tuned gain)
      // plus one custom user profile.
      legacyClient.exec("DELETE FROM listening_profiles;");
      const insertRow = legacyClient.prepare(`
        INSERT INTO listening_profiles (
          id, name, is_built_in, hz_60, hz_230, hz_910, hz_3600, hz_14000, preamp_db, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const ts = "2026-12-17T00:00:00.000Z";
      insertRow.run("builtin-flat", "Flat", 1, 0, 0, 0, 0, 0, 0, ts, ts);
      insertRow.run("builtin-car", "Car", 1, 3.5, -1.5, 1, 2.5, 2, -1.5, ts, ts);
      insertRow.run("builtin-headphones", "Headphones", 1, 4.5, 0.5, 0, 1.5, 2.5, -1, ts, ts);
      insertRow.run(
        "builtin-bluetooth-speaker",
        "Bluetooth Speaker",
        1,
        4,
        1.5,
        0.5,
        2,
        3,
        -2,
        ts,
        ts,
      );
      insertRow.run("builtin-desktop", "Desktop", 1, 1.5, -1, 0.5, 1.5, 1, -0.5, ts, ts);
      insertRow.run("custom-studio", "My Studio Monitors", 0, 1, -0.5, 0, 2, 1.5, -1, ts, ts);

      const migrationResult = runMigrations(legacyClient);
      expect(migrationResult.appliedIds).toContain("0008_seed_mobile_eq_profiles");

      const rows = legacyClient
        .prepare("SELECT id, name, is_built_in, hz_60 FROM listening_profiles ORDER BY id ASC")
        .all() as Array<{
        readonly id: string;
        readonly name: string;
        readonly is_built_in: number;
        readonly hz_60: number;
      }>;

      const byId = new Map(rows.map((r) => [r.id, r]));
      expect(byId.size).toBe(8);
      expect(byId.get("builtin-headphones")).toEqual({
        id: "builtin-headphones",
        name: "Over-Ear Headphones",
        is_built_in: 1,
        hz_60: 4.5,
      });
      expect(byId.get("builtin-airpods")).toEqual({
        id: "builtin-airpods",
        name: "AirPods / Earbuds",
        is_built_in: 1,
        hz_60: 1.5,
      });
      expect(byId.get("builtin-phone-speaker")).toEqual({
        id: "builtin-phone-speaker",
        name: "Phone Speaker",
        is_built_in: 1,
        hz_60: -3.5,
      });
      expect(byId.get("custom-studio")).toEqual({
        id: "custom-studio",
        name: "My Studio Monitors",
        is_built_in: 0,
        hz_60: 1,
      });

      // Re-running migration 0008 stays idempotent.
      legacyClient
        .prepare("DELETE FROM __hum_migrations WHERE id = ?")
        .run("0008_seed_mobile_eq_profiles");
      const reRun = runMigrations(legacyClient);
      expect(reRun.appliedIds).toEqual(["0008_seed_mobile_eq_profiles"]);
      expect(
        (
          legacyClient.prepare("SELECT COUNT(*) AS c FROM listening_profiles").get() as {
            c: number;
          }
        ).c,
      ).toBe(8);
    } finally {
      legacyClient.close();
    }
  });

  it("persists AudioFeatures, runs batch heuristic estimation, and never downgrades python_dsp rows", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music-features",
      kind: "watched",
    });

    const dspTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "edm/anthem.opus",
      contentHash: "hash-dsp",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 195,
      sizeBytes: 4_000_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Anthem",
        artist: "Pulse",
        album: "Neon",
        albumArtist: "Pulse",
        trackNumber: 1,
        year: 2025,
        genres: ["EDM"],
      },
    });

    const analyzedTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "ambient/drift.opus",
      contentHash: "hash-analyzed",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 460,
      sizeBytes: 6_000_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Deep Drift",
        artist: "Still",
        album: "Quiet",
        albumArtist: "Still",
        trackNumber: 1,
        year: 2025,
        genres: ["Ambient"],
      },
    });

    const unanalyzedTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "punk/sprint.opus",
      contentHash: "hash-unanalyzed",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 150,
      sizeBytes: 3_000_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Sprint",
        artist: "Fast Lane",
        album: "Rush",
        albumArtist: "Fast Lane",
        trackNumber: 1,
        year: 2025,
        genres: ["Pop Punk"],
      },
    });

    // Seed python_dsp features on dspTrack, and loudness-only analysis on analyzedTrack
    db.eq.upsertTrackAudioAnalysis(dspTrack.id, {
      integratedLufs: -8.2,
      recommendedPreampDb: -2.8,
      autoEqBands: { hz60: -1.5, hz230: 0, hz910: 0, hz3600: -0.8, hz14000: -1.0 },
      audioFeatures: {
        bpm: 128,
        musicalKey: "8A",
        energy: 0.91,
        valence: 0.72,
        introSilenceMs: 180,
        outroSilenceMs: 950,
        featuresSource: "python_dsp",
      },
    });

    db.eq.upsertTrackAudioAnalysis(analyzedTrack.id, {
      integratedLufs: -21.5,
      recommendedPreampDb: 6,
      autoEqBands: { hz60: 2.1, hz230: 0.5, hz910: 0, hz3600: 1.5, hz14000: 1.4 },
    });

    expect(db.eq.getAudioFeaturesStatus()).toEqual({
      totalTracks: 3,
      pythonDspCount: 1,
      heuristicCount: 0,
      unanalyzedCount: 2,
    });

    // Attempting to overwrite python_dsp row via heuristic upsertTrackAudioAnalysis or upsertTrackAudioFeatures
    // MUST preserve the python_dsp values while still allowing loudness/Auto-EQ refresh.
    const afterHeuristicAnalysis = db.eq.upsertTrackAudioAnalysis(dspTrack.id, {
      integratedLufs: -8.5,
      recommendedPreampDb: -2.5,
      autoEqBands: { hz60: -1.2, hz230: 0, hz910: 0, hz3600: -0.6, hz14000: -0.8 },
      audioFeatures: {
        bpm: 110,
        musicalKey: null,
        energy: 0.5,
        valence: 0.5,
        introSilenceMs: null,
        outroSilenceMs: null,
        featuresSource: "heuristic",
      },
    });
    expect(afterHeuristicAnalysis.integratedLufs).toBe(-8.5);
    expect(afterHeuristicAnalysis.audioFeatures).toEqual({
      bpm: 128,
      musicalKey: "8A",
      energy: 0.91,
      valence: 0.72,
      introSilenceMs: 180,
      outroSilenceMs: 950,
      featuresSource: "python_dsp",
    });

    const afterHeuristicFeatureUpsert = db.eq.upsertTrackAudioFeatures(dspTrack.id, {
      bpm: 99,
      musicalKey: null,
      energy: 0.2,
      valence: 0.2,
      introSilenceMs: null,
      outroSilenceMs: null,
      featuresSource: "heuristic",
    });
    expect(afterHeuristicFeatureUpsert.audioFeatures).toEqual(afterHeuristicAnalysis.audioFeatures);

    // Run batch heuristic estimation across missing tracks
    const firstEstimate = db.eq.estimateMissingAudioFeatures();
    expect(firstEstimate).toEqual({
      estimatedCount: 2,
      skippedPythonDspCount: 1,
      skippedExistingHeuristicCount: 0,
      status: {
        totalTracks: 3,
        pythonDspCount: 1,
        heuristicCount: 2,
        unanalyzedCount: 0,
      },
    });

    // analyzedTrack kept its real loudness/Auto-EQ values and gained heuristic features
    const ambientRow = db.eq.getTrackAudioAnalysis(analyzedTrack.id);
    expect(ambientRow?.integratedLufs).toBe(-21.5);
    expect(ambientRow?.audioFeatures?.featuresSource).toBe("heuristic");
    expect(ambientRow?.audioFeatures?.energy ?? 1).toBeLessThan(0.3);

    // unanalyzedTrack received heuristic features immediately
    const punkRow = db.eq.getTrackAudioAnalysis(unanalyzedTrack.id);
    expect(punkRow?.audioFeatures?.featuresSource).toBe("heuristic");
    expect(punkRow?.audioFeatures?.bpm ?? 0).toBeGreaterThan(140);

    // Re-running without reestimateHeuristic is a no-op and never touches python_dsp
    const secondEstimate = db.eq.estimateMissingAudioFeatures();
    expect(secondEstimate.estimatedCount).toBe(0);
    expect(secondEstimate.skippedPythonDspCount).toBe(1);
    expect(secondEstimate.skippedExistingHeuristicCount).toBe(2);

    // Re-running with reestimateHeuristic recomputes only heuristic rows, preserving python_dsp
    const reestimate = db.eq.estimateMissingAudioFeatures({ reestimateHeuristic: true });
    expect(reestimate.estimatedCount).toBe(2);
    expect(reestimate.skippedPythonDspCount).toBe(1);
    expect(db.eq.getTrackAudioAnalysis(dspTrack.id)?.audioFeatures).toEqual({
      bpm: 128,
      musicalKey: "8A",
      energy: 0.91,
      valence: 0.72,
      introSilenceMs: 180,
      outroSilenceMs: 950,
      featuresSource: "python_dsp",
    });

    // Feature-only rows (heuristic or python_dsp) MUST remain eligible for FFmpeg loudness analysis
    // until upsertTrackAudioAnalysis runs real loudness/Auto-EQ measurements.
    expect(punkRow?.loudnessAnalyzed).toBe(false);
    expect(ambientRow?.loudnessAnalyzed).toBe(true);
    expect(db.eq.getAudioAnalysisCounts()).toEqual({
      totalTracks: 3,
      analyzedTracks: 2,
      unanalyzedTracks: 1,
    });
    expect(db.eq.listUnanalyzedTrackIds()).toEqual([unanalyzedTrack.id]);

    // Upgrading unanalyzedTrack with python_dsp features still keeps loudnessAnalyzed = false
    const dspOnly = db.eq.upsertTrackAudioFeatures(unanalyzedTrack.id, {
      bpm: 162,
      musicalKey: "10B",
      energy: 0.88,
      valence: 0.74,
      introSilenceMs: 120,
      outroSilenceMs: 400,
      featuresSource: "python_dsp",
    });
    expect(dspOnly.loudnessAnalyzed).toBe(false);
    expect(db.eq.listUnanalyzedTrackIds()).toEqual([unanalyzedTrack.id]);

    // Running real FFmpeg loudness/Auto-EQ flips loudnessAnalyzed -> true while keeping python_dsp features
    const loudnessDone = db.eq.upsertTrackAudioAnalysis(unanalyzedTrack.id, {
      integratedLufs: -9.8,
      recommendedPreampDb: -1.2,
      autoEqBands: { hz60: -0.5, hz230: 0, hz910: 0.2, hz3600: -0.4, hz14000: -0.3 },
    });
    expect(loudnessDone.loudnessAnalyzed).toBe(true);
    expect(loudnessDone.audioFeatures?.featuresSource).toBe("python_dsp");
    expect(loudnessDone.audioFeatures?.bpm).toBe(162);
    expect(db.eq.listUnanalyzedTrackIds()).toEqual([]);
  });

  it("maps profile-namespaced built-in ListeningProfile IDs to their canonical built-in seeds", () => {
    const db = createTestDb();
    const brother = db.profiles.create({ name: "Brother", avatarColor: "emerald" });
    const brotherProfiles = db.eq.listProfiles(brother.id);
    const brotherCar = brotherProfiles.find((p) => p.name === "Car");
    expect(brotherCar?.id).toBe(`${brother.id}:builtin-car`);
    expect(canonicalBuiltInListeningProfileId(brotherCar?.id ?? "")).toBe("builtin-car");
    expect(getBuiltInListeningProfileSeed(brotherCar?.id ?? "")?.bands.hz60).toBe(3.5);
  });

  it("isolates migration 0024 personal ListeningProfiles strictly to Gavin's configured default Profile", () => {
    // Generic fresh DB has only built-in profiles and newly registered member accounts never get Gavin's personal curves.
    const db = createTestDb();
    expect(db.eq.listProfiles().every((profile) => profile.isBuiltIn)).toBe(true);

    const member = db.accounts.createAccountProfile({
      username: "sam",
      name: "Sam",
      passwordHash: "scrypt$member$hash",
      avatarColor: "teal",
      role: "member",
    });
    expect(db.eq.listProfiles(member.id).map((p) => p.name)).toEqual(
      BUILT_IN_LISTENING_PROFILES.map((seed) => seed.name),
    );
    expect(db.eq.listProfiles(member.id).some((p) => p.id.startsWith("personal-"))).toBe(false);
  });
});
