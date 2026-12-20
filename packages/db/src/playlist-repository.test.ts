import { afterEach, describe, expect, it } from "vitest";
import { type HumDatabase, HumDatabaseError, openHumDatabase } from "./index.js";

const openDatabases: HumDatabase[] = [];

function openTestDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDatabases.push(db);
  return db;
}

const HASH_1 = "1".repeat(64);
const HASH_2 = "2".repeat(64);
const HASH_3 = "3".repeat(64);
const HASH_4 = "4".repeat(64);
const HASH_5 = "5".repeat(64);
const CUSTOM_COVER_HASH = "f".repeat(64);

function seedTrack(
  db: HumDatabase,
  libraryRootId: string,
  index: number,
  options: {
    readonly durationSeconds?: number;
    readonly artworkHash?: string | null;
    readonly genres?: readonly string[];
    readonly tags?: readonly string[];
  } = {},
) {
  return db.tracks.upsertTrack({
    id: `trk-${index}`,
    libraryRootId,
    relativePath: `artist-${index}/album-${index}/0${index}-track.opus`,
    contentHash: `sha256:track-${index}`,
    artworkHash: options.artworkHash ?? null,
    codec: "opus",
    bitrateKbps: 160,
    durationSeconds: options.durationSeconds ?? 180,
    sizeBytes: 3_000_000,
    mtimeMs: 1_700_000_000_000 + index,
    metadata: {
      title: `Track ${index}`,
      artist: `Artist ${index}`,
      album: `Album ${index}`,
      albumArtist: `Artist ${index}`,
      trackNumber: index,
      year: 2025,
      genres: options.genres ?? ["electronic"],
    },
    tags: options.tags ?? [],
  });
}

afterEach(() => {
  while (openDatabases.length > 0) {
    openDatabases.pop()?.close();
  }
});

