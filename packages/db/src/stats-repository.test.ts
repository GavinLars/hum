import { RecapRangeSchema } from "@hum/domain";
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

const ARTWORK_A = "a".repeat(64);
const ARTWORK_B = "b".repeat(64);

describe("@hum/db StatsRepository", () => {
  it("records PlayEvents and increments tracks.play_count only when threshold is met", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });

    const longTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "long.flac",
      contentHash: "hash-long",
      artworkHash: ARTWORK_A,
      codec: "flac",
      bitrateKbps: 1000,
      durationSeconds: 240,
      sizeBytes: 30_000_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Long Drift",
        artist: "Boards of Canada",
        album: "Geogaddi",
        albumArtist: "Boards of Canada",
        trackNumber: 1,
        year: 2002,
        genres: ["electronic"],
      },
    });

    const shortInterlude = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "short.mp3",
      contentHash: "hash-short",
      artworkHash: ARTWORK_B,
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 20,
      sizeBytes: 800_000,
      mtimeMs: 1_700_000_000_001,
      metadata: {
        title: "Brief Interlude",
        artist: "Four Tet",
        album: "Rounds",
        albumArtist: "Four Tet",
        trackNumber: 2,
        year: 2003,
        genres: ["electronic"],
      },
    });

    // Sub-threshold skip on 240s track (12s < 30s and < 50%) records PlayEvent but does NOT increment play_count.
    const skipped = db.stats.recordPlayEvent(longTrack.id, {
      listenedSeconds: 12,
      completed: false,
      playedAt: "2026-06-15T10:00:00.000Z",
    });
    expect(skipped).not.toBeNull();
    expect(skipped?.countedAsPlay).toBe(false);
    expect(skipped?.track.playCount).toBe(0);

    // Threshold met (>= 30s) increments play_count and sets last_played_at.
    const qualified = db.stats.recordPlayEvent(longTrack.id, {
      listenedSeconds: 45,
      completed: false,
      playedAt: "2026-06-15T11:00:00.000Z",
    });
    expect(qualified?.countedAsPlay).toBe(true);
    expect(qualified?.track.playCount).toBe(1);

    // Out-of-order earlier offline event increments play_count but preserves newer last_played_at.
    const olderBackfill = db.stats.recordPlayEvent(longTrack.id, {
      listenedSeconds: 60,
      completed: true,
      playedAt: "2026-06-14T09:00:00.000Z",
    });
    expect(olderBackfill?.countedAsPlay).toBe(true);
    expect(olderBackfill?.track.playCount).toBe(2);

    const lastPlayedRow = db.queryClient
      .prepare("SELECT last_played_at FROM tracks WHERE id = ?")
      .all(longTrack.id)[0] as { last_played_at: string | null } | undefined;
    expect(lastPlayedRow?.last_played_at).toBe("2026-06-15T11:00:00.000Z");

    // 50% threshold on short 20s track (11s >= 10s) counts as a play.
    const shortPlay = db.stats.recordPlayEvent(shortInterlude.id, {
      listenedSeconds: 11,
      completed: false,
      playedAt: "2026-06-15T12:00:00.000Z",
    });
    expect(shortPlay?.countedAsPlay).toBe(true);
    expect(shortPlay?.track.playCount).toBe(1);

    // Unknown track returns null.
    expect(db.stats.recordPlayEvent("missing-track", { listenedSeconds: 30 })).toBeNull();
  });

  it("aggregates Top Artists by totalListenedSeconds, Top Tracks, Top Albums, and filters 7d/30d/year/all accurately", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });

    const trackAlpha1 = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "alpha-1.flac",
      contentHash: "hash-a1",
      artworkHash: ARTWORK_A,
      codec: "flac",
      bitrateKbps: 1000,
      durationSeconds: 300,
      sizeBytes: 25_000_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Alpha One",
        artist: "Artist Alpha",
        album: "Alpha LP",
        albumArtist: "Artist Alpha",
        trackNumber: 1,
        year: 2024,
        genres: ["ambient"],
      },
      tags: ["late-night"],
    });

    const trackAlpha2 = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "alpha-2.flac",
      contentHash: "hash-a2",
      artworkHash: ARTWORK_A,
      codec: "flac",
      bitrateKbps: 1000,
      durationSeconds: 180,
      sizeBytes: 18_000_000,
      mtimeMs: 1_700_000_000_001,
      metadata: {
        title: "Alpha Two",
        artist: "Artist Alpha",
        album: "Alpha LP",
        albumArtist: "Artist Alpha",
        trackNumber: 2,
        year: 2024,
        genres: ["ambient"],
      },
    });

    const trackBeta = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "beta.mp3",
      contentHash: "hash-b1",
      artworkHash: ARTWORK_B,
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 120,
      sizeBytes: 5_000_000,
      mtimeMs: 1_700_000_000_002,
      metadata: {
        title: "Beta Pulse",
        artist: "Artist Beta",
        album: "Beta EP",
        albumArtist: "Artist Beta",
        trackNumber: 1,
        year: 2025,
        genres: ["house"],
      },
    });

    const now = new Date("2026-06-15T18:00:00.000Z");

    // Within 7d: Artist Beta has 3 short plays (3 * 50s = 150s), Artist Alpha has 1 long play (280s) -> Alpha ranks #1 by time!
    db.stats.recordPlayEvent(trackAlpha1.id, {
      listenedSeconds: 280,
      completed: true,
      playedAt: "2026-06-14T10:00:00.000Z",
    });
    db.stats.recordPlayEvent(trackBeta.id, {
      listenedSeconds: 50,
      completed: false,
      playedAt: "2026-06-15T09:00:00.000Z",
    });
    db.stats.recordPlayEvent(trackBeta.id, {
      listenedSeconds: 50,
      completed: false,
      playedAt: "2026-06-15T10:00:00.000Z",
    });
    db.stats.recordPlayEvent(trackBeta.id, {
      listenedSeconds: 50,
      completed: false,
      playedAt: "2026-06-15T11:00:00.000Z",
    });

    // Within 30d (outside 7d): 20 days ago -> 180s on Alpha Two
    db.stats.recordPlayEvent(trackAlpha2.id, {
      listenedSeconds: 180,
      completed: true,
      playedAt: "2026-05-26T14:00:00.000Z",
    });

    // Within this year (outside 30d): Feb 2026 -> 400s on Beta
    db.stats.recordPlayEvent(trackBeta.id, {
      listenedSeconds: 400,
      completed: true,
      playedAt: "2026-02-10T20:00:00.000Z",
    });

    // Previous year (only in 'all'): Nov 2025 -> 600s on Alpha One
    db.stats.recordPlayEvent(trackAlpha1.id, {
      listenedSeconds: 600,
      completed: true,
      playedAt: "2025-11-05T08:00:00.000Z",
    });

    // 7d recap
    const recap7d = db.stats.getRecap({ range: "7d", now });
    expect(recap7d.totalListenedSeconds).toBe(430);
    expect(recap7d.totalPlays).toBe(4);
    expect(recap7d.uniqueTracksPlayed).toBe(2);
    expect(recap7d.uniqueArtistsPlayed).toBe(2);
    // Top Artists ranked strictly by totalListenedSeconds (Alpha 280s > Beta 150s, even though Beta has 3 plays).
    expect(recap7d.topArtists.map((a) => [a.artist, a.totalListenedSeconds, a.playCount])).toEqual([
      ["Artist Alpha", 280, 1],
      ["Artist Beta", 150, 3],
    ]);
    expect(recap7d.topArtists[0]?.artworkHash).toBe(ARTWORK_A);
    // Top Tracks ranked by playCount & totalListenedSeconds (Beta has 3 plays, Alpha One has 1 play).
    expect(
      recap7d.topTracks.map((t) => [t.track.metadata.title, t.playCount, t.totalListenedSeconds]),
    ).toEqual([
      ["Beta Pulse", 3, 150],
      ["Alpha One", 1, 280],
    ]);
    expect(recap7d.topTracks[1]?.track.tags).toEqual(["late-night"]);
    expect(recap7d.topAlbums.map((a) => [a.album, a.totalListenedSeconds])).toEqual([
      ["Alpha LP", 280],
      ["Beta EP", 150],
    ]);
    expect(recap7d.dailyActivity.length).toBeGreaterThanOrEqual(7);
    const sum7dDaily = recap7d.dailyActivity.reduce((acc, d) => acc + d.listenedSeconds, 0);
    expect(sum7dDaily).toBe(430);

    // 30d recap adds the 180s play from May 26
    const recap30d = db.stats.getRecap({ range: "30d", now });
    expect(recap30d.totalListenedSeconds).toBe(610);
    expect(recap30d.totalPlays).toBe(5);
    expect(recap30d.uniqueTracksPlayed).toBe(3);
    expect(recap30d.dailyActivity.length).toBeGreaterThanOrEqual(30);

    // year recap adds the Feb 2026 400s play -> Beta total = 550s, Alpha total = 460s -> Beta takes #1!
    const recapYear = db.stats.getRecap({ range: "year", now });
    expect(recapYear.totalListenedSeconds).toBe(1010);
    expect(recapYear.totalPlays).toBe(6);
    expect(recapYear.topArtists[0]?.artist).toBe("Artist Beta");
    expect(recapYear.topArtists[0]?.totalListenedSeconds).toBe(550);

    // all recap adds the Nov 2025 600s play -> Alpha total = 1060s > Beta 550s -> Alpha retakes #1!
    const recapAll = db.stats.getRecap({ range: "all", now });
    expect(recapAll.from).toBeNull();
    expect(recapAll.totalListenedSeconds).toBe(1610);
    expect(recapAll.totalPlays).toBe(7);
    expect(recapAll.topArtists[0]?.artist).toBe("Artist Alpha");
    expect(recapAll.topArtists[0]?.totalListenedSeconds).toBe(1060);

    // Exhaustive range enum coverage check: dailyActivity sum always equals totalListenedSeconds,
    // and totalPlays >= uniqueTracksPlayed always holds.
    for (const range of RecapRangeSchema.options) {
      const recap = db.stats.getRecap({ range, now });
      const dailyTotal = recap.dailyActivity.reduce((sum, entry) => sum + entry.listenedSeconds, 0);
      expect(Math.round(dailyTotal * 100) / 100).toBe(recap.totalListenedSeconds);
      expect(recap.totalPlays).toBeGreaterThanOrEqual(recap.uniqueTracksPlayed);
      expect(recap.totalPlays).toBeGreaterThanOrEqual(recap.uniqueArtistsPlayed);
    }
  });

  it("maintains totalPlays >= uniqueTracksPlayed across all Recap ranges even with heavy sub-threshold skips", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });

    const createdTracks = Array.from({ length: 12 }, (_, idx) =>
      db.tracks.upsertTrack({
        libraryRootId: root.id,
        relativePath: `skip-test-${idx + 1}.opus`,
        contentHash: `hash-skip-${idx + 1}`,
        codec: "opus",
        bitrateKbps: 160,
        durationSeconds: 240,
        sizeBytes: 3_000_000,
        mtimeMs: 1_700_000_000_000 + idx,
        metadata: {
          title: `Track ${idx + 1}`,
          artist: `Artist ${idx + 1}`,
          album: `Album ${idx + 1}`,
          albumArtist: `Artist ${idx + 1}`,
          trackNumber: 1,
          year: 2025,
          genres: ["Rock"],
        },
      }),
    );

    const now = new Date("2026-06-15T18:00:00.000Z");

    // Record 10 sub-threshold skips across 10 distinct tracks across all time windows.
    const skipTimestamps = [
      "2026-06-15T12:00:00.000Z", // 7d
      "2026-06-14T12:00:00.000Z", // 7d
      "2026-06-13T12:00:00.000Z", // 7d
      "2026-06-01T12:00:00.000Z", // 30d
      "2026-05-25T12:00:00.000Z", // 30d
      "2026-03-10T12:00:00.000Z", // year
      "2026-02-10T12:00:00.000Z", // year
      "2025-11-10T12:00:00.000Z", // all
      "2025-10-10T12:00:00.000Z", // all
      "2025-09-10T12:00:00.000Z", // all
    ];
    for (let i = 0; i < skipTimestamps.length; i += 1) {
      const track = createdTracks[i];
      const playedAt = skipTimestamps[i];
      if (!track || !playedAt) continue;
      const recorded = db.stats.recordPlayEvent(track.id, {
        listenedSeconds: 8,
        completed: false,
        playedAt,
      });
      expect(recorded?.countedAsPlay).toBe(false);
    }

    // Record only 2 qualified plays (one repeated track in 7d, one in year).
    const qualifiedA = createdTracks[10];
    const qualifiedB = createdTracks[11];
    expect(qualifiedA).toBeDefined();
    expect(qualifiedB).toBeDefined();
    if (!qualifiedA || !qualifiedB) return;

    db.stats.recordPlayEvent(qualifiedA.id, {
      listenedSeconds: 120,
      completed: false,
      playedAt: "2026-06-15T10:00:00.000Z",
    });
    db.stats.recordPlayEvent(qualifiedA.id, {
      listenedSeconds: 240,
      completed: true,
      playedAt: "2026-06-15T11:00:00.000Z",
    });
    db.stats.recordPlayEvent(qualifiedB.id, {
      listenedSeconds: 45,
      completed: false,
      playedAt: "2026-02-15T10:00:00.000Z",
    });

    for (const range of RecapRangeSchema.options) {
      const recap = db.stats.getRecap({ range, now });
      expect(recap.totalPlays).toBeGreaterThanOrEqual(recap.uniqueTracksPlayed);
      expect(recap.totalPlays).toBeGreaterThanOrEqual(recap.uniqueArtistsPlayed);
    }

    const recap7d = db.stats.getRecap({ range: "7d", now });
    expect(recap7d.totalPlays).toBe(2);
    expect(recap7d.uniqueTracksPlayed).toBe(1);
    expect(recap7d.uniqueArtistsPlayed).toBe(1);

    const recapAll = db.stats.getRecap({ range: "all", now });
    expect(recapAll.totalPlays).toBe(3);
    expect(recapAll.uniqueTracksPlayed).toBe(2);
    expect(recapAll.uniqueArtistsPlayed).toBe(2);
  });

  it("clamps inflated single-play listenedSeconds cleanly against track duration bounds", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });

    const track = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "clamped.opus",
      contentHash: "hash-clamped",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 3_000_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Normal Song Track",
        artist: "Artist",
        album: "Album",
        albumArtist: "Artist",
        trackNumber: 1,
        year: 2025,
        genres: ["Rock"],
      },
    });

    // A buggy 16-hour (57,600s) single play event on a 200s track must be clamped to max(200*4, 200+300) = 800s.
    const recorded = db.stats.recordPlayEvent(track.id, {
      listenedSeconds: 57_600,
      completed: true,
      playedAt: "2026-06-15T12:00:00.000Z",
    });
    expect(recorded?.playEvent.listenedSeconds).toBe(800);

    const recap = db.stats.getRecap({ range: "7d", now: new Date("2026-06-15T18:00:00.000Z") });
    expect(recap.totalListenedSeconds).toBe(800);
  });

  it("deduplicates identical (profileId, trackId, playedAt, listenedSeconds) submissions idempotently", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });
    const otherProfile = db.profiles.create({ name: "Guest", avatarColor: "emerald" });

    const track = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "dedup.opus",
      contentHash: "hash-dedup",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 210,
      sizeBytes: 3_000_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Idempotent Cut",
        artist: "Artist One",
        album: "Album One",
        albumArtist: "Artist One",
        trackNumber: 1,
        year: 2026,
        genres: ["electronic"],
      },
    });

    const first = db.stats.recordPlayEvent(track.id, {
      listenedSeconds: 185,
      completed: true,
      playedAt: "2026-12-20T14:30:00.000Z",
    });
    const duplicate = db.stats.recordPlayEvent(track.id, {
      listenedSeconds: 185,
      completed: true,
      playedAt: "2026-12-20T14:30:00Z", // Same instant in alternate ISO format
    });

    expect(first).not.toBeNull();
    expect(duplicate).not.toBeNull();
    expect(duplicate?.playEvent.id).toBe(first?.playEvent.id);
    expect(duplicate?.track.playCount).toBe(1);

    // Same timestamp/duration on a DIFFERENT Profile is NOT deduplicated against default
    const otherProfileEvent = db.stats.recordPlayEvent(
      track.id,
      {
        listenedSeconds: 185,
        completed: true,
        playedAt: "2026-12-20T14:30:00.000Z",
      },
      otherProfile.id,
    );
    expect(otherProfileEvent?.playEvent.id).not.toBe(first?.playEvent.id);
    expect(otherProfileEvent?.track.playCount).toBe(1);

    const rowCount = db.queryClient
      .prepare("SELECT COUNT(*) AS c FROM play_events WHERE profile_id = 'default'")
      .all()[0] as { c: number } | undefined;
    expect(rowCount?.c).toBe(1);
  });

  it("lists Profile-scoped play history days/events with overlap detection and syncs playCount & lastPlayedAt on delete", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });
    const profileB = db.profiles.create({ name: "Profile B", avatarColor: "sky" });

    const trackA = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "a.opus",
      contentHash: "hash-hist-a",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 1200,
      sizeBytes: 5_000_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Long Jam A",
        artist: "Artist Alpha",
        album: "Album Alpha",
        albumArtist: "Artist Alpha",
        trackNumber: 1,
        year: 2026,
        genres: ["electronic"],
      },
    });
    const trackB = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "b.opus",
      contentHash: "hash-hist-b",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 300,
      sizeBytes: 3_000_000,
      mtimeMs: 1_700_000_000_001,
      metadata: {
        title: "Track Beta",
        artist: "Artist Beta",
        album: "Album Beta",
        albumArtist: "Artist Beta",
        trackNumber: 1,
        year: 2026,
        genres: ["ambient"],
      },
    });

    // Day 2026-12-20 on default: 4 x 1200s = 4800s = 80 min in hour 14 (> 65m overlap!)
    const ev1 = db.stats.recordPlayEvent(trackA.id, {
      listenedSeconds: 1200,
      completed: true,
      playedAt: "2026-12-20T14:05:00.000Z",
    });
    const ev2 = db.stats.recordPlayEvent(trackA.id, {
      listenedSeconds: 1200,
      completed: true,
      playedAt: "2026-12-20T14:15:00.000Z",
    });
    const ev3 = db.stats.recordPlayEvent(trackA.id, {
      listenedSeconds: 1200,
      completed: true,
      playedAt: "2026-12-20T14:25:00.000Z",
    });
    db.stats.recordPlayEvent(trackA.id, {
      listenedSeconds: 1200,
      completed: true,
      playedAt: "2026-12-20T14:35:00.000Z",
    });
    // Also a normal play by Artist Beta on the same day
    db.stats.recordPlayEvent(trackB.id, {
      listenedSeconds: 240,
      completed: true,
      playedAt: "2026-12-20T18:00:00.000Z",
    });

    // Normal day 2026-12-21 on default (240s = 4 min/hr -> no overlap)
    db.stats.recordPlayEvent(trackB.id, {
      listenedSeconds: 240,
      completed: true,
      playedAt: "2026-12-21T10:00:00.000Z",
    });

    // Profile B records a play on 2026-12-20
    const evProfileB = db.stats.recordPlayEvent(
      trackA.id,
      {
        listenedSeconds: 180,
        completed: true,
        playedAt: "2026-12-20T14:40:00.000Z",
      },
      profileB.id,
    );

    const defaultDays = db.stats.listPlayHistoryDays("default", 30);
    expect(defaultDays).toEqual([
      {
        day: "2026-12-21",
        playCount: 1,
        totalSeconds: 240,
        topArtist: "Artist Beta",
        maxHourlyMinutes: 4,
        hasConcurrentOverlap: false,
      },
      {
        day: "2026-12-20",
        playCount: 5,
        totalSeconds: 5040,
        topArtist: "Artist Alpha",
        maxHourlyMinutes: 80,
        hasConcurrentOverlap: true,
      },
    ]);

    const dec20Events = db.stats.listPlayHistoryEventsForDay("default", "2026-12-20");
    expect(dec20Events).toHaveLength(5);
    expect(dec20Events[0]?.id).toBe(ev1?.playEvent.id);
    expect(dec20Events[4]?.artist).toBe("Artist Beta");

    // Profile B CANNOT delete default's events by ID or by day
    const blockedDelete = db.stats.deletePlayHistory(profileB.id, {
      mode: "events",
      eventIds: [ev1?.playEvent.id ?? "", ev2?.playEvent.id ?? ""],
    });
    expect(blockedDelete).toEqual({ deletedCount: 0, affectedTrackIds: [] });
    expect(db.stats.listPlayHistoryEventsForDay("default", "2026-12-20")).toHaveLength(5);

    // Deleting single event on default updates tracks.play_count accurately (4 -> 3)
    const delSingle = db.stats.deletePlayHistory("default", {
      mode: "events",
      eventIds: [ev3?.playEvent.id ?? ""],
    });
    expect(delSingle).toEqual({ deletedCount: 1, affectedTrackIds: [trackA.id] });
    expect(db.tracks.getById(trackA.id, "default")?.playCount).toBe(3);

    // Deleting all of Artist Alpha on 2026-12-20 removes remaining 3 events for Alpha, keeps Beta,
    // resets trackA playCount -> 0 & last_played_at -> NULL, and leaves Profile B intact!
    const delArtist = db.stats.deletePlayHistory("default", {
      mode: "day",
      day: "2026-12-20",
      artist: "Artist Alpha",
    });
    expect(delArtist).toEqual({ deletedCount: 3, affectedTrackIds: [trackA.id] });
    expect(db.tracks.getById(trackA.id, "default")?.playCount).toBe(0);
    const trackALastPlayed = db.queryClient
      .prepare("SELECT last_played_at FROM tracks WHERE id = ?")
      .all(trackA.id)[0] as { last_played_at: string | null } | undefined;
    expect(trackALastPlayed?.last_played_at).toBeNull();
    expect(db.stats.listPlayHistoryEventsForDay("default", "2026-12-20")).toHaveLength(1);
    expect(db.stats.listPlayHistoryEventsForDay(profileB.id, "2026-12-20")).toHaveLength(1);

    // Deleting entire day 2026-12-21 on default drops trackB playCount 2 -> 1 and rolls last_played_at back to 2026-12-20
    const delDay = db.stats.deletePlayHistory("default", {
      mode: "day",
      day: "2026-12-21",
    });
    expect(delDay).toEqual({ deletedCount: 1, affectedTrackIds: [trackB.id] });
    expect(db.tracks.getById(trackB.id, "default")?.playCount).toBe(1);
    const trackBLastPlayed = db.queryClient
      .prepare("SELECT last_played_at FROM tracks WHERE id = ?")
      .all(trackB.id)[0] as { last_played_at: string | null } | undefined;
    expect(trackBLastPlayed?.last_played_at).toBe("2026-12-20T18:00:00.000Z");

    // Profile B deletes their own event -> Profile B trackA playCount drops 1 -> 0
    const delB = db.stats.deletePlayHistory(profileB.id, {
      mode: "events",
      eventIds: [evProfileB?.playEvent.id ?? ""],
    });
    expect(delB).toEqual({ deletedCount: 1, affectedTrackIds: [trackA.id] });
    expect(db.tracks.getById(trackA.id, profileB.id)?.playCount).toBe(0);
  });
});
