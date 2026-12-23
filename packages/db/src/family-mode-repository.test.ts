import { afterEach, describe, expect, it } from "vitest";
import { type HumDatabase, openHumDatabase } from "./database.js";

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

describe("@hum/db FamilyMode, ContentRating & CleanVariant repositories", () => {
  it("persists familyMode setting and filters un-cleaned explicit tracks across tracks, browse, and search", () => {
    const db = createTestDb();
    expect(db.settings.getFamilyMode()).toBe(false);
    expect(db.settings.setFamilyMode(true)).toBe(true);
    expect(db.settings.getFamilyMode()).toBe(true);

    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    const explicitUncleaned = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "artist-a/explicit-only.opus",
      contentHash: "hash-exp-only",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 2_000_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Explicit Only",
        artist: "Explicit Artist",
        album: "Explicit Album",
        albumArtist: "Explicit Artist",
        trackNumber: 1,
        year: 2024,
        genres: ["Hip-Hop"],
      },
      contentRating: "explicit",
      contentRatingSource: "tag",
    });

    const explicitWithVariant = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "artist-b/vampire.opus",
      contentHash: "hash-exp-clean",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 219,
      sizeBytes: 2_200_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Vampire",
        artist: "Olivia Rodrigo",
        album: "GUTS",
        albumArtist: "Olivia Rodrigo",
        trackNumber: 1,
        year: 2023,
        genres: ["Pop"],
      },
      contentRating: "explicit",
      contentRatingSource: "tag",
    });

    const cleanCounterpart = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "artist-b/vampire-clean.opus",
      contentHash: "hash-vamp-clean",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 219,
      sizeBytes: 2_200_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Vampire (Clean)",
        artist: "Olivia Rodrigo",
        album: "GUTS (Clean)",
        albumArtist: "Olivia Rodrigo",
        trackNumber: 1,
        year: 2023,
        genres: ["Pop"],
      },
      contentRating: "clean",
      contentRatingSource: "tag",
    });

    // Review drawer suggests owned clean counterpart before linking
    const reviewBefore = db.cleanVariants.listExplicitTracksForReview({ filter: "needs_clean" });
    const vampireReview = reviewBefore.find((item) => item.track.id === explicitWithVariant.id);
    expect(vampireReview?.suggestedCleanTrack?.id).toBe(cleanCounterpart.id);

    // Link CleanVariant
    const linked = db.cleanVariants.setVariant(explicitWithVariant.id, {
      kind: "linked_track",
      linkedTrackId: cleanCounterpart.id,
    });
    expect(linked.kind).toBe("linked_track");
    expect(db.tracks.getById(explicitWithVariant.id)?.cleanVariantKind).toBe("linked_track");

    // FamilyMode OFF shows all 3 tracks
    expect(db.tracks.list({ familyMode: false }).totalCount).toBe(3);

    // FamilyMode ON hides explicitUncleaned, keeps explicitWithVariant + cleanCounterpart
    const familyTracks = db.tracks.list({ familyMode: true });
    expect(familyTracks.items.map((t) => t.id).sort()).toEqual(
      [cleanCounterpart.id, explicitWithVariant.id].sort(),
    );

    // Browse & Search exclude Explicit Artist / Explicit Album when familyMode is ON
    const familyAlbums = db.browse.listAlbums({ familyMode: true });
    expect(familyAlbums.items.some((a) => a.album === "Explicit Album")).toBe(false);
    expect(familyAlbums.items.some((a) => a.album === "GUTS")).toBe(true);

    const familyArtists = db.browse.listArtists({ familyMode: true });
    expect(familyArtists.items.some((a) => a.artist === "Explicit Artist")).toBe(false);
    expect(familyArtists.items.some((a) => a.artist === "Olivia Rodrigo")).toBe(true);

    const familySearch = db.search.search({ query: "Explicit", familyMode: true });
    expect(familySearch.tracks).toHaveLength(0);
    expect(familySearch.albums).toHaveLength(0);

    // Status counts reflect 2 explicit (1 cleaned, 1 uncleaned)
    const status = db.cleanVariants.getStatus(true);
    expect(status.explicitTrackCount).toBe(2);
    expect(status.cleanedTrackCount).toBe(1);
    expect(status.uncleanedExplicitTrackCount).toBe(1);
    expect(status.linkedVariantCount).toBe(1);
    expect(status.generatedVariantCount).toBe(0);

    // Reject linking an explicit Track as a CleanVariant
    expect(() =>
      db.cleanVariants.setVariant(explicitWithVariant.id, {
        kind: "linked_track",
        linkedTrackId: explicitUncleaned.id,
      }),
    ).toThrow(/explicit/i);

    // If a linked clean counterpart later goes missing on disk, FamilyMode immediately treats the
    // explicit Track as un-cleaned (hidden from queries, cleanVariantKind=null, status counts updated).
    db.tracks.setMissing(cleanCounterpart.id, true);
    expect(db.tracks.getById(explicitWithVariant.id)?.cleanVariantKind).toBeNull();
    expect(db.tracks.list({ familyMode: true }).items).toEqual([]);
    const statusAfterMissing = db.cleanVariants.getStatus(true);
    expect(statusAfterMissing.cleanedTrackCount).toBe(0);
    expect(statusAfterMissing.linkedVariantCount).toBe(0);
    expect(statusAfterMissing.uncleanedExplicitTrackCount).toBe(2);
    expect(
      db.cleanVariants
        .listExplicitTracksForReview({ filter: "needs_clean" })
        .map((item) => item.track.id),
    ).toContain(explicitWithVariant.id);

    // Unlink variant and verify cleanVariantKind resets to null
    expect(db.cleanVariants.deleteByTrackId(explicitWithVariant.id)).toBe(true);
    expect(db.tracks.getById(explicitWithVariant.id)?.cleanVariantKind).toBeNull();
    expect(explicitUncleaned.contentRating).toBe("explicit");
  });

  it("scans cached lyrics for profanity while strictly preserving manual ratings", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });

    const unknownProfane = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "a.opus",
      contentHash: "h1",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 180,
      sizeBytes: 1000,
      mtimeMs: 1,
      metadata: {
        title: "Track A",
        artist: "Artist",
        album: "Album",
        albumArtist: "Artist",
        trackNumber: 1,
        year: 2024,
        genres: [],
      },
    });
    const unknownClean = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "b.opus",
      contentHash: "h2",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 180,
      sizeBytes: 1000,
      mtimeMs: 1,
      metadata: {
        title: "Track B",
        artist: "Artist",
        album: "Album",
        albumArtist: "Artist",
        trackNumber: 2,
        year: 2024,
        genres: [],
      },
    });
    const manualClean = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "c.opus",
      contentHash: "h3",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 180,
      sizeBytes: 1000,
      mtimeMs: 1,
      metadata: {
        title: "Track C",
        artist: "Artist",
        album: "Album",
        albumArtist: "Artist",
        trackNumber: 3,
        year: 2024,
        genres: [],
      },
    });
    db.tracks.setContentRating(manualClean.id, "clean", "manual");

    db.lyrics.upsert({
      trackId: unknownProfane.id,
      status: "found",
      source: "lrclib",
      plainLyrics: "We don't give a fuck tonight",
      syncedLrc: "[00:05.00]We don't give a fuck tonight",
    });
    db.lyrics.upsert({
      trackId: unknownClean.id,
      status: "found",
      source: "lrclib",
      plainLyrics: "Classic bass line across the grass",
      syncedLrc: null,
    });
    db.lyrics.upsert({
      trackId: manualClean.id,
      status: "found",
      source: "lrclib",
      plainLyrics: "This manual track says shit in lyrics",
      syncedLrc: null,
    });

    const scanResult = db.cleanVariants.scanCachedLyricsForExplicit();
    expect(scanResult).toEqual({
      scannedCount: 2,
      markedExplicitCount: 1,
      markedCleanCount: 1,
      skippedManualCount: 1,
    });

    expect(db.tracks.getById(unknownProfane.id)?.contentRating).toBe("explicit");
    expect(db.tracks.getById(unknownProfane.id)?.contentRatingSource).toBe("lyrics");
    expect(db.tracks.getById(unknownClean.id)?.contentRating).toBe("clean");
    expect(db.tracks.getById(unknownClean.id)?.contentRatingSource).toBe("lyrics");
    expect(db.tracks.getById(manualClean.id)?.contentRating).toBe("clean");
    expect(db.tracks.getById(manualClean.id)?.contentRatingSource).toBe("manual");
  });

  it("scopes suggestedCleanTrack preference and playCount strictly to the requesting Profile", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });
    const brother = db.profiles.create({ name: "Brother", avatarColor: "emerald" });

    const explicitTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "artist/song-explicit.opus",
      contentHash: "h-exp-iso",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 2000,
      mtimeMs: 1,
      metadata: {
        title: "Firestorm",
        artist: "Nova",
        album: "Sparks",
        albumArtist: "Nova",
        trackNumber: 1,
        year: 2025,
        genres: ["Pop"],
      },
      contentRating: "explicit",
      contentRatingSource: "tag",
    });

    const cleanTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "artist/song-clean.opus",
      contentHash: "h-clean-iso",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 2000,
      mtimeMs: 2,
      metadata: {
        title: "Firestorm (Clean)",
        artist: "Nova",
        album: "Sparks (Clean)",
        albumArtist: "Nova",
        trackNumber: 1,
        year: 2025,
        genres: ["Pop"],
      },
      contentRating: "clean",
      contentRatingSource: "tag",
    });

    // Default profile likes & plays the clean counterpart, while Brother has neutral preference & 0 plays.
    db.tracks.setPreference(cleanTrack.id, "liked");
    db.tracks.incrementPlayCount(cleanTrack.id);

    const gavinReview = db.cleanVariants.listExplicitTracksForReview({ filter: "needs_clean" });
    const gavinSuggestion = gavinReview.find(
      (item) => item.track.id === explicitTrack.id,
    )?.suggestedCleanTrack;
    expect(gavinSuggestion?.preference).toBe("liked");
    expect(gavinSuggestion?.playCount).toBe(1);

    const brotherReview = db.cleanVariants.listExplicitTracksForReview({
      filter: "needs_clean",
      profileId: brother.id,
    });
    const brotherSuggestion = brotherReview.find(
      (item) => item.track.id === explicitTrack.id,
    )?.suggestedCleanTrack;
    expect(brotherSuggestion?.id).toBe(cleanTrack.id);
    expect(brotherSuggestion?.preference).toBe("neutral");
    expect(brotherSuggestion?.playCount).toBe(0);
  });
});