describe("@hum/db PlaylistRepository", () => {
  it("creates, updates, lists, and deletes manual Playlists with cover invariant enforcement", () => {
    const db = openTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });
    const t1 = seedTrack(db, root.id, 1, {
      durationSeconds: 200,
      artworkHash: HASH_1,
      genres: ["ambient", "electronic"],
      tags: ["late-night"],
    });
    const t2 = seedTrack(db, root.id, 2, {
      durationSeconds: 150.5,
      artworkHash: HASH_2,
    });

    // Empty playlist defaults to mosaic
    const empty = db.playlists.create({ name: "Empty Shelf" });
    expect(empty.name).toBe("Empty Shelf");
    expect(empty.description).toBe("");
    expect(empty.coverStyle).toBe("mosaic");
    expect(empty.coverPreset).toBeNull();
    expect(empty.coverImageHash).toBeNull();
    expect(empty.trackCount).toBe(0);
    expect(empty.totalDurationSeconds).toBe(0);
    expect(empty.mosaicArtworkHashes).toEqual([]);

    // Seeded playlist deduplicates initial trackIds in first-occurrence order
    const seeded = db.playlists.create({
      name: "Night Drive",
      description: "Highway synths",
      coverStyle: "gradient",
      coverPreset: "midnight",
      trackIds: [t1.id, t2.id, t1.id],
    });
    expect(seeded.coverStyle).toBe("gradient");
    expect(seeded.coverPreset).toBe("midnight");
    expect(seeded.trackCount).toBe(2);
    expect(seeded.totalDurationSeconds).toBeCloseTo(350.5);
    expect(seeded.mosaicArtworkHashes).toEqual([HASH_1, HASH_2]);

    // getById returns hydrated tracks (with genres & tags) in exact order
    const detail = db.playlists.getById(seeded.id);
    expect(detail).not.toBeNull();
    expect(detail?.items.map((t) => t.id)).toEqual([t1.id, t2.id]);
    expect(detail?.items[0]?.metadata.genres).toEqual(["ambient", "electronic"]);
    expect(detail?.items[0]?.tags).toEqual(["late-night"]);

    // Rejects creating with unknown trackId atomically (no orphan playlist row created)
    expect(() =>
      db.playlists.create({
        name: "Orphan Attempt",
        trackIds: [t1.id, "trk-does-not-exist"],
      }),
    ).toThrowError(HumDatabaseError);
    expect(db.playlists.list().map((p) => p.name)).not.toContain("Orphan Attempt");

    // Update rename, description, and cover styles
    expect(() => db.playlists.update(empty.id, { coverStyle: "gradient" })).toThrowError(
      HumDatabaseError,
    );
    expect(() => db.playlists.update(empty.id, { coverStyle: "custom" })).toThrowError(
      HumDatabaseError,
    );

    const updated = db.playlists.update(empty.id, {
      name: "Sunset Acoustics",
      description: "Golden hour picks",
      coverStyle: "gradient",
      coverPreset: "sunset",
    });
    expect(updated?.name).toBe("Sunset Acoustics");
    expect(updated?.description).toBe("Golden hour picks");
    expect(updated?.coverStyle).toBe("gradient");
    expect(updated?.coverPreset).toBe("sunset");

    // Custom cover upload hash enables switching between mosaic and custom cleanly
    const withCustomCover = db.playlists.setCoverImageHash(empty.id, CUSTOM_COVER_HASH);
    expect(withCustomCover?.coverStyle).toBe("custom");
    expect(withCustomCover?.coverImageHash).toBe(CUSTOM_COVER_HASH);

    const backToMosaic = db.playlists.update(empty.id, { coverStyle: "mosaic" });
    expect(backToMosaic?.coverStyle).toBe("mosaic");
    expect(backToMosaic?.coverImageHash).toBe(CUSTOM_COVER_HASH);

    const backToCustom = db.playlists.update(empty.id, { coverStyle: "custom" });
    expect(backToCustom?.coverStyle).toBe("custom");

    // Delete cascades to playlist_tracks
    expect(db.playlists.delete(seeded.id)).toBe(true);
    expect(db.playlists.delete(seeded.id)).toBe(false);
    expect(db.playlists.getById(seeded.id)).toBeNull();
    const orphanedJoinRows = db.queryClient
      .prepare("SELECT playlist_id FROM playlist_tracks WHERE playlist_id = ?")
      .all(seeded.id);
    expect(orphanedJoinRows).toEqual([]);
  });

  it("enforces duplicate-free idempotent track addition and atomic rollback on unknown tracks", () => {
    const db = openTestDb();
    const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });
    const t1 = seedTrack(db, root.id, 1, { durationSeconds: 100, artworkHash: HASH_1 });
    const t2 = seedTrack(db, root.id, 2, { durationSeconds: 120, artworkHash: HASH_2 });
    const t3 = seedTrack(db, root.id, 3, { durationSeconds: 140, artworkHash: HASH_3 });

    const playlist = db.playlists.create({ name: "Gym Rotation" });

    // First batch with intra-batch duplicate
    const firstAdd = db.playlists.addTracks(playlist.id, [t1.id, t2.id, t1.id]);
    expect(firstAdd).not.toBeNull();
    expect(firstAdd?.addedCount).toBe(2);
    expect(firstAdd?.skippedDuplicateIds).toEqual([t1.id]);
    expect(firstAdd?.playlist.trackCount).toBe(2);
    expect(firstAdd?.playlist.totalDurationSeconds).toBe(220);

    // Second batch overlaps existing tracks + adds one new track
    const secondAdd = db.playlists.addTracks(playlist.id, [t2.id, t3.id, t1.id, t3.id]);
    expect(secondAdd?.addedCount).toBe(1);
    expect(secondAdd?.skippedDuplicateIds).toEqual([t2.id, t1.id, t3.id]);
    expect(secondAdd?.playlist.trackCount).toBe(3);

    // Third batch with only duplicates is completely idempotent
    const thirdAdd = db.playlists.addTracks(playlist.id, [t1.id, t2.id, t3.id]);
    expect(thirdAdd?.addedCount).toBe(0);
    expect(thirdAdd?.skippedDuplicateIds).toEqual([t1.id, t2.id, t3.id]);

    // Missing track ID rolls back cleanly without inserting partial rows
    const t4 = seedTrack(db, root.id, 4);
    expect(() => db.playlists.addTracks(playlist.id, [t4.id, "trk-missing"])).toThrowError(
      HumDatabaseError,
    );
    expect(db.playlists.getById(playlist.id)?.items.map((t) => t.id)).toEqual([
      t1.id,
      t2.id,
      t3.id,
    ]);

    // Non-existent playlist returns null
    expect(db.playlists.addTracks("pl-missing", [t1.id])).toBeNull();
  });

  it("removes tracks with integer position compaction, supports atomic reorder, and selects up to 4 distinct mosaic artwork hashes", () => {
    const db = openTestDb();
    const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });

    const t1 = seedTrack(db, root.id, 1, { artworkHash: HASH_1 });
    const t2 = seedTrack(db, root.id, 2, { artworkHash: HASH_1 }); // same cover as t1
    const t3 = seedTrack(db, root.id, 3, { artworkHash: null }); // missing cover
    const t4 = seedTrack(db, root.id, 4, { artworkHash: HASH_2 });
    const t5 = seedTrack(db, root.id, 5, { artworkHash: HASH_3 });
    const t6 = seedTrack(db, root.id, 6, { artworkHash: HASH_4 });
    const t7 = seedTrack(db, root.id, 7, { artworkHash: HASH_5 });

    const playlist = db.playlists.create({
      name: "Mosaic Selection",
      trackIds: [t1.id, t2.id, t3.id, t4.id, t5.id, t6.id, t7.id],
    });

    // First 4 distinct non-null artwork hashes in position order
    expect(playlist.mosaicArtworkHashes).toEqual([HASH_1, HASH_2, HASH_3, HASH_4]);
    expect(db.playlists.list()[0]?.mosaicArtworkHashes).toEqual([HASH_1, HASH_2, HASH_3, HASH_4]);

    // Remove middle track (t4) -> positions compact strictly to 0..5, and HASH_5 promotes into mosaic
    const removeRes = db.playlists.removeTrack(playlist.id, t4.id);
    expect(removeRes.status).toBe("removed");
    if (removeRes.status === "removed") {
      expect(removeRes.playlist.trackCount).toBe(6);
      expect(removeRes.playlist.mosaicArtworkHashes).toEqual([HASH_1, HASH_3, HASH_4, HASH_5]);
    }

    const compactedRows = db.queryClient
      .prepare(
        "SELECT track_id, position FROM playlist_tracks WHERE playlist_id = ? ORDER BY position ASC",
      )
      .all(playlist.id);
    expect(compactedRows).toEqual([
      { track_id: t1.id, position: 0 },
      { track_id: t2.id, position: 1 },
      { track_id: t3.id, position: 2 },
      { track_id: t5.id, position: 3 },
      { track_id: t6.id, position: 4 },
      { track_id: t7.id, position: 5 },
    ]);

    // Discriminated not-found results for removeTrack
    expect(db.playlists.removeTrack(playlist.id, t4.id)).toEqual({ status: "track_not_found" });
    expect(db.playlists.removeTrack("pl-missing", t1.id)).toEqual({
      status: "playlist_not_found",
    });

    // Atomic reorder: move t7 (HASH_5) to index 0 -> updates order & mosaic cover order
    const reordered = db.playlists.reorderTracks(playlist.id, [
      t7.id,
      t6.id,
      t5.id,
      t3.id,
      t2.id,
      t1.id,
    ]);
    expect(reordered?.items.map((t) => t.id)).toEqual([t7.id, t6.id, t5.id, t3.id, t2.id, t1.id]);
    expect(reordered?.playlist.mosaicArtworkHashes).toEqual([HASH_5, HASH_4, HASH_3, HASH_1]);
    expect(db.playlists.list()[0]?.mosaicArtworkHashes).toEqual([HASH_5, HASH_4, HASH_3, HASH_1]);

    // Invalid permutations are rejected atomically without mutating positions
    expect(() => db.playlists.reorderTracks(playlist.id, [t7.id, t6.id])).toThrowError(
      HumDatabaseError,
    );
    expect(() =>
      db.playlists.reorderTracks(playlist.id, [t7.id, t6.id, t5.id, t3.id, t2.id, t4.id]),
    ).toThrowError(HumDatabaseError);
    expect(() =>
      db.playlists.reorderTracks(playlist.id, [t7.id, t7.id, t5.id, t3.id, t2.id, t1.id]),
    ).toThrowError(HumDatabaseError);
    expect(db.playlists.getById(playlist.id)?.items.map((t) => t.id)).toEqual([
      t7.id,
      t6.id,
      t5.id,
      t3.id,
      t2.id,
      t1.id,
    ]);
    expect(db.playlists.reorderTracks("pl-missing", [])).toBeNull();
  });

  it("cascades cleanly when underlying Tracks are deleted via LibraryRoot deletion", () => {
    const db = openTestDb();
    const rootA = db.libraryRoots.create({ name: "Root A", path: "/a", kind: "watched" });
    const rootB = db.libraryRoots.create({ name: "Root B", path: "/b", kind: "watched" });
    const tA = seedTrack(db, rootA.id, 1, { durationSeconds: 100, artworkHash: HASH_1 });
    const tB = seedTrack(db, rootB.id, 2, { durationSeconds: 200, artworkHash: HASH_2 });

    const playlist = db.playlists.create({
      name: "Cross Root",
      trackIds: [tA.id, tB.id],
    });
    expect(playlist.trackCount).toBe(2);

    db.libraryRoots.delete(rootA.id);

    const detail = db.playlists.getById(playlist.id);
    expect(detail?.playlist.trackCount).toBe(1);
    expect(detail?.playlist.totalDurationSeconds).toBe(200);
    expect(detail?.playlist.mosaicArtworkHashes).toEqual([HASH_2]);
    expect(detail?.items.map((t) => t.id)).toEqual([tB.id]);
  });
});
