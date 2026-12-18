import { BUILT_IN_LISTENING_PROFILES } from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { type HumDatabase, HumDatabaseError, openHumDatabase } from "./index.js";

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
  it("seeds the five built-in ListeningProfiles in canonical order", () => {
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
});
