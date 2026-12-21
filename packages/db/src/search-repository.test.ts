import { afterEach, describe, expect, it } from "vitest";
import { type HumDatabase, openHumDatabase } from "./index.js";

const openDbs: HumDatabase[] = [];

function createTestDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDbs.push(db);
  return db;
}

function seedFixtureLibrary(db: HumDatabase): {
  readonly rootId: string;
  readonly redboneTrackId: string;
  readonly dropDeadTrackId: string;
  readonly liveTrackId: string;
} {
  const root = db.libraryRoots.create({
    name: "Music",
    path: "/music",
    kind: "watched",
  });

  const redboneTrack = db.tracks.upsertTrack({
    libraryRootId: root.id,
    relativePath: "childish-gambino/awaken/redbone.opus",
    contentHash: "hash-redbone-1",
    codec: "opus",
    bitrateKbps: 160,
    durationSeconds: 326,
    sizeBytes: 6_500_000,
    mtimeMs: 1_700_000_001,
    metadata: {
      title: "Redbone",
      artist: "Childish Gambino",
      album: '"Awaken, My Love!"',
      albumArtist: "Childish Gambino",
      trackNumber: 6,
      year: 2016,
      genres: ["Funk", "Soul"],
    },
  });

  db.tracks.upsertTrack({
    libraryRootId: root.id,
    relativePath: "redbone/wovoka/come-and-get-your-love.opus",
    contentHash: "hash-redbone-artist-1",
    codec: "opus",
    bitrateKbps: 160,
    durationSeconds: 205,
    sizeBytes: 4_100_000,
    mtimeMs: 1_700_000_002,
    metadata: {
      title: "Come and Get Your Love",
      artist: "Redbone",
      album: "Wovoka",
      albumArtist: "Redbone",
      trackNumber: 1,
      year: 1973,
      genres: ["Rock", "Funk"],
    },
  });

  const dropDeadTrack = db.tracks.upsertTrack({
    libraryRootId: root.id,
    relativePath: "van-halen/1984/drop-dead-legs.opus",
    contentHash: "hash-drop-dead-1",
    codec: "opus",
    bitrateKbps: 160,
    durationSeconds: 254,
    sizeBytes: 5_000_000,
    mtimeMs: 1_700_000_003,
    metadata: {
      title: "Drop Dead Legs",
      artist: "Van Halen",
      album: "1984",
      albumArtist: "Van Halen",
      trackNumber: 5,
      year: 1984,
      genres: ["Rock"],
    },
  });

  db.tracks.upsertTrack({
    libraryRootId: root.id,
    relativePath: "the-beatles/abbey-road/here-comes-the-sun.opus",
    contentHash: "hash-beatles-1",
    codec: "opus",
    bitrateKbps: 160,
    durationSeconds: 185,
    sizeBytes: 3_700_000,
    mtimeMs: 1_700_000_004,
    metadata: {
      title: "Here Comes the Sun",
      artist: "The Beatles",
      album: "Abbey Road",
      albumArtist: "The Beatles",
      trackNumber: 7,
      year: 1969,
      genres: ["Rock"],
    },
  });

  db.tracks.upsertTrack({
    libraryRootId: root.id,
    relativePath: "beyonce/bday/deja-vu.opus",
    contentHash: "hash-beyonce-1",
    codec: "opus",
    bitrateKbps: 160,
    durationSeconds: 240,
    sizeBytes: 4_800_000,
    mtimeMs: 1_700_000_005,
    metadata: {
      title: "Déjà Vu",
      artist: "Beyoncé",
      album: "B'Day",
      albumArtist: "Beyoncé",
      trackNumber: 1,
      year: 2006,
      genres: ["R&B"],
    },
  });

  const liveTrack = db.tracks.upsertTrack({
    libraryRootId: root.id,
    relativePath: "van-halen/live/drop-dead-legs-live.opus",
    contentHash: "hash-drop-dead-live",
    codec: "opus",
    bitrateKbps: 160,
    durationSeconds: 310,
    sizeBytes: 6_100_000,
    mtimeMs: 1_700_000_006,
    metadata: {
      title: "Drop Dead Legs (Live at Tokyo Dome)",
      artist: "Van Halen",
      album: "Live at Tokyo Dome",
      albumArtist: "Van Halen",
      trackNumber: 3,
      year: 2015,
      genres: ["Rock"],
    },
  });

  db.playlists.create({
    name: "Redbone Late Night Groove",
    description: "Funky midnight essentials",
    trackIds: [redboneTrack.id],
  });

  db.smartPlaylists.create({
    name: "Redbone & Funk Picks",
    ruleGroup: {
      combinator: "and",
      conditions: [{ field: "genre", operator: "contains", value: "funk" }],
      groups: [],
    },
    sortOrder: { field: "addedAt", direction: "desc" },
    limit: 50,
  });

  return {
    rootId: root.id,
    redboneTrackId: redboneTrack.id,
    dropDeadTrackId: dropDeadTrack.id,
    liveTrackId: liveTrack.id,
  };
}

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
});

