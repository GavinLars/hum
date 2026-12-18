import { createRequire } from "node:module";
import type { DatabaseSync, DatabaseSyncOptions } from "node:sqlite";
import {
  type Preference,
  type RuleGroup,
  type SmartPlaylist,
  SortDirectionSchema,
  SortFieldSchema,
  type SortOrder,
} from "@hum/domain";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PlaylistEngineError,
  type SmartPlaylistQuerySpec,
  compileSmartPlaylistQuery,
  createPlaylistEngine,
} from "./index.js";

type NodeSqliteModule = {
  readonly DatabaseSync: new (path: string, options?: DatabaseSyncOptions) => DatabaseSync;
};

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync: DatabaseSyncCtor } = nodeRequire("node:sqlite") as NodeSqliteModule;

const TEST_SCHEMA_SQL = `
PRAGMA foreign_keys = ON;

CREATE TABLE library_roots (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('watched', 'uploads')),
  created_at TEXT NOT NULL
);

CREATE TABLE tracks (
  id TEXT PRIMARY KEY NOT NULL,
  library_root_id TEXT NOT NULL REFERENCES library_roots(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  codec TEXT NOT NULL,
  bitrate_kbps REAL,
  duration_seconds REAL NOT NULL,
  size_bytes INTEGER NOT NULL,
  mtime_ms REAL NOT NULL,
  title TEXT NOT NULL,
  artist TEXT,
  album TEXT,
  album_artist TEXT,
  track_number INTEGER,
  year INTEGER,
  preference TEXT NOT NULL DEFAULT 'neutral' CHECK (preference IN ('liked', 'neutral', 'disliked')),
  play_count INTEGER NOT NULL DEFAULT 0,
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  missing INTEGER NOT NULL DEFAULT 0 CHECK (missing IN (0, 1))
);

CREATE TABLE track_genres (
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  genre TEXT NOT NULL,
  genre_normalized TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (track_id, genre_normalized)
);

CREATE TABLE tags (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE track_tags (
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (track_id, tag_id)
);
`;

interface SeedTrackInput {
  readonly id: string;
  readonly title: string;
  readonly artist: string | null;
  readonly album: string | null;
  readonly year: number | null;
  readonly durationSeconds: number;
  readonly playCount: number;
  readonly preference: Preference;
  readonly addedAt: string;
  readonly genres: readonly string[];
  readonly tags: readonly string[];
  readonly missing?: boolean | undefined;
}

const ROOT_ID = "root-1";

