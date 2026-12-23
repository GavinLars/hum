import { afterEach, describe, expect, it } from "vitest";
import { type HumDatabase, openHumDatabase } from "./database.js";
import { HumDatabaseError } from "./errors.js";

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

describe("MetadataCleanupRepository", () => {
  it("computes plans, applies multi-category fixes transactionally, and restores exact state on Undo", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    const t1 = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "a/1.opus",
      contentHash: "h1",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 1000,
      mtimeMs: 1,
      metadata: {
        title: "Track One",
        artist: "Black Eyed Peas",
        album: "Elephunk",
        albumArtist: "Black Eyed Peas",
        trackNumber: 1,
        year: 2003,
        genres: ["Pop"],
      },
    });
    const t2 = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "a/2.opus",
      contentHash: "h2",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 1000,
      mtimeMs: 1,
      metadata: {
        title: "Track Two",
        artist: "Black Eyed Peas",
        album: "Elephunk",
        albumArtist: "Black Eyed Peas",
        trackNumber: 2,
        year: 2003,
        genres: ["Pop"],
      },
    });
    const t3 = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "a/3.opus",
      contentHash: "h3",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 1000,
      mtimeMs: 1,
      metadata: {
        title: "Track Three",
        artist: "Black Eyed Peas",
        album: "Elephunk",
        albumArtist: "Black Eyed Peas",
        trackNumber: 3,
        year: 2003,
        genres: ["Pop"],
      },
    });
    const t4 = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "a/4.opus",
      contentHash: "h4",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 1000,
      mtimeMs: 1,
      metadata: {
        title: "The Black Eyed Peas - Where Is The Love (Official Video)",
        artist: "The Black Eyed Peas",
        album: "Elephunk",
        albumArtist: "The Black Eyed Peas",
        trackNumber: 4,
        year: null,
        genres: ["Pop"],
      },
    });

    const plan = db.metadataCleanup.getPlan();
    expect(plan.totalTrackCount).toBe(4);
    expect(plan.artistAliases).toHaveLength(1);
    expect(plan.titleCleanup).toHaveLength(1);
    expect(plan.yearNormalization).toHaveLength(1);

    const allItemIds = [
      ...plan.artistAliases.map((i) => i.id),
      ...plan.titleCleanup.map((i) => i.id),
      ...plan.yearNormalization.map((i) => i.id),
    ];

    const applyResult = db.metadataCleanup.applyCleanup({ itemIds: allItemIds });
    expect(applyResult.appliedItemCount).toBe(3);
    expect(applyResult.updatedTrackCount).toBe(1);
    expect(applyResult.batch).not.toBeNull();

    const updatedT4 = db.tracks.getById(t4.id);
    expect(updatedT4?.metadata.artist).toBe("Black Eyed Peas");
    expect(updatedT4?.metadata.albumArtist).toBe("Black Eyed Peas");
    expect(updatedT4?.metadata.title).toBe("Where Is The Love");
    expect(updatedT4?.metadata.year).toBe(2003);

    // Unchanged tracks remain untouched
    expect(db.tracks.getById(t1.id)?.metadata.title).toBe("Track One");
    expect(db.tracks.getById(t2.id)?.metadata.title).toBe("Track Two");
    expect(db.tracks.getById(t3.id)?.metadata.title).toBe("Track Three");

    // Re-running plan shows zero remaining issues
    const cleanPlan = db.metadataCleanup.getPlan();
    expect(cleanPlan.totalItemCount).toBe(0);

    // FTS5 index stays healthy after batch update
    db.verifyFtsIntegrity();

    // History lists the batch
    const history = db.metadataCleanup.listHistory();
    expect(history).toHaveLength(1);
    expect(history[0]?.id).toBe(applyResult.batch?.id);
    expect(history[0]?.affectedTrackCount).toBe(1);

    // Undo restores exact prior TrackMetadata across all fields
    const batchId = applyResult.batch?.id ?? "";
    const undoResult = db.metadataCleanup.undoBatch(batchId);
    expect(undoResult.batchId).toBe(batchId);
    expect(undoResult.restoredTrackCount).toBe(1);

    const restoredT4 = db.tracks.getById(t4.id);
    expect(restoredT4?.metadata.artist).toBe("The Black Eyed Peas");
    expect(restoredT4?.metadata.albumArtist).toBe("The Black Eyed Peas");
    expect(restoredT4?.metadata.title).toBe(
      "The Black Eyed Peas - Where Is The Love (Official Video)",
    );
    expect(restoredT4?.metadata.year).toBeNull();

    db.verifyFtsIntegrity();
    expect(db.metadataCleanup.listHistory()).toHaveLength(0);

    // Double-undoing the same batch throws NOT_FOUND
    expect(() => db.metadataCleanup.undoBatch(batchId)).toThrowError(HumDatabaseError);
  });

  it("supports custom manual artist merges with full undo", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    const t1 = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "b/1.opus",
      contentHash: "hb1",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 180,
      sizeBytes: 900,
      mtimeMs: 1,
      metadata: {
        title: "Stronger",
        artist: "Ye",
        album: "Graduation",
        albumArtist: "Ye",
        trackNumber: 1,
        year: 2007,
        genres: ["Hip-Hop"],
      },
    });

    const res = db.metadataCleanup.applyCleanup({
      customArtistMerge: { sourceArtist: "Ye", targetArtist: "Kanye West" },
    });
    expect(res.updatedTrackCount).toBe(1);
    expect(res.batch).not.toBeNull();
    expect(db.tracks.getById(t1.id)?.metadata.artist).toBe("Kanye West");
    expect(db.tracks.getById(t1.id)?.metadata.albumArtist).toBe("Kanye West");

    const undoRes = db.metadataCleanup.undoBatch(res.batch?.id ?? "");
    expect(undoRes.restoredTrackCount).toBe(1);
    expect(db.tracks.getById(t1.id)?.metadata.artist).toBe("Ye");
    expect(db.tracks.getById(t1.id)?.metadata.albumArtist).toBe("Ye");
  });

  it("restores only fields modified by the undone batch so later batches and manual edits are never clobbered", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    const track = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "c/1.opus",
      contentHash: "hc1",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 1000,
      mtimeMs: 1,
      metadata: {
        title: "Ye - Stronger (Official Video)",
        artist: "Ye",
        album: "Graduation",
        albumArtist: "Ye",
        trackNumber: 1,
        year: 2007,
        genres: ["Hip-Hop"],
      },
    });

    // Batch 1: custom artist merge (only modifies artist + albumArtist)
    const batch1 = db.metadataCleanup.applyCleanup({
      customArtistMerge: { sourceArtist: "Ye", targetArtist: "Kanye West" },
    });
    expect(batch1.batch).not.toBeNull();

    // Batch 2: title cleanup (only modifies title)
    const planAfterBatch1 = db.metadataCleanup.getPlan();
    expect(planAfterBatch1.titleCleanup).toHaveLength(1);
    const batch2 = db.metadataCleanup.applyCleanup({
      itemIds: planAfterBatch1.titleCleanup.map((item) => item.id),
    });
    expect(batch2.batch).not.toBeNull();

    // Manual edit after both batches modifies release year
    db.tracks.updateMetadata(track.id, { year: 2008 });

    // Out-of-order Undo of Batch 1 must restore artist/albumArtist ONLY, preserving Batch 2's title & manual year!
    db.metadataCleanup.undoBatch(batch1.batch?.id ?? "");
    const afterUndoBatch1 = db.tracks.getById(track.id);
    expect(afterUndoBatch1?.metadata.artist).toBe("Ye");
    expect(afterUndoBatch1?.metadata.albumArtist).toBe("Ye");
    expect(afterUndoBatch1?.metadata.title).toBe("Ye - Stronger");
    expect(afterUndoBatch1?.metadata.year).toBe(2008);
    expect(afterUndoBatch1?.metadata.album).toBe("Graduation");
  });
});