describe("SearchRepository universal search", () => {
  it("returns grouped matches for 'redbone' across Tracks, Albums, Artists, Playlists, SmartPlaylists, and Top Result", () => {
    const db = createTestDb();
    seedFixtureLibrary(db);

    const result = db.search.search({ query: "redbone" });

    expect(result.query).toBe("redbone");
    expect(result.topResult).not.toBeNull();
    expect(result.artists.map((a) => a.artist)).toContain("Redbone");
    expect(result.tracks.map((t) => t.metadata.title)).toContain("Redbone");
    expect(result.tracks.map((t) => t.metadata.title)).toContain("Come and Get Your Love");
    expect(result.albums.map((a) => a.album)).toContain("Wovoka");
    expect(result.playlists.map((p) => p.name)).toContain("Redbone Late Night Groove");
    expect(result.smartPlaylists.map((sp) => sp.name)).toContain("Redbone & Funk Picks");
  });

  it("matches 'drop dead legs' with punctuation, case, diacritics, and leading 'The ' tolerance", () => {
    const db = createTestDb();
    seedFixtureLibrary(db);

    const dropDead = db.search.search({ query: "drop-dead legs" });
    expect(dropDead.topResult?.kind).toBe("track");
    expect(dropDead.tracks[0]?.metadata.title).toBe("Drop Dead Legs");

    const diacritic = db.search.search({ query: "beyonce deja vu" });
    expect(diacritic.tracks.map((t) => t.metadata.title)).toContain("Déjà Vu");

    const artistWithoutThe = db.search.search({ query: "beatles" });
    expect(artistWithoutThe.artists.map((a) => a.artist)).toContain("The Beatles");

    const artistWithThe = db.search.search({ query: "the beatles" });
    expect(artistWithThe.artists.map((a) => a.artist)).toContain("The Beatles");

    const vibeMatch = db.search.search({ query: "late night" });
    expect(vibeMatch.vibes.map((v) => v.id)).toContain("late-night");
  });

  it("respects hideLiveRecordings and honors liked live tracks", () => {
    const db = createTestDb();
    const { liveTrackId } = seedFixtureLibrary(db);

    const withLive = db.search.search({ query: "drop dead legs", hideLiveRecordings: false });
    expect(withLive.tracks.some((t) => t.id === liveTrackId)).toBe(true);

    const hiddenLive = db.search.search({ query: "drop dead legs", hideLiveRecordings: true });
    expect(hiddenLive.tracks.some((t) => t.id === liveTrackId)).toBe(false);
    expect(hiddenLive.albums.some((a) => a.album === "Live at Tokyo Dome")).toBe(false);

    db.tracks.setPreference(liveTrackId, "liked");
    const likedLive = db.search.search({ query: "drop dead legs", hideLiveRecordings: true });
    expect(likedLive.tracks.some((t) => t.id === liveTrackId)).toBe(true);
  });

  it("safely handles adversarial SQL injection and LIKE/FTS wildcard inputs via parameterized queries", () => {
    const db = createTestDb();
    seedFixtureLibrary(db);

    const adversarialInputs = [
      "",
      "   ",
      "' OR 1=1 --",
      "'; DROP TABLE tracks; --",
      "%_\\[]()",
      "%%% ___",
      '"redbone" OR 1=1',
      "NEAR(redbone, 5) AND NOT *",
      "a'b\"c\\d%e_f",
      "🎵🔥✨",
    ];

    for (const payload of adversarialInputs) {
      const result = db.search.search({ query: payload });
      expect(result.query).toBe(payload.trim());
      expect(Array.isArray(result.tracks)).toBe(true);
      expect(Array.isArray(result.albums)).toBe(true);
      expect(Array.isArray(result.artists)).toBe(true);
      expect(Array.isArray(result.playlists)).toBe(true);
      expect(Array.isArray(result.smartPlaylists)).toBe(true);
      expect(Array.isArray(result.vibes)).toBe(true);
    }

    // Verify table integrity was never compromised.
    const postCheck = db.search.search({ query: "redbone" });
    expect(postCheck.tracks.length).toBeGreaterThanOrEqual(2);
  });
});
