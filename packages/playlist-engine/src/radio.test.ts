import { type HumDatabase, openHumDatabase } from "@hum/db";
import { extractPrimaryArtist } from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { PlaylistEngineError, createPlaylistEngine } from "./index.js";

const openDatabases: HumDatabase[] = [];

function createMemoryDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDatabases.push(db);
  return db;
}

afterEach(() => {
  while (openDatabases.length > 0) {
    openDatabases.pop()?.close();
  }
});

interface SeedFixtureTrack {
  readonly id: string;
  readonly title: string;
  readonly artist: string;
  readonly album: string;
  readonly year: number;
  readonly genres: readonly string[];
  readonly tags?: readonly string[];
  readonly preference?: "liked" | "neutral" | "disliked";
  readonly playCount?: number;
  readonly lufs?: number;
  readonly bands?: readonly [number, number, number, number, number];
}

function populateLibrary(db: HumDatabase, fixtures: readonly SeedFixtureTrack[]): void {
  const root = db.libraryRoots.create({
    id: "root-radio-test",
    name: "Music",
    path: "/music",
    kind: "watched",
  });

  db.tracks.insertTracksBatch(
    fixtures.map((item, idx) => ({
      id: item.id,
      libraryRootId: root.id,
      relativePath: `${item.id}.opus`,
      contentHash: `hash-${item.id}`,
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 210 + idx,
      sizeBytes: 4_000_000,
      mtimeMs: 1_700_000_000_000 + idx,
      metadata: {
        title: item.title,
        artist: item.artist,
        album: item.album,
        albumArtist: item.artist,
        trackNumber: idx + 1,
        year: item.year,
        genres: [...item.genres],
      },
      tags: item.tags ? [...item.tags] : [],
      preference: item.preference ?? "neutral",
      playCount: item.playCount ?? 0,
    })),
  );

  for (const item of fixtures) {
    if (item.lufs !== undefined && item.bands !== undefined) {
      db.eq.upsertTrackAudioAnalysis(item.id, {
        integratedLufs: item.lufs,
        recommendedPreampDb: 0,
        autoEqBands: {
          hz60: item.bands[0],
          hz230: item.bands[1],
          hz910: item.bands[2],
          hz3600: item.bands[3],
          hz14000: item.bands[4],
        },
      });
    }
  }
}

