import { LyricsSchema } from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { type HumDatabase, HumDatabaseError, openHumDatabase } from "./index.js";
import { HUM_MIGRATIONS } from "./migrations.js";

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

describe("@hum/db LyricsRepository & track_lyrics migration", () => {
  it("runs 0003_track_lyrics idempotently and round-trips synced, enhanced, plain, and not_found Lyrics", () => {
    const db = createTestDb();
    const rerun = db.migrate();
    expect(rerun.appliedIds).toEqual([]);
    expect(rerun.totalApplied).toBe(HUM_MIGRATIONS.length);

    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });
    const track = db.tracks.upsertTrack({
      id: "trk-lyrics-1",
      libraryRootId: root.id,
      relativePath: "album/track.opus",
      contentHash: "hash-lyrics-1",
      codec: "opus",
      bitrateKbps: 130,
      durationSeconds: 210,
      sizeBytes: 3_400_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Nightfall",
        artist: "Ambient Artist",
        album: "Nocturne",
        albumArtist: "Ambient Artist",
        trackNumber: 1,
        year: 2026,
        genres: ["ambient"],
      },
    });

    expect(db.lyrics.getByTrackId(track.id)).toBeNull();

    // Negative cache entry
    const negative = db.lyrics.upsert({
      trackId: track.id,
      status: "not_found",
      fetchedAt: "2026-12-18T00:00:00.000Z",
    });
    expect(LyricsSchema.parse(negative)).toEqual({
      trackId: track.id,
      status: "not_found",
      source: null,
      plainLyrics: null,
      syncedLrc: null,
      syncedLines: [],
      hasWordTimings: false,
      fetchedAt: "2026-12-18T00:00:00.000Z",
    });

    // Upsert replaces negative cache with enhanced synced LRC
    const enhancedLrc =
      "[00:05.00] <00:05.00>Soft <00:05.50>lights <00:06.10>\n[00:10.00]Drifting away";
    const found = db.lyrics.upsert({
      trackId: track.id,
      status: "found",
      source: "sidecar",
      plainLyrics: null,
      syncedLrc: enhancedLrc,
      fetchedAt: "2026-12-18T00:05:00.000Z",
    });

    expect(found.status).toBe("found");
    expect(found.source).toBe("sidecar");
    expect(found.hasWordTimings).toBe(true);
    expect(found.syncedLines).toHaveLength(2);
    expect(found.syncedLines[0]?.words).toEqual([
      { startTimeMs: 5000, endTimeMs: 5500, text: "Soft " },
      { startTimeMs: 5500, endTimeMs: 6100, text: "lights" },
    ]);
    expect(found.plainLyrics).toBe("Soft lights\nDrifting away");

    const fetched = db.lyrics.getByTrackId(track.id);
    expect(fetched).toEqual(found);

    // Upsert manual custom lyrics (source: "manual")
    const manual = db.lyrics.upsert({
      trackId: track.id,
      status: "found",
      source: "manual",
      plainLyrics: null,
      syncedLrc: "[00:02.00]User corrected line",
      fetchedAt: "2026-12-20T00:10:00.000Z",
    });
    expect(manual.status).toBe("found");
    if (manual.status !== "found") {
      throw new Error("Expected manual lyrics to be found");
    }
    expect(manual.source).toBe("manual");
    expect(manual.plainLyrics).toBe("User corrected line");
    expect(db.lyrics.getByTrackId(track.id)).toEqual(manual);

    // Delete explicitly
    expect(db.lyrics.deleteByTrackId(track.id)).toBe(true);
    expect(db.lyrics.deleteByTrackId(track.id)).toBe(false);
    expect(db.lyrics.getByTrackId(track.id)).toBeNull();
  });

  it("cascades delete when parent Track or LibraryRoot is removed and rejects invalid records", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music-cascade",
      kind: "watched",
    });
    const track = db.tracks.upsertTrack({
      id: "trk-cascade-1",
      libraryRootId: root.id,
      relativePath: "track.mp3",
      contentHash: "hash-cascade-1",
      codec: "mp3",
      bitrateKbps: 192,
      durationSeconds: 180,
      sizeBytes: 2_000_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Cascade",
        artist: "Tester",
        album: null,
        albumArtist: null,
        trackNumber: null,
        year: null,
        genres: [],
      },
    });

    // Reject found lyrics with empty text
    expect(() =>
      db.lyrics.upsert({
        trackId: track.id,
        status: "found",
        source: "lrclib",
        plainLyrics: "   ",
        syncedLrc: null,
      }),
    ).toThrow(HumDatabaseError);

    // Reject missing FK Track
    expect(() =>
      db.lyrics.upsert({
        trackId: "does-not-exist",
        status: "not_found",
      }),
    ).toThrow(HumDatabaseError);

    db.lyrics.upsert({
      trackId: track.id,
      status: "found",
      source: "lrclib",
      plainLyrics: "Plain lyrics text",
      syncedLrc: null,
    });
    expect(db.lyrics.getByTrackId(track.id)?.status).toBe("found");

    // Deleting the parent LibraryRoot cascades to tracks and track_lyrics
    db.libraryRoots.delete(root.id);
    expect(db.lyrics.getByTrackId(track.id)).toBeNull();
  });

  it("persists bounded syncOffsetMs via setSyncOffsetMs and rejects out-of-range offsets", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });
    const track = db.tracks.upsertTrack({
      id: "trk-offset-1",
      libraryRootId: root.id,
      relativePath: "album/offset.opus",
      contentHash: "hash-offset-1",
      codec: "opus",
      bitrateKbps: 128,
      durationSeconds: 180,
      sizeBytes: 1_500_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Timing Test",
        artist: "Offset Artist",
        album: null,
        albumArtist: null,
        trackNumber: null,
        year: null,
        genres: [],
      },
    });

    // Missing or not_found lyrics return null
    expect(db.lyrics.setSyncOffsetMs(track.id, 250)).toBeNull();
    db.lyrics.upsert({ trackId: track.id, status: "not_found" });
    expect(db.lyrics.setSyncOffsetMs(track.id, 250)).toBeNull();

    // Found lyrics default to syncOffsetMs = 0 and update cleanly
    const initial = db.lyrics.upsert({
      trackId: track.id,
      status: "found",
      source: "lrclib",
      plainLyrics: "Line one",
      syncedLrc: "[00:05.00]Line one",
    });
    expect(initial.status === "found" ? initial.syncOffsetMs : undefined).toBe(0);

    const nudged = db.lyrics.setSyncOffsetMs(track.id, -750);
    expect(nudged?.status).toBe("found");
    if (nudged?.status === "found") {
      expect(nudged.syncOffsetMs).toBe(-750);
    }
    const reread = db.lyrics.getByTrackId(track.id);
    expect(reread?.status === "found" ? reread.syncOffsetMs : undefined).toBe(-750);

    // Out-of-bounds or non-integer offsets are rejected
    expect(() => db.lyrics.setSyncOffsetMs(track.id, 5001)).toThrow(HumDatabaseError);
    expect(() => db.lyrics.setSyncOffsetMs(track.id, -5001)).toThrow(HumDatabaseError);
    expect(() => db.lyrics.setSyncOffsetMs(track.id, 125.5)).toThrow(HumDatabaseError);
  });
});
