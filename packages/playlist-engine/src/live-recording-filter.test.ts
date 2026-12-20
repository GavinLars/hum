import { type HumDatabase, openHumDatabase } from "@hum/db";
import { getBuiltInVibeById } from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { createPlaylistEngine } from "./index.js";

const openDatabases: HumDatabase[] = [];

function createMemoryDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDatabases.push(db);
  return db;
}

afterEach(() => {
  while (openDatabases.length > 0) {
    openDatabases.pop()?.close();
  }
});

describe("PlaylistEngine hideLiveRecordings option", () => {
  it("excludes unliked live recordings from SmartPlaylists and Vibes while keeping liked live tracks", () => {
    const db = createMemoryDb();
    const root = db.libraryRoots.create({
      id: "root-sp-live",
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    db.tracks.insertTracksBatch([
      {
        id: "studio-rock",
        libraryRootId: root.id,
        relativePath: "1.opus",
        contentHash: "h1",
        codec: "opus",
        bitrateKbps: 160,
        durationSeconds: 200,
        sizeBytes: 1000,
        mtimeMs: 1,
        metadata: {
          title: "Live Forever",
          artist: "Oasis",
          album: "Definitely Maybe",
          albumArtist: "Oasis",
          trackNumber: 1,
          year: 1994,
          genres: ["Rock"],
        },
        tags: ["car"],
        preference: "neutral",
      },
      {
        id: "live-rock-neutral",
        libraryRootId: root.id,
        relativePath: "2.opus",
        contentHash: "h2",
        codec: "opus",
        bitrateKbps: 160,
        durationSeconds: 210,
        sizeBytes: 1000,
        mtimeMs: 2,
        metadata: {
          title: "Everlong (Live at Red Rocks)",
          artist: "Foo Fighters",
          album: "The Colour and the Shape",
          albumArtist: "Foo Fighters",
          trackNumber: 2,
          year: 1997,
          genres: ["Rock"],
        },
        tags: ["car"],
        preference: "neutral",
      },
      {
        id: "live-rock-liked",
        libraryRootId: root.id,
        relativePath: "3.opus",
        contentHash: "h3",
        codec: "opus",
        bitrateKbps: 160,
        durationSeconds: 195,
        sizeBytes: 1000,
        mtimeMs: 3,
        metadata: {
          title: "cigarette smoke (live from The Unraveled Tour)",
          artist: "Olivia Rodrigo",
          album: null,
          albumArtist: null,
          trackNumber: 1,
          year: 2024,
          genres: ["Rock"],
        },
        tags: ["car"],
        preference: "liked",
      },
    ]);

    const engine = createPlaylistEngine({ sqlite: db.queryClient });

    const rockSpec = {
      ruleGroup: {
        combinator: "and" as const,
        conditions: [{ field: "genre" as const, operator: "equals" as const, value: "rock" }],
        groups: [],
      },
      sortOrder: { field: "title" as const, direction: "asc" as const },
      limit: null,
    };

    const allRock = engine.evaluate(rockSpec, { hideLiveRecordings: false });
    expect(allRock.map((t) => t.id)).toEqual([
      "live-rock-liked",
      "live-rock-neutral",
      "studio-rock",
    ]);

    const filteredRock = engine.evaluateWithQuery(rockSpec, { hideLiveRecordings: true });
    expect(filteredRock.tracks.map((t) => t.id)).toEqual(["live-rock-liked", "studio-rock"]);

    // Verify ? placeholder parity in compiled SQL.
    const placeholderCount = (filteredRock.query.sql.match(/\?/g) ?? []).length;
    expect(placeholderCount).toBe(filteredRock.query.params.length);

    // Built-in Vibe ("car") also respects hideLiveRecordings with liked override.
    const carVibe = getBuiltInVibeById("car");
    expect(carVibe).not.toBeNull();
    if (carVibe) {
      const vibeTracks = engine.evaluate(
        {
          ruleGroup: carVibe.ruleGroup,
          sortOrder: carVibe.sortOrder,
          limit: carVibe.limit,
        },
        { hideLiveRecordings: true },
      );
      expect(vibeTracks.map((t) => t.id).sort()).toEqual(["live-rock-liked", "studio-rock"]);
    }
  });
});