function seedDatabase(db: DatabaseSync, tracks: readonly SeedTrackInput[]): void {
  db.exec(TEST_SCHEMA_SQL);
  db.prepare(
    "INSERT INTO library_roots (id, name, path, kind, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(ROOT_ID, "Music", "/music", "watched", "2026-01-01T00:00:00.000Z");

  const insertTrack = db.prepare(`
    INSERT INTO tracks (
      id, library_root_id, relative_path, content_hash, codec, bitrate_kbps,
      duration_seconds, size_bytes, mtime_ms, title, artist, album, album_artist,
      track_number, year, preference, play_count, added_at, updated_at, missing
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertGenre = db.prepare(
    "INSERT INTO track_genres (track_id, genre, genre_normalized, position) VALUES (?, ?, ?, ?)",
  );
  const insertTag = db.prepare(
    "INSERT OR IGNORE INTO tags (id, name, created_at) VALUES (?, ?, ?)",
  );
  const insertTrackTag = db.prepare(
    "INSERT INTO track_tags (track_id, tag_id, created_at) VALUES (?, ?, ?)",
  );

  for (const track of tracks) {
    insertTrack.run(
      track.id,
      ROOT_ID,
      `${track.id}.flac`,
      `hash-${track.id}`,
      "flac",
      960,
      track.durationSeconds,
      10_000_000,
      1_700_000_000_000,
      track.title,
      track.artist,
      track.album,
      track.artist,
      1,
      track.year,
      track.preference,
      track.playCount,
      track.addedAt,
      track.addedAt,
      track.missing === true ? 1 : 0,
    );

    track.genres.forEach((genre, index) => {
      insertGenre.run(track.id, genre, genre.trim().toLowerCase(), index);
    });

    for (const tagName of track.tags) {
      const tagId = `tag-${tagName}`;
      insertTag.run(tagId, tagName, "2026-01-01T00:00:00.000Z");
      insertTrackTag.run(track.id, tagId, "2026-01-01T00:00:00.000Z");
    }
  }
}

const FIXTURE_TRACKS: readonly SeedTrackInput[] = [
  {
    id: "t1",
    title: "Dayvan Cowboy",
    artist: "Boards of Canada",
    album: "The Campfire Headphase",
    year: 2005,
    durationSeconds: 300,
    playCount: 42,
    preference: "liked",
    addedAt: "2026-01-10T10:00:00.000Z",
    genres: ["Ambient", "IDM", "Electronic"],
    tags: ["late-night", "focus", "instrumental"],
  },
  {
    id: "t2",
    title: "Windowlicker",
    artist: "Aphex Twin",
    album: "Windowlicker EP",
    year: 1999,
    durationSeconds: 367,
    playCount: 25,
    preference: "neutral",
    addedAt: "2026-02-15T12:00:00.000Z",
    genres: ["IDM", "Electronic"],
    tags: ["gym", "high_energy"],
  },
  {
    id: "t3",
    title: "100% Pure_Love\\Mix",
    artist: "Crystal Waters",
    album: "Storyteller",
    year: 1994,
    durationSeconds: 278,
    playCount: 5,
    preference: "liked",
    addedAt: "2026-03-01T08:30:00.000Z",
    genres: ["House", "90s_Dance%Club"],
    tags: ["gym", "night"],
  },
  {
    id: "t4",
    title: "Skip This One",
    artist: "Boards of Canada",
    album: "Geogaddi",
    year: 2002,
    durationSeconds: 180,
    playCount: 1,
    preference: "disliked",
    addedAt: "2026-04-01T15:00:00.000Z",
    genres: ["Ambient", "Experimental"],
    tags: ["late-night", "review"],
  },
  {
    id: "t5",
    title: "ambient Drift",
    artist: null,
    album: null,
    year: null,
    durationSeconds: 420,
    playCount: 12,
    preference: "liked",
    addedAt: "2026-05-01T00:00:00.000Z",
    genres: ["Ambient"],
    tags: ["night", "focus"],
  },
  {
    id: "t6",
    title: "Ghost File",
    artist: "Missing Artist",
    album: "Lost Album",
    year: 2020,
    durationSeconds: 210,
    playCount: 99,
    preference: "liked",
    addedAt: "2026-06-01T00:00:00.000Z",
    genres: ["Ambient"],
    tags: ["night"],
    missing: true,
  },
];

const DEFAULT_SORT: SortOrder = { field: "addedAt", direction: "asc" };

function makeSpec(
  ruleGroup: RuleGroup,
  sortOrder: SortOrder = DEFAULT_SORT,
  limit: number | null = null,
): SmartPlaylistQuerySpec {
  return { ruleGroup, sortOrder, limit };
}

describe("@hum/playlist-engine PlaylistEngine", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSyncCtor(":memory:");
    seedDatabase(db, FIXTURE_TRACKS);
  });

  afterEach(() => {
    db.close();
  });

  it("excludes disliked and missing tracks by default, and includes disliked only when explicitly targeted", () => {
    const engine = createPlaylistEngine({ sqlite: db });

    // Empty rule group matches all non-missing, non-disliked tracks.
    const defaultResult = engine.evaluate(
      makeSpec({ combinator: "and", conditions: [], groups: [] }),
    );
    expect(defaultResult.map((track) => track.id)).toEqual(["t1", "t2", "t3", "t5"]);

    // Explicitly targeting preference = 'disliked' at root includes disliked tracks.
    const dislikedOnly = engine.evaluate(
      makeSpec({
        combinator: "and",
        conditions: [{ field: "preference", operator: "equals", value: "disliked" }],
        groups: [],
      }),
    );
    expect(dislikedOnly.map((track) => track.id)).toEqual(["t4"]);

    // Explicitly targeting preference = 'disliked' inside a nested OR group disables default exclusion.
    const nestedDislikedOr = engine.evaluate(
      makeSpec({
        combinator: "or",
        conditions: [{ field: "tag", operator: "includes", value: "gym" }],
        groups: [
          {
            combinator: "and",
            conditions: [{ field: "preference", operator: "equals", value: "disliked" }],
            groups: [],
          },
        ],
      }),
    );
    expect(nestedDislikedOr.map((track) => track.id)).toEqual(["t2", "t3", "t4"]);

    // `preference != 'liked'` does NOT explicitly target disliked, so disliked stays excluded.
    const notLiked = engine.evaluate(
      makeSpec({
        combinator: "and",
        conditions: [{ field: "preference", operator: "not_equals", value: "liked" }],
        groups: [],
      }),
    );
    expect(notLiked.map((track) => track.id)).toEqual(["t2"]);

    // Missing tracks are included when includeMissing: true is passed.
    const withMissing = engine.evaluate(
      makeSpec({ combinator: "and", conditions: [], groups: [] }),
      { includeMissing: true },
    );
    expect(withMissing.map((track) => track.id)).toEqual(["t1", "t2", "t3", "t5", "t6"]);
  });

  it("evaluates nested AND/OR RuleGroups and skips empty nested groups", () => {
    const engine = createPlaylistEngine({ sqlite: db });

    // Spec 001 example: (genre = ambient OR tag = night) AND preference = liked
    const specExample = engine.evaluate(
      makeSpec({
        combinator: "and",
        conditions: [{ field: "preference", operator: "equals", value: "liked" }],
        groups: [
          {
            combinator: "or",
            conditions: [
              { field: "genre", operator: "equals", value: "ambient" },
              { field: "tag", operator: "includes", value: "night" },
            ],
            groups: [{ combinator: "and", conditions: [], groups: [] }],
          },
        ],
      }),
    );
    expect(specExample.map((track) => track.id)).toEqual(["t1", "t3", "t5"]);

    // Deeply nested: (artist contains 'boards' AND (genre includes 'idm' OR tag includes 'focus'))
    //                OR (tag includes 'gym' AND playCount >= 20)
    const deeplyNested = engine.evaluate(
      makeSpec({
        combinator: "or",
        conditions: [],
        groups: [
          {
            combinator: "and",
            conditions: [{ field: "artist", operator: "contains", value: "BOARDS" }],
            groups: [
              {
                combinator: "or",
                conditions: [
                  { field: "genre", operator: "includes", value: "IDM" },
                  { field: "tag", operator: "includes", value: "focus" },
                ],
                groups: [],
              },
            ],
          },
          {
            combinator: "and",
            conditions: [
              { field: "tag", operator: "includes", value: "gym" },
              { field: "playCount", operator: "gte", value: 20 },
            ],
            groups: [],
          },
        ],
      }),
    );
    expect(deeplyNested.map((track) => track.id)).toEqual(["t1", "t2"]);
  });

  it("handles multi-genre and multi-tag matching without duplicate rows and hydrates full Track metadata", () => {
    const engine = createPlaylistEngine({ sqlite: db });

    // Track must have BOTH genres 'ambient' AND 'idm' (multi-genre intersection).
    const multiGenre = engine.evaluate(
      makeSpec({
        combinator: "and",
        conditions: [
          { field: "genre", operator: "includes", value: "Ambient" },
          { field: "genre", operator: "includes", value: "idm" },
        ],
        groups: [],
      }),
    );
    expect(multiGenre).toHaveLength(1);
    expect(multiGenre[0]?.id).toBe("t1");
    expect(multiGenre[0]?.metadata.genres).toEqual(["Ambient", "IDM", "Electronic"]);
    expect(multiGenre[0]?.tags).toEqual(["focus", "instrumental", "late-night"]);

    // Track must NOT include 'idm' and must include tag 'night'.
    const notGenreWithTag = engine.evaluate(
      makeSpec({
        combinator: "and",
        conditions: [
          { field: "genre", operator: "not_includes", value: "IDM" },
          { field: "tag", operator: "equals", value: "night" },
        ],
        groups: [],
      }),
    );
    expect(notGenreWithTag.map((track) => track.id)).toEqual(["t3", "t5"]);

    // Multi-tag intersection + tag exclusion.
    const multiTag = engine.evaluate(
      makeSpec({
        combinator: "and",
        conditions: [
          { field: "tag", operator: "includes", value: "focus" },
          { field: "tag", operator: "not_includes", value: "late-night" },
        ],
        groups: [],
      }),
    );
    expect(multiTag.map((track) => track.id)).toEqual(["t5"]);

    // Genre contains escapes LIKE wildcards `%` and `_`.
    const genreContainsWildcard = engine.evaluate(
      makeSpec({
        combinator: "and",
        conditions: [{ field: "genre", operator: "contains", value: "dance%club" }],
        groups: [],
      }),
    );
    expect(genreContainsWildcard.map((track) => track.id)).toEqual(["t3"]);
  });

  it("supports text, numeric, and date conditions including NULL handling and timezone normalization", () => {
    const engine = createPlaylistEngine({ sqlite: db });

    // Text operators: starts_with, ends_with, contains with escaped LIKE wildcards %, _, \
    const escapedText = engine.evaluate(
      makeSpec({
        combinator: "and",
        conditions: [
          { field: "title", operator: "starts_with", value: "100%" },
          { field: "title", operator: "contains", value: "pure_love\\mix" },
          { field: "title", operator: "ends_with", value: "\\mix" },
        ],
        groups: [],
      }),
    );
    expect(escapedText.map((track) => track.id)).toEqual(["t3"]);

    // Nullable artist/album/year: not_equals & not_contains must still include rows where column IS NULL.
    const nullableNotEquals = engine.evaluate(
      makeSpec({
        combinator: "and",
        conditions: [
          { field: "artist", operator: "not_equals", value: "Aphex Twin" },
          { field: "album", operator: "not_contains", value: "campfire" },
          { field: "year", operator: "not_equals", value: 1994 },
        ],
        groups: [],
      }),
    );
    expect(nullableNotEquals.map((track) => track.id)).toEqual(["t5"]);

    // Numeric range operators on year, durationSeconds, playCount.
    const numericRange = engine.evaluate(
      makeSpec({
        combinator: "and",
        conditions: [
          { field: "year", operator: "gte", value: 1995 },
          { field: "year", operator: "lte", value: 2005 },
          { field: "durationSeconds", operator: "gt", value: 299.5 },
          { field: "playCount", operator: "lt", value: 40 },
        ],
        groups: [],
      }),
    );
    expect(numericRange.map((track) => track.id)).toEqual(["t2"]);

    // Date operators with timezone offset normalization (+02:00 === 2026-02-15T12:00:00.000Z).
    const beforeOffset = engine.evaluate(
      makeSpec({
        combinator: "and",
        conditions: [{ field: "addedAt", operator: "before", value: "2026-02-15T14:00:00+02:00" }],
        groups: [],
      }),
    );
    expect(beforeOffset.map((track) => track.id)).toEqual(["t1"]);

    const onOrBeforeOffset = engine.evaluate(
      makeSpec({
        combinator: "and",
        conditions: [
          { field: "addedAt", operator: "on_or_before", value: "2026-02-15T14:00:00+02:00" },
        ],
        groups: [],
      }),
    );
    expect(onOrBeforeOffset.map((track) => track.id)).toEqual(["t1", "t2"]);

    const afterAndOnOrAfter = engine.evaluate(
      makeSpec({
        combinator: "and",
        conditions: [
          { field: "addedAt", operator: "on_or_after", value: "2026-03-01T08:30:00.000Z" },
          { field: "addedAt", operator: "after", value: "2026-03-01T08:30:00.000Z" },
        ],
        groups: [],
      }),
    );
    expect(afterAndOnOrAfter.map((track) => track.id)).toEqual(["t5"]);
  });

  it("supports exhaustive sort matrix (all SortFields x SortDirections) and parameterized limits", () => {
    const engine = createPlaylistEngine({ sqlite: db });
    const emptyGroup: RuleGroup = { combinator: "and", conditions: [], groups: [] };

    const expectedOrderByFieldAndDir: Record<string, readonly string[]> = {
      "addedAt:asc": ["t1", "t2", "t3", "t5"],
      "addedAt:desc": ["t5", "t3", "t2", "t1"],
      "playCount:asc": ["t3", "t5", "t2", "t1"],
      "playCount:desc": ["t1", "t2", "t5", "t3"],
      "title:asc": ["t3", "t5", "t1", "t2"],
      "title:desc": ["t2", "t1", "t5", "t3"],
      // NULL artist (t5) always sorts last in both asc and desc.
      "artist:asc": ["t2", "t1", "t3", "t5"],
      "artist:desc": ["t3", "t1", "t2", "t5"],
    };

    for (const field of SortFieldSchema.options) {
      for (const direction of SortDirectionSchema.options) {
        const { tracks, query } = engine.evaluateWithQuery(
          makeSpec(emptyGroup, { field, direction }, null),
        );
        const ids = tracks.map((track) => track.id);

        if (field === "random") {
          expect(query.sql).toContain("ORDER BY RANDOM()");
          expect([...ids].sort()).toEqual(["t1", "t2", "t3", "t5"]);
        } else {
          expect(ids).toEqual(expectedOrderByFieldAndDir[`${field}:${direction}`]);
        }

        // Verify limit applies cleanly and is bound as a parameter.
        const limited = engine.evaluateWithQuery(makeSpec(emptyGroup, { field, direction }, 2));
        expect(limited.tracks).toHaveLength(2);
        expect(limited.query.sql).toMatch(/LIMIT \?$/);
        expect(limited.query.params.at(-1)).toBe(2);
      }
    }
  });

  it("prevents SQL injection via strict parameterization and accepts full SmartPlaylist entities", () => {
    const engine = createPlaylistEngine({ sqlite: db });
    const injectionPayload = "' OR 1=1; DROP TABLE tracks; --";

    const fullPlaylist: SmartPlaylist = {
      id: "sp-1",
      name: "Adversarial Playlist",
      ruleGroup: {
        combinator: "or",
        conditions: [
          { field: "artist", operator: "equals", value: injectionPayload },
          { field: "title", operator: "contains", value: injectionPayload },
          { field: "genre", operator: "contains", value: injectionPayload },
          { field: "album", operator: "ends_with", value: injectionPayload },
        ],
        groups: [],
      },
      sortOrder: { field: "title", direction: "asc" },
      limit: 10,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    const { tracks, query } = engine.evaluateWithQuery(fullPlaylist);

    // Zero raw user values may appear in the compiled SQL string.
    expect(query.sql).not.toContain("DROP TABLE");
    expect(query.sql).not.toContain("OR 1=1");
    expect(query.sql).not.toContain(injectionPayload);
    expect(query.params).toContain(injectionPayload);
    expect(tracks).toEqual([]);

    // Confirm the tracks table is completely intact after executing the adversarial query.
    const row = db.prepare("SELECT COUNT(*) AS count FROM tracks").get();
    expect(row?.count).toBe(FIXTURE_TRACKS.length);
  });

  it("rejects invalid SmartPlaylist query specs with PlaylistEngineError(VALIDATION_ERROR)", () => {
    // Limit <= 0
    expect(() =>
      compileSmartPlaylistQuery(
        makeSpec({ combinator: "and", conditions: [], groups: [] }, DEFAULT_SORT, 0),
      ),
    ).toThrow(PlaylistEngineError);

    // Nesting depth > MAX_RULE_GROUP_DEPTH (5)
    let deepGroup: RuleGroup = { combinator: "and", conditions: [], groups: [] };
    for (let depth = 0; depth < 6; depth += 1) {
      deepGroup = { combinator: "and", conditions: [], groups: [deepGroup] };
    }
    try {
      compileSmartPlaylistQuery(makeSpec(deepGroup));
      expect.fail("Expected VALIDATION_ERROR for nesting depth > 5");
    } catch (err) {
      if (!(err instanceof PlaylistEngineError)) {
        expect.fail(`Expected PlaylistEngineError, got ${String(err)}`);
      }
      expect(err.code).toBe("VALIDATION_ERROR");
    }
  });

  it("hydrates large result sets (> 500 tracks) across chunked genre/tag queries", () => {
    const bulkDb = new DatabaseSyncCtor(":memory:");
    try {
      const bulkTracks: SeedTrackInput[] = Array.from({ length: 550 }, (_, index) => ({
        id: `bulk-${String(index).padStart(4, "0")}`,
        title: `Track ${index}`,
        artist: "Bulk Artist",
        album: "Bulk Album",
        year: 2024,
        durationSeconds: 180,
        playCount: index,
        preference: "liked",
        addedAt: "2026-01-01T00:00:00.000Z",
        genres: ["Electronic"],
        tags: ["focus"],
      }));
      seedDatabase(bulkDb, bulkTracks);

      const engine = createPlaylistEngine({ sqlite: bulkDb });
      const results = engine.evaluate(
        makeSpec(
          {
            combinator: "and",
            conditions: [{ field: "tag", operator: "includes", value: "focus" }],
            groups: [],
          },
          { field: "playCount", direction: "desc" },
          null,
        ),
      );

      expect(results).toHaveLength(550);
      expect(results[0]?.id).toBe("bulk-0549");
      expect(results[0]?.metadata.genres).toEqual(["Electronic"]);
      expect(results[0]?.tags).toEqual(["focus"]);
      expect(results.at(-1)?.id).toBe("bulk-0000");
    } finally {
      bulkDb.close();
    }
  });
});
