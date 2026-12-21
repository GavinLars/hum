import { afterEach, describe, expect, it } from "vitest";
import { type HumDatabase, openHumDatabase } from "./index.js";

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

describe("HomeRepository", () => {
  it("builds Recently Played, Rediscover (30+ days), Recently Added, and Unheard Gems shelves while honoring Hide Live Recordings and FamilyMode", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    const now = new Date("2026-06-15T12:00:00.000Z");
    const twoDaysAgo = "2026-06-13T12:00:00.000Z";
    const fiveDaysAgo = "2026-06-10T12:00:00.000Z";
    const fortyDaysAgo = "2026-05-06T12:00:00.000Z";

    // 1. Recent studio album track (played 2 days ago, liked -> should NOT be in Rediscover)
    const recentStudio = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "a/recent.opus",
      contentHash: "hash-recent",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 210,
      sizeBytes: 3000,
      mtimeMs: 1000,
      metadata: {
        title: "Recent Anthem",
        artist: "Studio Artist",
        album: "Recent Album",
        albumArtist: "Studio Artist",
        trackNumber: 1,
        year: 2025,
        genres: ["rock"],
      },
    });
    db.tracks.setPreference(recentStudio.id, "liked");
    db.stats.recordPlayEvent(recentStudio.id, {
      listenedSeconds: 200,
      completed: true,
      playedAt: twoDaysAgo,
    });

    // 2. Forgotten liked track (played 40 days ago -> should appear in Rediscover)
    const forgottenLiked = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "b/forgotten.opus",
      contentHash: "hash-forgotten",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 240,
      sizeBytes: 3200,
      mtimeMs: 1001,
      metadata: {
        title: "Forgotten Gem",
        artist: "Classic Artist",
        album: "Classic Album",
        albumArtist: "Classic Artist",
        trackNumber: 1,
        year: 2020,
        genres: ["soul"],
      },
    });
    db.tracks.setPreference(forgottenLiked.id, "liked");
    db.stats.recordPlayEvent(forgottenLiked.id, {
      listenedSeconds: 230,
      completed: true,
      playedAt: fortyDaysAgo,
    });

    // 3. Standalone played track (no album -> should appear as kind: "track" in Recently Played)
    const standalone = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "c/single.opus",
      contentHash: "hash-single",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 180,
      sizeBytes: 2500,
      mtimeMs: 1002,
      metadata: {
        title: "Loose Single",
        artist: "Indie Artist",
        album: null,
        albumArtist: null,
        trackNumber: null,
        year: 2025,
        genres: ["indie"],
      },
    });
    db.stats.recordPlayEvent(standalone.id, {
      listenedSeconds: 150,
      completed: true,
      playedAt: fiveDaysAgo,
    });

    // 4. Unheard studio track on newest album (0 plays -> Unheard Gems + Recently Added)
    const unheardStudio = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "d/unheard-1.opus",
      contentHash: "hash-unheard-1",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 195,
      sizeBytes: 2800,
      mtimeMs: 1003,
      metadata: {
        title: "Fresh Discovery",
        artist: "New Artist",
        album: "Brand New LP",
        albumArtist: "New Artist",
        trackNumber: 1,
        year: 2026,
        genres: ["ambient"],
      },
    });

    // 5. Unliked live recording (0 plays -> hidden when hideLiveRecordings = true)
    const unlikedLive = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "e/live.opus",
      contentHash: "hash-live",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 300,
      sizeBytes: 4000,
      mtimeMs: 1004,
      metadata: {
        title: "Encore (Live at Red Rocks)",
        artist: "Live Band",
        album: "Live at Red Rocks",
        albumArtist: "Live Band",
        trackNumber: 1,
        year: 2024,
        genres: ["rock"],
      },
    });

    // 6. Uncleaned explicit track (0 plays, liked -> hidden when familyMode = true)
    const uncleanedExplicit = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "f/explicit.opus",
      contentHash: "hash-explicit",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 205,
      sizeBytes: 2900,
      mtimeMs: 1005,
      metadata: {
        title: "Explicit Track",
        artist: "Rapper",
        album: "Explicit Album",
        albumArtist: "Rapper",
        trackNumber: 1,
        year: 2025,
        genres: ["hip-hop"],
      },
      contentRating: "explicit",
      contentRatingSource: "tag",
    });
    db.tracks.setPreference(uncleanedExplicit.id, "liked");

    // 7. Cleaned explicit track (has CleanVariant -> remains visible in FamilyMode)
    const cleanSource = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "g/clean-edit.opus",
      contentHash: "hash-clean-edit",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 2700,
      mtimeMs: 1006,
      metadata: {
        title: "Cleaned Track (Radio Edit)",
        artist: "Pop Artist",
        album: "Clean Album",
        albumArtist: "Pop Artist",
        trackNumber: 1,
        year: 2025,
        genres: ["pop"],
      },
      contentRating: "clean",
      contentRatingSource: "manual",
    });
    const explicitWithClean = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "g/explicit-with-clean.opus",
      contentHash: "hash-explicit-clean",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 2750,
      mtimeMs: 1007,
      metadata: {
        title: "Cleaned Track",
        artist: "Pop Artist",
        album: "Pop Album",
        albumArtist: "Pop Artist",
        trackNumber: 1,
        year: 2025,
        genres: ["pop"],
      },
      contentRating: "explicit",
      contentRatingSource: "tag",
    });
    db.cleanVariants.setVariant(explicitWithClean.id, {
      kind: "linked_track",
      linkedTrackId: cleanSource.id,
    });

    // Baseline: hideLiveRecordings = false, familyMode = false
    const allShelves = db.home.getHomeShelves({
      limit: 12,
      hideLiveRecordings: false,
      familyMode: false,
      now,
    });

    expect(allShelves.recentlyPlayed.map((item) => item.kind)).toEqual(["album", "track", "album"]);
    expect(allShelves.recentlyPlayed[0]).toMatchObject({
      kind: "album",
      album: { album: "Recent Album" },
    });
    expect(allShelves.recentlyPlayed[1]).toMatchObject({
      kind: "track",
      track: { id: standalone.id },
    });

    // Rediscover includes forgottenLiked (40d ago) and uncleanedExplicit (liked, never played),
    // but excludes recentStudio (played 2 days ago).
    const rediscoverIds = allShelves.rediscover.map((t) => t.id);
    expect(rediscoverIds).toContain(forgottenLiked.id);
    expect(rediscoverIds).toContain(uncleanedExplicit.id);
    expect(rediscoverIds).not.toContain(recentStudio.id);

    // Unheard Gems includes 0-play tracks (unheardStudio, unlikedLive, uncleanedExplicit, etc.)
    const unheardIds = allShelves.unheardGems.map((t) => t.id);
    expect(unheardIds).toContain(unheardStudio.id);
    expect(unheardIds).toContain(unlikedLive.id);
    expect(unheardIds).not.toContain(recentStudio.id);

    // Filtered: hideLiveRecordings = true, familyMode = true
    const filteredShelves = db.home.getHomeShelves({
      limit: 12,
      hideLiveRecordings: true,
      familyMode: true,
      now,
    });

    const filteredAddedAlbums = filteredShelves.recentlyAdded.map((a) => a.album);
    expect(filteredAddedAlbums).not.toContain("Live at Red Rocks");
    expect(filteredAddedAlbums).not.toContain("Explicit Album");
    expect(filteredAddedAlbums).toContain("Pop Album");
    expect(filteredAddedAlbums).toContain("Brand New LP");

    const filteredRediscoverIds = filteredShelves.rediscover.map((t) => t.id);
    expect(filteredRediscoverIds).toContain(forgottenLiked.id);
    expect(filteredRediscoverIds).not.toContain(uncleanedExplicit.id);

    const filteredUnheardIds = filteredShelves.unheardGems.map((t) => t.id);
    expect(filteredUnheardIds).toContain(unheardStudio.id);
    expect(filteredUnheardIds).toContain(explicitWithClean.id);
    expect(filteredUnheardIds).not.toContain(unlikedLive.id);
    expect(filteredUnheardIds).not.toContain(uncleanedExplicit.id);
  });
});