describe("PlaylistEngine generateRadio (owned-library RadioSeed)", () => {
  it("ranks cohesive tracks by genre, vibe, acoustic profile, and era while excluding disliked, seasonal, and excluded IDs", () => {
    const db = createMemoryDb();
    populateLibrary(db, [
      {
        id: "seed-tame",
        title: "Let It Happen",
        artist: "Tame Impala",
        album: "Currents",
        year: 2015,
        genres: ["Psychedelic Pop", "Synth-Pop"],
        tags: ["late-night"],
        preference: "liked",
        playCount: 15,
        lufs: -9.5,
        bands: [1.2, 0.2, -0.3, 0.8, 1.0],
      },
      {
        id: "match-mgmt",
        title: "Little Dark Age",
        artist: "MGMT",
        album: "Little Dark Age",
        year: 2018,
        genres: ["Psychedelic Pop", "Synth-Pop"],
        tags: ["late-night"],
        preference: "liked",
        playCount: 4,
        lufs: -9.8,
        bands: [1.1, 0.1, -0.2, 0.7, 0.9],
      },
      {
        id: "match-pond",
        title: "Paint Me Silver",
        artist: "Pond",
        album: "The Weather",
        year: 2017,
        genres: ["Psychedelic Pop"],
        tags: ["late-night"],
        preference: "neutral",
        playCount: 1,
        lufs: -10.0,
        bands: [1.0, 0.3, -0.1, 0.5, 0.8],
      },
      {
        id: "disliked-match",
        title: "Disliked Synth Track",
        artist: "Unknown Synth",
        album: "Bad Album",
        year: 2015,
        genres: ["Psychedelic Pop", "Synth-Pop"],
        tags: ["late-night"],
        preference: "disliked",
        lufs: -9.5,
        bands: [1.2, 0.2, -0.3, 0.8, 1.0],
      },
      {
        id: "holiday-track",
        title: "Synth Christmas Bells",
        artist: "Holiday Band",
        album: "Winter Hits",
        year: 2016,
        genres: ["Christmas", "Synth-Pop"],
        tags: ["late-night"],
        preference: "liked",
        lufs: -9.5,
        bands: [1.2, 0.2, -0.3, 0.8, 1.0],
      },
      {
        id: "distant-metal",
        title: "Iron Fury",
        artist: "Steel Wolves",
        album: "Heavy 1984",
        year: 1984,
        genres: ["Thrash Metal"],
        tags: ["gym"],
        preference: "neutral",
        lufs: -17.5,
        bands: [-2.0, -1.0, 2.0, -1.5, -2.0],
      },
      {
        id: "already-played",
        title: "Borderline",
        artist: "Tame Impala",
        album: "The Slow Rush",
        year: 2020,
        genres: ["Psychedelic Pop"],
        tags: ["late-night"],
        preference: "liked",
      },
    ]);

    const engine = createPlaylistEngine({ sqlite: db.queryClient });
    const result = engine.generateRadio({
      seed: { kind: "track", trackId: "seed-tame" },
      excludeTrackIds: ["already-played"],
      limit: 10,
      mode: "balanced",
    });

    const ids = result.tracks.map((t) => t.id);
    expect(ids).not.toContain("seed-tame");
    expect(ids).not.toContain("disliked-match");
    expect(ids).not.toContain("holiday-track");
    expect(ids).not.toContain("already-played");
    expect(ids[0]).toBe("match-mgmt");
    expect(ids[1]).toBe("match-pond");
    expect(ids[ids.length - 1]).toBe("distant-metal");
    expect(result.reason).toContain("Let It Happen");

    // Deterministic repeatability
    const secondRun = engine.generateRadio({
      seed: { kind: "track", trackId: "seed-tame" },
      excludeTrackIds: ["already-played"],
      limit: 10,
      mode: "balanced",
    });
    expect(secondRun.tracks.map((t) => t.id)).toEqual(ids);
    expect(secondRun.reason).toBe(result.reason);
  });

  it("allows holiday tracks when explicitly seeded from a holiday track", () => {
    const db = createMemoryDb();
    populateLibrary(db, [
      {
        id: "xmas-seed",
        title: "Silent Night",
        artist: "Winter Choir",
        album: "Christmas Classics",
        year: 1995,
        genres: ["Christmas"],
      },
      {
        id: "xmas-match",
        title: "Jingle Bell Rock",
        artist: "Festive Trio",
        album: "Holiday Favorites",
        year: 1996,
        genres: ["Holiday", "Christmas"],
      },
    ]);

    const engine = createPlaylistEngine({ sqlite: db.queryClient });
    const result = engine.generateRadio({
      seed: { kind: "track", trackId: "xmas-seed" },
      limit: 10,
    });
    expect(result.tracks.map((t) => t.id)).toEqual(["xmas-match"]);
  });

  it("avoids duplicate tracks and back-to-back artists when alternatives exist", () => {
    const db = createMemoryDb();
    populateLibrary(db, [
      {
        id: "a1",
        title: "Alpha One",
        artist: "Artist A",
        album: "Album A",
        year: 2020,
        genres: ["Indie Rock"],
        preference: "liked",
      },
      {
        id: "a2",
        title: "Alpha Two",
        artist: "Artist A",
        album: "Album A",
        year: 2020,
        genres: ["Indie Rock"],
        preference: "liked",
      },
      {
        id: "a3",
        title: "Alpha Three",
        artist: "Artist A",
        album: "Album A",
        year: 2020,
        genres: ["Indie Rock"],
        preference: "liked",
      },
      {
        id: "b1",
        title: "Beta One",
        artist: "Artist B",
        album: "Album B",
        year: 2020,
        genres: ["Indie Rock"],
        preference: "neutral",
      },
      {
        id: "c1",
        title: "Gamma One",
        artist: "Artist C",
        album: "Album C",
        year: 2020,
        genres: ["Indie Rock"],
        preference: "neutral",
      },
      {
        id: "d1",
        title: "Delta One",
        artist: "Artist D",
        album: "Album D",
        year: 2020,
        genres: ["Indie Rock"],
        preference: "neutral",
      },
    ]);

    const engine = createPlaylistEngine({ sqlite: db.queryClient });
    const result = engine.generateRadio({
      seed: { kind: "artist", artist: "Artist A" },
      limit: 6,
    });

    const ids = result.tracks.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (let i = 1; i < result.tracks.length; i += 1) {
      const prev = result.tracks[i - 1];
      const curr = result.tracks[i];
      if (prev && curr) {
        expect(
          extractPrimaryArtist(curr.metadata.artist, curr.metadata.albumArtist).toLowerCase(),
        ).not.toBe(
          extractPrimaryArtist(prev.metadata.artist, prev.metadata.albumArtist).toLowerCase(),
        );
      }
    }
  });

  it("respects Hide Live Recordings while preserving liked live recordings", () => {
    const db = createMemoryDb();
    populateLibrary(db, [
      {
        id: "seed-album-1",
        title: "Come Together",
        artist: "The Beatles",
        album: "Abbey Road",
        year: 1969,
        genres: ["Classic Rock"],
      },
      {
        id: "live-neutral",
        title: "Hey Jude (Live at Wembley)",
        artist: "Paul McCartney",
        album: "Live Tour",
        year: 1970,
        genres: ["Classic Rock"],
        preference: "neutral",
      },
      {
        id: "live-liked",
        title: "Blackbird (Live at Red Rocks)",
        artist: "Acoustic Trio",
        album: "Live Sessions",
        year: 1971,
        genres: ["Classic Rock"],
        preference: "liked",
      },
    ]);

    const engine = createPlaylistEngine({ sqlite: db.queryClient });
    const withHidden = engine.generateRadio(
      {
        seed: { kind: "album", album: "Abbey Road", albumArtist: "The Beatles" },
        limit: 10,
      },
      { hideLiveRecordings: true },
    );

    const hiddenIds = withHidden.tracks.map((t) => t.id);
    expect(hiddenIds).not.toContain("live-neutral");
    expect(hiddenIds).toContain("live-liked");

    const withAll = engine.generateRadio(
      {
        seed: { kind: "album", album: "Abbey Road", albumArtist: "The Beatles" },
        limit: 10,
      },
      { hideLiveRecordings: false },
    );
    expect(withAll.tracks.map((t) => t.id)).toContain("live-neutral");
  });

  it("differentiates familiar vs adventurous mode weighting", () => {
    const db = createMemoryDb();
    populateLibrary(db, [
      {
        id: "seed-1",
        title: "Seed Track",
        artist: "Seed Band",
        album: "Seed Album",
        year: 2021,
        genres: ["Indie Pop"],
      },
      {
        id: "heavy-fav",
        title: "Heavy Favorite",
        artist: "Fav Band",
        album: "Fav Album",
        year: 2021,
        genres: ["Indie Pop"],
        preference: "liked",
        playCount: 40,
      },
      {
        id: "unheard-gem",
        title: "Unheard Gem",
        artist: "New Band",
        album: "New Album",
        year: 2021,
        genres: ["Indie Pop"],
        preference: "neutral",
        playCount: 0,
      },
    ]);

    const engine = createPlaylistEngine({ sqlite: db.queryClient });
    const familiar = engine.generateRadio({
      seed: { kind: "track", trackId: "seed-1" },
      mode: "familiar",
      limit: 5,
    });
    const adventurous = engine.generateRadio({
      seed: { kind: "track", trackId: "seed-1" },
      mode: "adventurous",
      limit: 5,
    });

    expect(familiar.tracks[0]?.id).toBe("heavy-fav");
    expect(adventurous.tracks[0]?.id).toBe("unheard-gem");
  });

  it("throws NOT_FOUND when seed does not exist", () => {
    const db = createMemoryDb();
    const engine = createPlaylistEngine({ sqlite: db.queryClient });
    expect(() => engine.generateRadio({ seed: { kind: "track", trackId: "missing-id" } })).toThrow(
      PlaylistEngineError,
    );
  });

  it("scans past the 250-item fast window to avoid back-to-back artists when one artist dominates top candidates", () => {
    const db = createMemoryDb();
    const fixtures: SeedFixtureTrack[] = [
      {
        id: "seed-dominant",
        title: "Dominant Seed",
        artist: "Mega Artist",
        album: "Mega Album",
        year: 2022,
        genres: ["Synth-Pop"],
        tags: ["late-night", "analog-synth"],
        preference: "liked",
      },
    ];
    for (let i = 0; i < 260; i += 1) {
      fixtures.push({
        id: `mega-${String(i).padStart(3, "0")}`,
        title: `Mega Track ${i}`,
        artist: "Mega Artist",
        album: "Mega Anthology",
        year: 2022,
        genres: ["Synth-Pop"],
        tags: ["late-night", "analog-synth"],
        preference: "liked",
      });
    }
    fixtures.push({
      id: "alt-artist-1",
      title: "Other Artist Track",
      artist: "Different Artist",
      album: "Other Album",
      year: 1970,
      genres: ["Folk"],
      preference: "neutral",
    });

    populateLibrary(db, fixtures);
    const engine = createPlaylistEngine({ sqlite: db.queryClient });
    const result = engine.generateRadio({
      seed: { kind: "track", trackId: "seed-dominant" },
      limit: 3,
      mode: "balanced",
    });

    expect(result.tracks).toHaveLength(3);
    // Track 0 is Mega Artist; Track 1 must pull Different Artist from past index 250 rather than repeating Mega Artist back-to-back.
    expect(result.tracks[0]?.metadata.artist).toBe("Mega Artist");
    expect(result.tracks[1]?.metadata.artist).toBe("Different Artist");
  });
});
