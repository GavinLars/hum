import { afterEach, describe, expect, it } from "vitest";
import { type HumDatabase, openHumDatabase } from "./index.js";

const openDatabases: HumDatabase[] = [];

function openTestDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDatabases.push(db);
  return db;
}

afterEach(() => {
  while (openDatabases.length > 0) {
    openDatabases.pop()?.close();
  }
});

describe("MetadataEnrichmentRepository", () => {
  it("lists unique (primaryArtist, album) pairs collapsing featured artists and excluding missing or incomplete tracks", () => {
    const db = openTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "acdc/01-hells-bells.mp3",
      contentHash: "hash-1",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 312,
      sizeBytes: 1000,
      mtimeMs: 100,
      metadata: {
        title: "Hells Bells",
        artist: "AC/DC",
        album: "Back In Black",
        albumArtist: "AC/DC",
        trackNumber: 1,
        year: 2020,
        genres: ["Music"],
      },
    });
    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "acdc/02-back-in-black.mp3",
      contentHash: "hash-2",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 255,
      sizeBytes: 1000,
      mtimeMs: 100,
      metadata: {
        title: "Back In Black",
        artist: "AC/DC feat. Guest",
        album: "back in black",
        albumArtist: null,
        trackNumber: 2,
        year: 2021,
        genres: [],
      },
    });
    // Missing track should be excluded by default.
    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "missing/track.mp3",
      contentHash: "hash-3",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 180,
      sizeBytes: 1000,
      mtimeMs: 100,
      missing: true,
      metadata: {
        title: "Gone",
        artist: "Ghost Band",
        album: "Lost Album",
        albumArtist: "Ghost Band",
        trackNumber: 1,
        year: 2020,
        genres: ["Music"],
      },
    });
    // Track without album should be excluded.
    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "singles/no-album.mp3",
      contentHash: "hash-4",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 180,
      sizeBytes: 1000,
      mtimeMs: 100,
      metadata: {
        title: "Loose Single",
        artist: "Solo Artist",
        album: null,
        albumArtist: null,
        trackNumber: null,
        year: 2022,
        genres: [],
      },
    });

    const targets = db.metadataEnrichment.listAlbumTargets();
    expect(targets).toHaveLength(1);
    expect(targets[0]).toEqual({
      primaryArtist: "AC/DC",
      album: "Back In Black",
      trackCount: 2,
      sampleTrackTitle: "Back In Black",
      missingTrackNumberCount: 0,
    });
  });

  it("filters to only un-enriched/missed albums when onlyUnenriched=true without returning already enriched albums", () => {
    const db = openTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    // Already enriched: has year + real genre.
    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "enriched/01.mp3",
      contentHash: "hash-enriched-1",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 200,
      sizeBytes: 1000,
      mtimeMs: 100,
      metadata: {
        title: "Back In Black",
        artist: "AC/DC",
        album: "Back In Black",
        albumArtist: "AC/DC",
        trackNumber: 1,
        year: 1980,
        genres: ["Hard Rock"],
      },
    });

    // Missed: has only generic "Music" genre.
    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "missed-genre/01.mp3",
      contentHash: "hash-missed-genre",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 210,
      sizeBytes: 1000,
      mtimeMs: 100,
      metadata: {
        title: "Dirt",
        artist: "Alice In Chains",
        album: "Dirt",
        albumArtist: "Alice In Chains",
        trackNumber: 1,
        year: 2017,
        genres: ["Music"],
      },
    });

    // Missed: has real genre but missing year.
    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "missed-year/01.mp3",
      contentHash: "hash-missed-year",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 190,
      sizeBytes: 1000,
      mtimeMs: 100,
      metadata: {
        title: "Paranoid",
        artist: "Black Sabbath",
        album: "Paranoid",
        albumArtist: "Black Sabbath",
        trackNumber: 1,
        year: null,
        genres: ["Metal"],
      },
    });

    // Partially enriched album (1 enriched track + 1 empty-genre track) -> still included with full trackCount=2.
    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "partial/01.mp3",
      contentHash: "hash-partial-1",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 200,
      sizeBytes: 1000,
      mtimeMs: 100,
      metadata: {
        title: "Track One",
        artist: "Coldplay",
        album: "Parachutes",
        albumArtist: "Coldplay",
        trackNumber: 1,
        year: 2000,
        genres: ["Alternative"],
      },
    });
    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "partial/02.mp3",
      contentHash: "hash-partial-2",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 205,
      sizeBytes: 1000,
      mtimeMs: 100,
      metadata: {
        title: "Track Two",
        artist: "Coldplay",
        album: "Parachutes",
        albumArtist: "Coldplay",
        trackNumber: 2,
        year: 2000,
        genres: [],
      },
    });

    const allTargets = db.metadataEnrichment.listAlbumTargets();
    expect(allTargets).toHaveLength(4);

    const missedTargets = db.metadataEnrichment.listAlbumTargets({ onlyUnenriched: true });
    expect(missedTargets).toEqual([
      {
        primaryArtist: "Alice In Chains",
        album: "Dirt",
        trackCount: 1,
        sampleTrackTitle: "Dirt",
        missingTrackNumberCount: 0,
      },
      {
        primaryArtist: "Black Sabbath",
        album: "Paranoid",
        trackCount: 1,
        sampleTrackTitle: "Paranoid",
        missingTrackNumberCount: 0,
      },
      {
        primaryArtist: "Coldplay",
        album: "Parachutes",
        trackCount: 2,
        sampleTrackTitle: "Track One",
        missingTrackNumberCount: 0,
      },
    ]);
  });

  it("updates year and replaces only generic/empty genres unless overwrite is true, preserving tags and preference", () => {
    const db = openTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    const genericTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "gnr/01-welcome.mp3",
      contentHash: "hash-1",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 273,
      sizeBytes: 1000,
      mtimeMs: 100,
      preference: "liked",
      tags: ["gym"],
      metadata: {
        title: "Welcome to the Jungle",
        artist: "Guns N' Roses",
        album: "Appetite For Destruction",
        albumArtist: "Guns N' Roses",
        trackNumber: 1,
        year: 2022,
        genres: ["Music"],
      },
    });

    const customGenreTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "gnr/02-sweet-child.mp3",
      contentHash: "hash-2",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 356,
      sizeBytes: 1000,
      mtimeMs: 100,
      metadata: {
        title: "Sweet Child O' Mine",
        artist: "Guns N' Roses",
        album: "Appetite For Destruction",
        albumArtist: "Guns N' Roses",
        trackNumber: 2,
        year: 2022,
        genres: ["Classic Workout Rock"],
      },
    });

    const firstPass = db.metadataEnrichment.applyAlbumEnrichment({
      primaryArtist: "Guns N' Roses",
      album: "Appetite For Destruction",
      year: 1987,
      genres: ["Hard Rock", "Rock"],
      overwrite: false,
    });

    expect(firstPass).toEqual({ matchedTracks: 2, updatedTracks: 2 });

    const reloadedGeneric = db.tracks.getById(genericTrack.id);
    expect(reloadedGeneric?.metadata.year).toBe(1987);
    expect(reloadedGeneric?.metadata.genres).toEqual(["Hard Rock", "Rock"]);
    expect(reloadedGeneric?.preference).toBe("liked");
    expect(reloadedGeneric?.tags).toEqual(["gym"]);

    const reloadedCustom = db.tracks.getById(customGenreTrack.id);
    expect(reloadedCustom?.metadata.year).toBe(1987);
    // User-customized genre preserved when overwrite: false.
    expect(reloadedCustom?.metadata.genres).toEqual(["Classic Workout Rock"]);

    // Idempotent second pass with overwrite: false updates 0 tracks.
    const secondPass = db.metadataEnrichment.applyAlbumEnrichment({
      primaryArtist: "Guns N' Roses",
      album: "Appetite For Destruction",
      year: 1987,
      genres: ["Hard Rock", "Rock"],
      overwrite: false,
    });
    expect(secondPass).toEqual({ matchedTracks: 2, updatedTracks: 0 });

    // Third pass with overwrite: true replaces the custom genre too.
    const overwritePass = db.metadataEnrichment.applyAlbumEnrichment({
      primaryArtist: "Guns N' Roses",
      album: "Appetite For Destruction",
      year: 1987,
      genres: ["Hard Rock", "Rock"],
      overwrite: true,
    });
    expect(overwritePass).toEqual({ matchedTracks: 2, updatedTracks: 1 });
    expect(db.tracks.getById(customGenreTrack.id)?.metadata.genres).toEqual(["Hard Rock", "Rock"]);
    db.verifyFtsIntegrity();
  });

  it("backfills missing trackNumber non-destructively from trackPositions while preserving existing trackNumbers", () => {
    const db = openTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    const missingTn1 = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "acdc/hells-bells.opus",
      contentHash: "hash-tn-1",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 312,
      sizeBytes: 1000,
      mtimeMs: 100,
      metadata: {
        title: "Hells Bells (Remastered)",
        artist: "AC/DC",
        album: "Back In Black",
        albumArtist: "AC/DC",
        trackNumber: null,
        year: 1980,
        genres: ["Hard Rock"],
      },
    });

    const existingTn = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "acdc/back-in-black.opus",
      contentHash: "hash-tn-2",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 255,
      sizeBytes: 1000,
      mtimeMs: 100,
      metadata: {
        title: "Back In Black",
        artist: "AC/DC",
        album: "Back In Black",
        albumArtist: "AC/DC",
        trackNumber: 99,
        year: 1980,
        genres: ["Hard Rock"],
      },
    });

    const targets = db.metadataEnrichment.listAlbumTargets({ onlyUnenriched: true });
    expect(targets).toEqual([
      {
        primaryArtist: "AC/DC",
        album: "Back In Black",
        trackCount: 2,
        sampleTrackTitle: "Back In Black",
        missingTrackNumberCount: 1,
      },
    ]);

    const result = db.metadataEnrichment.applyAlbumEnrichment({
      primaryArtist: "AC/DC",
      album: "Back In Black",
      year: 1980,
      genres: ["Hard Rock"],
      overwrite: false,
      trackPositions: [
        { title: "Hells Bells", trackNumber: 1 },
        { title: "Back in Black", trackNumber: 6 },
      ],
    });

    expect(result).toEqual({ matchedTracks: 2, updatedTracks: 1 });
    expect(db.tracks.getById(missingTn1.id)?.metadata.trackNumber).toBe(1);
    // Existing non-null trackNumber must never be overwritten.
    expect(db.tracks.getById(existingTn.id)?.metadata.trackNumber).toBe(99);
    // Once all tracks have year, genre, and trackNumber, album is no longer unenriched.
    expect(db.metadataEnrichment.listAlbumTargets({ onlyUnenriched: true })).toEqual([]);
  });
});
