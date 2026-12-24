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

  it("enforces Profile isolation, fail-closed FamilyMode, and Hide Live Recordings (with liked override) across EditorialCollections", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    const profileB = db.profiles.create({
      name: "Guest",
      avatarColor: "emerald",
    });

    const now = new Date("2026-06-15T12:00:00.000Z");
    const recentIso = "2026-06-14T10:00:00.000Z";

    const studioHit = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "a/studio-hit.opus",
      contentHash: "hash-ed-studio",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 210,
      sizeBytes: 3000,
      mtimeMs: 2000,
      metadata: {
        title: "Studio Hit",
        artist: "Olivia Rodrigo",
        album: "GUTS",
        albumArtist: "Olivia Rodrigo",
        trackNumber: 1,
        year: 2023,
        genres: ["pop", "rock"],
      },
    });
    const unlikedLive = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "b/unliked-live.opus",
      contentHash: "hash-ed-unliked-live",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 260,
      sizeBytes: 3400,
      mtimeMs: 2001,
      metadata: {
        title: "Anthem (Live at Wembley)",
        artist: "Zach Bryan",
        album: "All My Homies Hate Ticketmaster (Live)",
        albumArtist: "Zach Bryan",
        trackNumber: 1,
        year: 2022,
        genres: ["country"],
      },
    });
    const likedLive = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "c/liked-live.opus",
      contentHash: "hash-ed-liked-live",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 250,
      sizeBytes: 3300,
      mtimeMs: 2002,
      metadata: {
        title: "Revival (Live)",
        artist: "Zach Bryan",
        album: "Live Sessions",
        albumArtist: "Zach Bryan",
        trackNumber: 2,
        year: 2022,
        genres: ["country"],
      },
    });
    const uncleanedExplicit = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "d/explicit-raw.opus",
      contentHash: "hash-ed-exp-raw",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 2900,
      mtimeMs: 2003,
      metadata: {
        title: "Raw Explicit",
        artist: "Kendrick Lamar",
        album: "GNX",
        albumArtist: "Kendrick Lamar",
        trackNumber: 1,
        year: 2024,
        genres: ["hip-hop"],
      },
      contentRating: "explicit",
      contentRatingSource: "tag",
    });
    const cleanTarget = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "e/clean-target.opus",
      contentHash: "hash-ed-clean-target",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 2800,
      mtimeMs: 2004,
      metadata: {
        title: "Cleaned Explicit (Clean)",
        artist: "Harry Styles",
        album: "Harry's House",
        albumArtist: "Harry Styles",
        trackNumber: 1,
        year: 2022,
        genres: ["pop"],
      },
      contentRating: "clean",
      contentRatingSource: "manual",
    });
    const cleanedExplicit = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "e/cleaned-explicit.opus",
      contentHash: "hash-ed-exp-clean",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 2850,
      mtimeMs: 2005,
      metadata: {
        title: "Cleaned Explicit",
        artist: "Harry Styles",
        album: "Harry's House",
        albumArtist: "Harry Styles",
        trackNumber: 2,
        year: 2022,
        genres: ["pop"],
      },
      contentRating: "explicit",
      contentRatingSource: "tag",
    });
    db.cleanVariants.setVariant(cleanedExplicit.id, {
      kind: "linked_track",
      linkedTrackId: cleanTarget.id,
    });
    const dislikedTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "f/disliked.opus",
      contentHash: "hash-ed-disliked",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 190,
      sizeBytes: 2600,
      mtimeMs: 2006,
      metadata: {
        title: "Skipped Track",
        artist: "Skip Artist",
        album: "Skip Album",
        albumArtist: "Skip Artist",
        trackNumber: 1,
        year: 2024,
        genres: ["pop"],
      },
    });
    const unheardAffinity = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "g/unheard-affinity.opus",
      contentHash: "hash-ed-unheard",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 215,
      sizeBytes: 3100,
      mtimeMs: 2007,
      metadata: {
        title: "Deep Cut",
        artist: "Olivia Rodrigo",
        album: "SOUR",
        albumArtist: "Olivia Rodrigo",
        trackNumber: 3,
        year: 2021,
        genres: ["pop"],
      },
    });

    // Default profile activity
    db.tracks.setPreference(studioHit.id, "liked");
    db.tracks.setPreference(likedLive.id, "liked");
    db.tracks.setPreference(uncleanedExplicit.id, "liked");
    db.tracks.setPreference(cleanedExplicit.id, "liked");
    db.tracks.setPreference(dislikedTrack.id, "disliked");

    for (const trackId of [
      studioHit.id,
      unlikedLive.id,
      likedLive.id,
      uncleanedExplicit.id,
      cleanedExplicit.id,
      dislikedTrack.id,
    ]) {
      db.stats.recordPlayEvent(trackId, {
        listenedSeconds: 195,
        completed: true,
        playedAt: recentIso,
      });
    }

    // Default profile with FamilyMode=true and HideLiveRecordings=true
    const heavyFiltered = db.home.getEditorialCollection({
      id: "heavy-rotation",
      familyMode: true,
      hideLiveRecordings: true,
      now,
    });
    const heavyIds = heavyFiltered.tracks.map((t) => t.id);
    expect(heavyIds).toContain(studioHit.id);
    expect(heavyIds).toContain(likedLive.id);
    expect(heavyIds).toContain(cleanedExplicit.id);
    expect(heavyIds).not.toContain(unlikedLive.id);
    expect(heavyIds).not.toContain(uncleanedExplicit.id);
    expect(heavyIds).not.toContain(dislikedTrack.id);

    const essentialsFiltered = db.home.getEditorialCollection({
      id: "your-essentials",
      familyMode: true,
      hideLiveRecordings: true,
      now,
    });
    const essentialIds = essentialsFiltered.tracks.map((t) => t.id);
    expect(essentialIds).toContain(studioHit.id);
    expect(essentialIds).toContain(likedLive.id);
    expect(essentialIds).toContain(cleanedExplicit.id);
    expect(essentialIds).not.toContain(unlikedLive.id);
    expect(essentialIds).not.toContain(uncleanedExplicit.id);
    expect(essentialIds).not.toContain(dislikedTrack.id);

    const unheardFiltered = db.home.getEditorialCollection({
      id: "unheard-gems",
      familyMode: true,
      hideLiveRecordings: true,
      now,
    });
    expect(unheardFiltered.tracks.map((t) => t.id)).toContain(unheardAffinity.id);
    expect(unheardFiltered.tracks.map((t) => t.id)).not.toContain(studioHit.id);
    expect(unheardFiltered.tracks.map((t) => t.id)).not.toContain(unlikedLive.id);
    expect(unheardFiltered.tracks.map((t) => t.id)).not.toContain(uncleanedExplicit.id);
    expect(unheardFiltered.tracks.map((t) => t.id)).not.toContain(dislikedTrack.id);

    // Profile B has zero plays and zero likes -> must NOT see Default profile's Heavy Rotation or Essentials
    const profileBHeavy = db.home.getEditorialCollection({
      id: "heavy-rotation",
      profileId: profileB.id,
      now,
    });
    const profileBEssentials = db.home.getEditorialCollection({
      id: "your-essentials",
      profileId: profileB.id,
      now,
    });
    const profileBUnheard = db.home.getEditorialCollection({
      id: "unheard-gems",
      profileId: profileB.id,
      now,
    });
    expect(profileBHeavy.tracks).toHaveLength(0);
    expect(profileBEssentials.tracks).toHaveLength(0);
    // Profile B sees studioHit as unheard (0 plays for Profile B!)
    expect(profileBUnheard.tracks.map((t) => t.id)).toContain(studioHit.id);
  });

  it("caps per-artist representation in Your Essentials so a 40-track album never crowds out other defining artists", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    const now = new Date("2026-06-15T12:00:00.000Z");

    // 40 liked tracks from one prolific artist on a giant album
    for (let i = 1; i <= 40; i += 1) {
      const t = db.tracks.upsertTrack({
        libraryRootId: root.id,
        relativePath: `mega/track-${i}.opus`,
        contentHash: `hash-mega-${i}`,
        codec: "opus",
        bitrateKbps: 160,
        durationSeconds: 200,
        sizeBytes: 3000,
        mtimeMs: 3000 + i,
        metadata: {
          title: `Mega Track ${i}`,
          artist: "Mega Artist",
          album: "Mega 40-Track Anthology",
          albumArtist: "Mega Artist",
          trackNumber: i,
          year: 2024,
          genres: ["rock"],
        },
      });
      db.tracks.setPreference(t.id, "liked");
      db.stats.recordPlayEvent(t.id, {
        listenedSeconds: 190,
        completed: true,
        playedAt: new Date(now.getTime() - i * 60_000).toISOString(),
      });
    }

    // 4 other defining artists with 2 liked tracks each
    const otherArtists = ["Daft Punk", "Frank Ocean", "Fleetwood Mac", "Billie Eilish"];
    for (let a = 0; a < otherArtists.length; a += 1) {
      const artistName = otherArtists[a] ?? "Other";
      for (let j = 1; j <= 2; j += 1) {
        const t = db.tracks.upsertTrack({
          libraryRootId: root.id,
          relativePath: `other-${a}/track-${j}.opus`,
          contentHash: `hash-other-${a}-${j}`,
          codec: "opus",
          bitrateKbps: 160,
          durationSeconds: 210,
          sizeBytes: 3000,
          mtimeMs: 4000 + a * 10 + j,
          metadata: {
            title: `${artistName} Track ${j}`,
            artist: artistName,
            album: `${artistName} LP`,
            albumArtist: artistName,
            trackNumber: j,
            year: 2023,
            genres: ["pop"],
          },
        });
        db.tracks.setPreference(t.id, "liked");
      }
    }

    const essentials = db.home.getEditorialCollection({
      id: "your-essentials",
      limit: 50,
      now,
    });

    const megaCount = essentials.tracks.filter((t) => t.metadata.artist === "Mega Artist").length;
    expect(megaCount).toBeLessThanOrEqual(3);
    expect(essentials.collection.artistNames).toContain("Mega Artist");
    for (const artistName of otherArtists) {
      expect(essentials.collection.artistNames).toContain(artistName);
    }
    expect(essentials.collection.artistNames.length).toBeLessThanOrEqual(8);
  });
});
