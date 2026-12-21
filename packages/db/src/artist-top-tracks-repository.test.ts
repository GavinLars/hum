import { afterEach, describe, expect, it } from "vitest";
import { type HumDatabase, openHumDatabase } from "./index.js";

const openDatabases: HumDatabase[] = [];

function createTestDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDatabases.push(db);
  return db;
}

afterEach(() => {
  while (openDatabases.length > 0) {
    openDatabases.pop()?.close();
  }
});

describe("@hum/db ArtistTopTracksRepository & Artist appearances", () => {
  it("stores, reads, replaces, negative-caches, and clears artist_top_tracks entries", () => {
    const db = createTestDb();

    expect(db.artistTopTracks.getByArtistKey("Taylor Swift")).toBeNull();

    const saved = db.artistTopTracks.replaceForArtist({
      kind: "found",
      artistKey: "Taylor Swift",
      source: "deezer",
      fetchedAt: "2026-12-21T08:00:00.000Z",
      entries: [
        { rank: 1, rawTitle: "Cruel Summer" },
        { rank: 2, rawTitle: "Blank Space (Taylor's Version)" },
      ],
    });

    expect(saved.kind).toBe("found");
    if (saved.kind === "found") {
      expect(saved.source).toBe("deezer");
      expect(saved.entries.map((e) => [e.rank, e.trackTitleNormalized, e.rawTitle])).toEqual([
        [1, "cruel summer", "Cruel Summer"],
        [2, "blank space", "Blank Space (Taylor's Version)"],
      ]);
    }

    const reloaded = db.artistTopTracks.getByArtistKey("taylor swift");
    expect(reloaded).toEqual(saved);

    // Replace with ListenBrainz source
    const replaced = db.artistTopTracks.replaceForArtist({
      kind: "found",
      artistKey: "Taylor Swift",
      source: "listenbrainz",
      fetchedAt: "2026-12-21T09:00:00.000Z",
      entries: [{ rank: 1, rawTitle: "Anti-Hero" }],
    });
    expect(replaced.kind).toBe("found");
    if (replaced.kind === "found") {
      expect(replaced.source).toBe("listenbrainz");
      expect(replaced.entries).toHaveLength(1);
      expect(replaced.entries[0]?.trackTitleNormalized).toBe("anti hero");
    }

    // Negative cache
    const notFound = db.artistTopTracks.replaceForArtist({
      kind: "not_found",
      artistKey: "Obscure Garage Band",
      fetchedAt: "2026-12-21T09:30:00.000Z",
    });
    expect(notFound).toEqual({
      kind: "not_found",
      artistKey: "obscure garage band",
      fetchedAt: "2026-12-21T09:30:00.000Z",
    });
    expect(db.artistTopTracks.getByArtistKey("Obscure Garage Band")).toEqual(notFound);

    // Delete single artist & clearAll
    db.artistTopTracks.deleteForArtist("Taylor Swift");
    expect(db.artistTopTracks.getByArtistKey("Taylor Swift")).toBeNull();
    expect(db.artistTopTracks.clearAll()).toBe(1);
    expect(db.artistTopTracks.getByArtistKey("Obscure Garage Band")).toBeNull();
  });

  it("aggregates PlayEvent stats per artist and finds Appears On albums without false substring hits", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    const t1 = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "post/circles.opus",
      contentHash: "hash-1",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 215,
      sizeBytes: 2_000_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Circles",
        artist: "Post Malone",
        album: "Hollywood's Bleeding",
        albumArtist: "Post Malone",
        discNumber: 1,
        trackNumber: 6,
        year: 2019,
        genres: ["Pop"],
      },
    });

    // Featured appearance on Taylor Swift's album
    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "ts/fortnight.opus",
      contentHash: "hash-2",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 228,
      sizeBytes: 2_100_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Fortnight",
        artist: "Taylor Swift feat. Post Malone",
        album: "The Tortured Poets Department",
        albumArtist: "Taylor Swift",
        discNumber: 1,
        trackNumber: 1,
        year: 2024,
        genres: ["Pop"],
      },
    });

    // Unrelated artist whose name contains "Post" as a substring
    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "other/postmodern.opus",
      contentHash: "hash-3",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 190,
      sizeBytes: 1_800_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Vintage Jazz",
        artist: "Postmodern Jukebox",
        album: "Throwback",
        albumArtist: "Postmodern Jukebox",
        discNumber: 1,
        trackNumber: 1,
        year: 2020,
        genres: ["Jazz"],
      },
    });

    db.stats.recordPlayEvent(t1.id, {
      listenedSeconds: 200,
      completed: true,
      playedAt: "2026-12-20T12:00:00.000Z",
    });

    const stats = db.artistTopTracks.listArtistPlayStats("Post Malone");
    expect(stats.get(t1.id)).toEqual({ playEventsCount: 1, listenedSeconds: 200 });

    const appearances = db.browse.listArtistAppearances({ artist: "Post Malone" });
    expect(appearances.map((a) => a.album)).toEqual(["The Tortured Poets Department"]);

    // Short substring should NOT match "Postmodern Jukebox"
    const shortAppearances = db.browse.listArtistAppearances({ artist: "Post" });
    expect(shortAppearances).toEqual([]);
  });
});
