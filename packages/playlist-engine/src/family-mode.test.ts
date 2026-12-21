import { type HumDatabase, openHumDatabase } from "@hum/db";
import { afterEach, describe, expect, it } from "vitest";
import { createPlaylistEngine } from "./engine.js";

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

describe("@hum/playlist-engine FamilyMode filtering", () => {
  it("excludes un-cleaned explicit tracks from SmartPlaylists and Radio while keeping explicit tracks with CleanVariants", () => {
    const db = createTestDb();
    const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });

    const cleanTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "clean.opus",
      contentHash: "h-clean",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 1_000_000,
      mtimeMs: 1,
      metadata: {
        title: "Clean Pop",
        artist: "Artist One",
        album: "Pop Album",
        albumArtist: "Artist One",
        trackNumber: 1,
        year: 2024,
        genres: ["Pop"],
      },
      contentRating: "clean",
      contentRatingSource: "tag",
    });

    const explicitUncleaned = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "exp-raw.opus",
      contentHash: "h-exp-raw",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 1_000_000,
      mtimeMs: 1,
      metadata: {
        title: "Explicit Uncleaned",
        artist: "Artist Two",
        album: "Pop Album 2",
        albumArtist: "Artist Two",
        trackNumber: 1,
        year: 2024,
        genres: ["Pop"],
      },
      contentRating: "explicit",
      contentRatingSource: "tag",
    });

    const explicitCleaned = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "exp-cleaned.opus",
      contentHash: "h-exp-cleaned",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 1_000_000,
      mtimeMs: 1,
      metadata: {
        title: "Explicit With Clean Variant",
        artist: "Artist Three",
        album: "Pop Album 3",
        albumArtist: "Artist Three",
        trackNumber: 1,
        year: 2024,
        genres: ["Pop"],
      },
      contentRating: "explicit",
      contentRatingSource: "tag",
    });

    db.cleanVariants.setVariant(explicitCleaned.id, {
      kind: "generated_audio",
      generatedAudioPath: `${explicitCleaned.id}.opus`,
    });

    const engine = createPlaylistEngine({ sqlite: db.queryClient });

    const spec = {
      ruleGroup: {
        combinator: "and" as const,
        conditions: [{ field: "genre" as const, operator: "includes" as const, value: "Pop" }],
        groups: [],
      },
      sortOrder: { field: "title" as const, direction: "asc" as const },
      limit: null,
    };

    const allPop = engine.evaluate(spec, { familyMode: false });
    expect(allPop.map((t) => t.id).sort()).toEqual(
      [cleanTrack.id, explicitCleaned.id, explicitUncleaned.id].sort(),
    );

    const familyPop = engine.evaluate(spec, { familyMode: true });
    expect(familyPop.map((t) => t.id).sort()).toEqual([cleanTrack.id, explicitCleaned.id].sort());
    const hydratedCleaned = familyPop.find((t) => t.id === explicitCleaned.id);
    expect(hydratedCleaned?.contentRating).toBe("explicit");
    expect(hydratedCleaned?.cleanVariantKind).toBe("generated_audio");

    // Radio with familyMode ON excludes explicitUncleaned and keeps explicitCleaned
    const radio = engine.generateRadio(
      { seed: { kind: "track", trackId: cleanTrack.id }, limit: 10 },
      { familyMode: true },
    );
    expect(radio.tracks.map((t) => t.id)).toEqual([explicitCleaned.id]);
    expect(radio.tracks[0]?.cleanVariantKind).toBe("generated_audio");

    // Linked CleanVariant whose counterpart becomes missing = 1 is treated as inactive in both SmartPlaylists and Radio
    db.cleanVariants.setVariant(explicitUncleaned.id, {
      kind: "linked_track",
      linkedTrackId: cleanTrack.id,
    });
    expect(engine.evaluate(spec, { familyMode: true }).map((t) => t.id)).toContain(
      explicitUncleaned.id,
    );
    db.tracks.setMissing(cleanTrack.id, true);
    expect(engine.evaluate(spec, { familyMode: true }).map((t) => t.id)).toEqual([
      explicitCleaned.id,
    ]);
  });
});
