import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync, DatabaseSyncOptions } from "node:sqlite";
import {
  ArtworkSchema,
  LibraryRootSchema,
  type Preference,
  ScanRunSchema,
  SmartPlaylistSchema,
  TagSchema,
  type Track,
  TrackSchema,
} from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_PAGE_SIZE,
  type HumDatabase,
  HumDatabaseError,
  MAX_PAGE_SIZE,
  type TrackListSortField,
  TrackListSortFieldSchema,
  type UpsertTrackInput,
  openHumDatabase,
} from "./index.js";
import { HUM_MIGRATIONS, runMigrations } from "./migrations.js";

const openDbs: HumDatabase[] = [];
const tempDirs: string[] = [];

function createMemoryDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDbs.push(db);
  return db;
}

function createTempFileDb(): { db: HumDatabase; filePath: string } {
  const dir = mkdtempSync(join(tmpdir(), "hum-db-test-"));
  tempDirs.push(dir);
  const filePath = join(dir, "hum.sqlite");
  const db = openHumDatabase({ path: filePath });
  openDbs.push(db);
  return { db, filePath };
}

afterEach(() => {
  while (openDbs.length > 0) {
    const db = openDbs.pop();
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore already closed DBs in reopen tests.
      }
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function buildSyntheticTracks(libraryRootId: string, count: number): UpsertTrackInput[] {
  const artists = [
    "Aphex Twin",
    "Boards of Canada",
    "Brian Eno",
    "Burial",
    "Floating Points",
    "Four Tet",
    "Jon Hopkins",
    "Nils Frahm",
    "Rival Consoles",
    null, // Explicitly exercise nullable artist sorting & FTS5 null handling
  ] as const;

  const albums = [
    "Midnight Echoes",
    "Solar Drift",
    "Ambient Works",
    "Velvet Static",
    "Café Atmospheres",
    null,
  ] as const;

  const genresPool = [
    ["Ambient", "Electronic"],
    ["IDM", "Techno"],
    ["Modern Classical", "Ambient"],
    ["Downtempo"],
    ["House", "Deep House"],
  ] as const;

  const preferences: readonly Preference[] = ["neutral", "neutral", "liked", "disliked"];

  const baseEpochMs = Date.parse("2026-01-01T00:00:00.000Z");
  const tracks: UpsertTrackInput[] = [];

  for (let i = 0; i < count; i += 1) {
    const padded = String(i).padStart(4, "0");
    const artist = artists[i % artists.length] ?? null;
    const album = albums[i % albums.length] ?? null;
    const genres = genresPool[i % genresPool.length] ?? ["Ambient"];
    const preference = preferences[i % preferences.length] ?? "neutral";
    // Intentionally create timestamp ties every 3 tracks to test cursor tie-breaking on id.
    const addedAt = new Date(baseEpochMs + Math.floor(i / 3) * 1000).toISOString();
    const titlePrefix = i % 2 === 0 ? "Signal" : "signal"; // Mix casing for COLLATE NOCASE tests.

    tracks.push({
      id: `trk-${padded}`,
      libraryRootId,
      relativePath: `batch-${Math.floor(i / 100)}/track-${padded}.flac`,
      contentHash: `sha256-${padded}`,
      codec: i % 3 === 0 ? "flac" : i % 3 === 1 ? "mp3" : "opus",
      bitrateKbps: i % 3 === 0 ? 950 : 320,
      durationSeconds: 120 + (i % 300),
      sizeBytes: 5_000_000 + i * 1024,
      mtimeMs: baseEpochMs + i * 10,
      metadata: {
        title: `${titlePrefix} Horizon ${padded}`,
        artist,
        album,
        albumArtist: artist,
        trackNumber: (i % 12) + 1,
        year: 1995 + (i % 30),
        genres: [...genres],
      },
      preference,
      tags: i % 10 === 0 ? ["late-night", "focus"] : i % 15 === 0 ? ["gym"] : [],
      playCount: i % 40,
      addedAt,
      updatedAt: addedAt,
    });
  }

  return tracks;
}

describe("@hum/db SQLite Schema, WAL, FTS5 & Repositories", () => {
  it("enables WAL mode and foreign_keys on a fresh SQLite file and runs migrations idempotently", () => {
    const { db, filePath } = createTempFileDb();

    const pragmas = db.getPragmaState();
    expect(pragmas.journalMode).toBe("wal");
    expect(pragmas.foreignKeys).toBe(true);

    // Re-running migrations is a safe no-op.
    const secondRun = db.migrate();
    expect(secondRun.appliedIds).toEqual([]);
    expect(secondRun.totalApplied).toBeGreaterThanOrEqual(1);

    const root = db.libraryRoots.create({
      id: "root-watched-1",
      name: "Main Music",
      path: "D:\\Music",
      kind: "watched",
    });
    expect(LibraryRootSchema.parse(root)).toEqual(root);

    db.settings.set("defaultStreamProfile", "direct");
    db.close();

    // Reopen from disk and verify persistence + pragmas.
    const reopened = openHumDatabase({ path: filePath });
    openDbs.push(reopened);

    expect(reopened.getPragmaState()).toEqual({
      journalMode: "wal",
      foreignKeys: true,
    });
    expect(reopened.libraryRoots.getById("root-watched-1")?.name).toBe("Main Music");
    expect(reopened.settings.get("defaultStreamProfile")).toBe("direct");
  });

  it("enforces foreign key constraints and cascades deletes cleanly through FTS5", () => {
    const db = createMemoryDb();
    expect(db.getPragmaState().foreignKeys).toBe(true);

    // Inserting a Track referencing a missing LibraryRoot must fail FK check.
    expect(() =>
      db.tracks.upsertTrack({
        libraryRootId: "non-existent-root",
        relativePath: "orphan.mp3",
        contentHash: "hash-orphan",
        codec: "mp3",
        bitrateKbps: 320,
        durationSeconds: 180,
        sizeBytes: 1_000_000,
        mtimeMs: 1000,
        metadata: {
          title: "Orphan Track",
          artist: "Nobody",
          album: null,
          albumArtist: null,
          trackNumber: null,
          year: null,
          genres: [],
        },
      }),
    ).toThrow();

    const root = db.libraryRoots.create({
      id: "root-cascade",
      name: "Cascade Test",
      path: "/music/cascade",
      kind: "watched",
    });

    const track = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "alpha.flac",
      contentHash: "hash-alpha",
      codec: "flac",
      bitrateKbps: 1000,
      durationSeconds: 240,
      sizeBytes: 25_000_000,
      mtimeMs: 2000,
      metadata: {
        title: "Cascading Echoes",
        artist: "Aurora",
        album: "Northern Lights",
        albumArtist: "Aurora",
        trackNumber: 1,
        year: 2025,
        genres: ["Ambient"],
      },
      tags: ["chill"],
    });

    expect(db.tracks.search({ query: "Cascading" }).totalCount).toBe(1);

    // Deleting the LibraryRoot must cascade-delete the Track and remove it from tracks_fts.
    expect(db.libraryRoots.delete(root.id)).toBe(true);
    expect(db.tracks.getById(track.id)).toBeNull();
    expect(db.tracks.search({ query: "Cascading" }).totalCount).toBe(0);
    expect(() => db.verifyFtsIntegrity()).not.toThrow();
  });

  it("handles 1,200 synthetic tracks with enforced cursor pagination across all sort orders", () => {
    const db = createMemoryDb();
    const root = db.libraryRoots.create({
      id: "root-1200",
      name: "Large Library",
      path: "E:\\Audio",
      kind: "watched",
    });

    const synthetic = buildSyntheticTracks(root.id, 1200);
    const insertedCount = db.tracks.insertTracksBatch(synthetic);
    expect(insertedCount).toBe(1200);

    // Default page size is bounded (never unbounded full library).
    const defaultPage = db.tracks.list();
    expect(defaultPage.items.length).toBe(DEFAULT_PAGE_SIZE);
    expect(defaultPage.totalCount).toBe(1200);
    expect(defaultPage.nextCursor).not.toBeNull();

    // Validate hydrated Track conforms strictly to @hum/domain TrackSchema.
    const firstTrack = defaultPage.items[0];
    expect(firstTrack).toBeDefined();
    if (firstTrack) {
      expect(TrackSchema.parse(firstTrack)).toEqual(firstTrack);
    }

    // Reject unbounded or invalid page sizes.
    expect(() => db.tracks.list({ limit: 0 })).toThrow(HumDatabaseError);
    expect(() => db.tracks.list({ limit: MAX_PAGE_SIZE + 1 })).toThrow(HumDatabaseError);
    expect(() => db.tracks.search({ query: "Horizon", limit: MAX_PAGE_SIZE + 1 })).toThrow(
      HumDatabaseError,
    );

    // Exhaustive cursor traversal across every sort field x direction (including nullable artist & tied values).
    const directions = ["asc", "desc"] as const;
    const sortCases: Array<{ sortBy: TrackListSortField; sortDirection: "asc" | "desc" }> =
      TrackListSortFieldSchema.options.flatMap((sortBy) =>
        directions.map((sortDirection) => ({ sortBy, sortDirection })),
      );

    for (const sortCase of sortCases) {
      const seenIds = new Set<string>();
      const collected: Track[] = [];
      let cursor: string | undefined;
      let pages = 0;

      do {
        const page = db.tracks.list({
          limit: 137, // Non-divisor page size to stress boundary pagination
          cursor,
          sortBy: sortCase.sortBy,
          sortDirection: sortCase.sortDirection,
        });
        expect(page.totalCount).toBe(1200);
        for (const item of page.items) {
          expect(seenIds.has(item.id)).toBe(false);
          seenIds.add(item.id);
          collected.push(item);
        }
        cursor = page.nextCursor ?? undefined;
        pages += 1;
      } while (cursor !== undefined);

      expect(pages).toBe(Math.ceil(1200 / 137));
      expect(collected.length).toBe(1200);

      if (sortCase.sortBy === "artist") {
        // Nullable artists must always appear after all non-null artists.
        const firstNullIndex = collected.findIndex((t) => t.metadata.artist === null);
        expect(firstNullIndex).toBeGreaterThan(0);
        for (let i = firstNullIndex; i < collected.length; i += 1) {
          expect(collected[i]?.metadata.artist).toBeNull();
        }
      }

      // Assert monotonic ordering across all 1,200 tracks (no skipped/out-of-order page joins).
      for (let i = 1; i < collected.length; i += 1) {
        const prev = collected[i - 1];
        const curr = collected[i];
        expect(prev).toBeDefined();
        expect(curr).toBeDefined();
        if (!prev || !curr) continue;

        if (sortCase.sortBy === "addedAt") {
          const cmp =
            prev.addedAt === curr.addedAt
              ? prev.id.localeCompare(curr.id)
              : prev.addedAt < curr.addedAt
                ? -1
                : 1;
          expect(sortCase.sortDirection === "asc" ? cmp <= 0 : cmp >= 0).toBe(true);
        } else if (sortCase.sortBy === "playCount") {
          const cmp =
            prev.playCount === curr.playCount
              ? prev.id.localeCompare(curr.id)
              : prev.playCount - curr.playCount;
          expect(sortCase.sortDirection === "asc" ? cmp <= 0 : cmp >= 0).toBe(true);
        } else if (sortCase.sortBy === "title") {
          const a = prev.metadata.title.toLowerCase();
          const b = curr.metadata.title.toLowerCase();
          const cmp = a === b ? (prev.id < curr.id ? -1 : 1) : a < b ? -1 : 1;
          expect(sortCase.sortDirection === "asc" ? cmp <= 0 : cmp >= 0).toBe(true);
        } else if (sortCase.sortBy === "artist") {
          const prevArtist = prev.metadata.artist?.toLowerCase() ?? null;
          const currArtist = curr.metadata.artist?.toLowerCase() ?? null;
          if (prevArtist !== null && currArtist !== null) {
            const cmp =
              prevArtist === currArtist
                ? prev.id < curr.id
                  ? -1
                  : 1
                : prevArtist < currArtist
                  ? -1
                  : 1;
            expect(sortCase.sortDirection === "asc" ? cmp <= 0 : cmp >= 0).toBe(true);
          } else if (prevArtist === null && currArtist === null) {
            const idCmp = prev.id < curr.id ? -1 : 1;
            expect(sortCase.sortDirection === "asc" ? idCmp <= 0 : idCmp >= 0).toBe(true);
          }
        }
      }
    }

    // Mismatched sort order or malformed cursor must fail with INVALID_CURSOR.
    const titlePage = db.tracks.list({ limit: 10, sortBy: "title", sortDirection: "asc" });
    expect(titlePage.nextCursor).not.toBeNull();
    expect(() =>
      db.tracks.list({
        limit: 10,
        sortBy: "addedAt",
        sortDirection: "desc",
        cursor: titlePage.nextCursor ?? undefined,
      }),
    ).toThrow(HumDatabaseError);

    expect(() => db.tracks.list({ cursor: "not-valid-base64-json!!!" })).toThrow(HumDatabaseError);

    // Filtered paginated queries (preference, tag, genre).
    const likedFocus = db.tracks.list({
      limit: 50,
      preference: "liked",
      tag: "late-night",
      genre: "ambient", // case-insensitive match against "Ambient"
    });
    expect(likedFocus.totalCount).toBeGreaterThan(0);
    for (const item of likedFocus.items) {
      expect(item.preference).toBe("liked");
      expect(item.tags).toContain("late-night");
      expect(item.metadata.genres.map((g) => g.toLowerCase())).toContain("ambient");
    }
  });

  it("executes FTS5 full-text search with pagination, diacritics, and injection resistance across 1,200+ tracks", () => {
    const db = createMemoryDb();
    const root = db.libraryRoots.create({
      id: "root-fts",
      name: "FTS Library",
      path: "E:\\FTS",
      kind: "watched",
    });

    db.tracks.insertTracksBatch(buildSyntheticTracks(root.id, 1200));

    // Search by artist prefix across 1,200 tracks (120 tracks by "Boards of Canada").
    const seenIds = new Set<string>();
    let cursor: string | undefined;
    let totalReported = -1;

    do {
      const page = db.tracks.search({
        query: "boards cana",
        limit: 25,
        cursor,
      });
      totalReported = page.totalCount;
      expect(page.totalCount).toBe(120);
      for (const track of page.items) {
        expect(track.metadata.artist).toBe("Boards of Canada");
        expect(seenIds.has(track.id)).toBe(false);
        seenIds.add(track.id);
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);

    expect(seenIds.size).toBe(totalReported);

    // Diacritic-insensitive search on album ("Café Atmospheres" matched by "cafe").
    const cafePage = db.tracks.search({ query: "cafe atmosph", limit: 20 });
    expect(cafePage.totalCount).toBe(200);
    expect(cafePage.items.length).toBe(20);
    expect(cafePage.items[0]?.metadata.album).toBe("Café Atmospheres");

    // Cross-query cursor mismatch must fail with INVALID_CURSOR.
    expect(() =>
      db.tracks.search({
        query: "burial",
        limit: 20,
        cursor: cafePage.nextCursor ?? undefined,
      }),
    ).toThrow(HumDatabaseError);

    // Malformed / adversarial FTS5 and SQL-injection payloads never error or leak data.
    const adversarialQueries = [
      "",
      "   ",
      '"""---***():::',
      "' OR 1=1 --",
      "title:horizon OR NOT artist:burial",
      "DROP TABLE tracks; --",
    ];
    for (const malicious of adversarialQueries) {
      expect(() => db.tracks.search({ query: malicious, limit: 10 })).not.toThrow();
    }

    // Verify empty / punctuation-only query returns 0 items cleanly.
    const emptyResult = db.tracks.search({ query: '"""---', limit: 10 });
    expect(emptyResult).toEqual({ items: [], nextCursor: null, totalCount: 0 });

    expect(() => db.verifyFtsIntegrity()).not.toThrow();
  });

  it("performs non-destructive TrackMetadata, Preference, and Tag updates without clobbering on re-index", () => {
    const db = createMemoryDb();
    const root = db.libraryRoots.create({
      id: "root-nondestructive",
      name: "Watched Folder",
      path: "C:\\Music\\Watched",
      kind: "watched",
    });

    const initial = db.tracks.upsertTrack({
      id: "trk-edit-1",
      libraryRootId: root.id,
      relativePath: "artist/album/01-intro.flac",
      contentHash: "sha256-initial",
      codec: "flac",
      bitrateKbps: 1024,
      durationSeconds: 215.5,
      sizeBytes: 30_000_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Original Title",
        artist: "Original Artist",
        album: "Original Album",
        albumArtist: "Original Artist",
        trackNumber: 1,
        year: 2020,
        genres: ["Electronic"],
      },
    });

    expect(initial.preference).toBe("neutral");
    expect(initial.tags).toEqual([]);

    // 1. Non-destructive TrackMetadata edit (including genre dedupe & FTS5 sync).
    const edited = db.tracks.updateMetadata(initial.id, {
      title: "Midnight Drift (Remastered)",
      artist: "Tycho",
      album: null,
      year: 2024,
      genres: ["Ambient", "ambient", "Chillwave"],
    });
    expect(edited).not.toBeNull();
    expect(edited?.metadata).toEqual({
      title: "Midnight Drift (Remastered)",
      artist: "Tycho",
      album: null,
      albumArtist: "Original Artist",
      discNumber: null,
      trackNumber: 1,
      year: 2024,
      genres: ["Ambient", "Chillwave"],
    });
    // File info remains untouched.
    expect(edited?.contentHash).toBe("sha256-initial");
    expect(edited?.relativePath).toBe("artist/album/01-intro.flac");
    expect(edited?.sizeBytes).toBe(30_000_000);

    // FTS5 index reflects updated title/artist and no longer matches removed old title/album.
    expect(db.tracks.search({ query: "Tycho" }).totalCount).toBe(1);
    expect(db.tracks.search({ query: "Midnight Drift" }).totalCount).toBe(1);
    expect(db.tracks.search({ query: "Original Title" }).totalCount).toBe(0);
    expect(db.tracks.search({ query: "Original Album" }).totalCount).toBe(0);

    // 2. Preference transitions.
    expect(db.tracks.setPreference(initial.id, "liked")?.preference).toBe("liked");
    expect(db.tracks.setPreference(initial.id, "disliked")?.preference).toBe("disliked");
    expect(db.tracks.setPreference(initial.id, "liked")?.preference).toBe("liked");

    // 3. Tag attach / idempotent re-attach / detach / validation.
    const withGym = db.tracks.attachTag(initial.id, "gym");
    expect(withGym?.tags).toEqual(["gym"]);

    const withNight = db.tracks.attachTag(initial.id, "late-night");
    expect(withNight?.tags).toEqual(["gym", "late-night"]);

    // Idempotent duplicate attach.
    expect(db.tracks.attachTag(initial.id, "gym")?.tags).toEqual(["gym", "late-night"]);

    // Reject invalid uppercase / space Tag names.
    expect(() => db.tracks.attachTag(initial.id, "Invalid Tag")).toThrow(HumDatabaseError);

    // Detach one tag; idempotent detach of already-removed tag.
    expect(db.tracks.detachTag(initial.id, "gym")?.tags).toEqual(["late-night"]);
    expect(db.tracks.detachTag(initial.id, "gym")?.tags).toEqual(["late-night"]);

    // Play count increment & missing toggle.
    expect(db.tracks.incrementPlayCount(initial.id)?.playCount).toBe(1);
    expect(db.tracks.setMissing(initial.id, true)?.missing).toBe(true);
    expect(db.tracks.list().totalCount).toBe(0);
    expect(db.tracks.list({ includeMissing: true }).totalCount).toBe(1);

    // 4. Re-indexing the same file refreshes file info but preserves SQLite metadata, preference, tags & playCount!
    const reindexed = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "artist/album/01-intro.flac",
      contentHash: "sha256-refreshed",
      codec: "flac",
      bitrateKbps: 1100,
      durationSeconds: 216,
      sizeBytes: 31_000_000,
      mtimeMs: 1_700_000_005_000,
      metadata: {
        title: "Stale On-Disk Tag",
        artist: "Stale Artist",
        album: "Stale Album",
        albumArtist: null,
        trackNumber: 9,
        year: 1999,
        genres: ["Rock"],
      },
      missing: false,
    });

    expect(reindexed.id).toBe(initial.id);
    expect(reindexed.contentHash).toBe("sha256-refreshed");
    expect(reindexed.sizeBytes).toBe(31_000_000);
    expect(reindexed.missing).toBe(false);
    expect(reindexed.metadata.title).toBe("Midnight Drift (Remastered)");
    expect(reindexed.metadata.artist).toBe("Tycho");
    expect(reindexed.metadata.genres).toEqual(["Ambient", "Chillwave"]);
    expect(reindexed.preference).toBe("liked");
    expect(reindexed.tags).toEqual(["late-night"]);
    expect(reindexed.playCount).toBe(1);

    // Deleting a Tag via TagRepository cascades cleanly from track_tags.
    const nightTag = db.tags.getByName("late-night");
    expect(nightTag).not.toBeNull();
    if (nightTag) {
      expect(TagSchema.parse(nightTag)).toEqual(nightTag);
      expect(db.tags.delete(nightTag.id)).toBe(true);
    }
    expect(db.tracks.getById(initial.id)?.tags).toEqual([]);
    expect(() => db.verifyFtsIntegrity()).not.toThrow();
  });

  it("persists SmartPlaylist, ScanRun, LibraryRoot, and Settings records conforming to @hum/domain schemas", () => {
    const db = createMemoryDb();

    const watched = db.libraryRoots.create({
      name: "Music",
      path: "D:\\Music",
      kind: "watched",
    });
    const uploads = db.libraryRoots.create({
      name: "Uploads",
      path: "D:\\hum-uploads",
      kind: "uploads",
    });
    expect(db.libraryRoots.list().length).toBe(2);

    // Duplicate path rejected with CONFLICT.
    expect(() =>
      db.libraryRoots.create({
        name: "Duplicate Path",
        path: "D:\\Music",
        kind: "watched",
      }),
    ).toThrow(HumDatabaseError);

    // SmartPlaylist CRUD with nested RuleGroup.
    const playlist = db.smartPlaylists.create({
      name: "Late Night Liked",
      ruleGroup: {
        combinator: "and",
        conditions: [{ field: "preference", operator: "equals", value: "liked" }],
        groups: [
          {
            combinator: "or",
            conditions: [
              { field: "genre", operator: "contains", value: "ambient" },
              { field: "tag", operator: "includes", value: "late-night" },
            ],
            groups: [],
          },
        ],
      },
      sortOrder: { field: "addedAt", direction: "desc" },
      limit: 100,
    });
    expect(SmartPlaylistSchema.parse(playlist)).toEqual(playlist);
    expect(db.smartPlaylists.getById(playlist.id)).toEqual(playlist);

    const updatedPlaylist = db.smartPlaylists.update(playlist.id, {
      name: "Night Focus",
      limit: 50,
    });
    expect(updatedPlaylist?.name).toBe("Night Focus");
    expect(updatedPlaylist?.limit).toBe(50);
    expect(db.smartPlaylists.list().length).toBe(1);
    expect(db.smartPlaylists.delete(playlist.id)).toBe(true);
    expect(db.smartPlaylists.getById(playlist.id)).toBeNull();

    // ScanRun lifecycle.
    const run = db.scanRuns.create({
      libraryRootIds: [watched.id, uploads.id],
    });
    expect(ScanRunSchema.parse(run)).toEqual(run);
    expect(run.status).toBe("running");

    const finished = db.scanRuns.finish(run.id, {
      status: "completed",
      addedCount: 42,
      updatedCount: 3,
      missingCount: 1,
      errorCount: 0,
      errorMessage: null,
    });
    expect(finished).not.toBeNull();
    if (finished) {
      expect(ScanRunSchema.parse(finished)).toEqual(finished);
      expect(finished.addedCount).toBe(42);
    }
    expect(db.scanRuns.listRecent(10).length).toBe(1);

    // Settings key-value upsert & delete.
    expect(db.settings.get("theme")).toBeNull();
    db.settings.set("theme", "dark");
    expect(db.settings.get("theme")).toBe("dark");
    db.settings.set("theme", "oled");
    expect(db.settings.get("theme")).toBe("oled");
    expect(db.settings.delete("theme")).toBe(true);
    expect(db.settings.get("theme")).toBeNull();
  });

  it("rejects path traversal relativePaths and invalid openHumDatabase options at the boundary", () => {
    expect(() => openHumDatabase({ path: "" })).toThrow(HumDatabaseError);

    const db = createMemoryDb();
    const root = db.libraryRoots.create({
      id: "root-sec",
      name: "Security Check",
      path: "D:\\Music",
      kind: "watched",
    });

    const badPaths = ["../escape.mp3", "/etc/passwd", "C:\\Windows\\system.ini", "a/../../b.flac"];
    for (const badPath of badPaths) {
      expect(() =>
        db.tracks.upsertTrack({
          libraryRootId: root.id,
          relativePath: badPath,
          contentHash: "hash-sec",
          codec: "mp3",
          bitrateKbps: 320,
          durationSeconds: 100,
          sizeBytes: 1024,
          mtimeMs: 1000,
          metadata: {
            title: "Unsafe Path Track",
            artist: null,
            album: null,
            albumArtist: null,
            trackNumber: null,
            year: null,
            genres: [],
          },
        }),
      ).toThrow(HumDatabaseError);
    }
  });

  it("exposes a read-only queryClient seam that permits SELECT and rejects mutating SQL", () => {
    const db = createMemoryDb();
    const rows = db.queryClient.prepare("SELECT COUNT(*) AS count FROM tracks").all();
    expect(rows).toEqual([{ count: 0 }]);

    for (const nonSelect of [
      "DELETE FROM tracks",
      "DROP TABLE tracks",
      "UPDATE tracks SET title = 'x'",
      "INSERT INTO tags (id, name, created_at) VALUES ('1', 'x', '2026-01-01T00:00:00.000Z')",
      "PRAGMA foreign_keys = OFF",
    ]) {
      expect(() => db.queryClient.prepare(nonSelect)).toThrow(HumDatabaseError);
    }
  });

  it("persists deduplicated Artwork metadata, updates Track artworkHash, and upgrades v1 schemas idempotently", () => {
    const db = createMemoryDb();
    const root = db.libraryRoots.create({
      id: "root-art",
      name: "Art Library",
      path: "D:\\Music\\Art",
      kind: "watched",
    });

    const hashA = "a".repeat(64);
    const hashB = "b".repeat(64);

    const art = db.artwork.upsert({
      hash: hashA,
      mimeType: "image/jpeg",
      sizeBytes: 12_345,
      createdAt: "2026-12-18T00:00:00.000Z",
    });
    expect(ArtworkSchema.parse(art)).toEqual(art);
    expect(db.artwork.getByHash(hashA)).toEqual(art);
    expect(db.artwork.getByHash(hashB)).toBeNull();

    // Upsert with same hash is idempotent and does not overwrite original metadata.
    const duplicate = db.artwork.upsert({
      hash: hashA,
      mimeType: "image/png",
      sizeBytes: 99_999,
      createdAt: "2026-12-19T00:00:00.000Z",
    });
    expect(duplicate).toEqual(art);

    // Invalid artwork hash fails validation cleanly.
    expect(() => db.artwork.getByHash("../etc/passwd")).toThrow(HumDatabaseError);
    expect(() =>
      db.artwork.upsert({
        hash: "not-hex",
        mimeType: "image/jpeg",
        sizeBytes: 100,
      }),
    ).toThrow(HumDatabaseError);

    const track = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "album/01.mp3",
      contentHash: "sha256-01",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 180,
      sizeBytes: 4000,
      mtimeMs: 1000,
      metadata: {
        title: "Cover Track",
        artist: "Artist",
        album: "Album",
        albumArtist: "Artist",
        trackNumber: 1,
        year: 2026,
        genres: ["Ambient"],
      },
    });
    expect(track.artworkHash).toBeNull();

    const backfilled = db.tracks.setArtworkHash(track.id, hashA);
    expect(backfilled?.artworkHash).toBe(hashA);
    expect(db.tracks.list().items[0]?.artworkHash).toBe(hashA);
    expect(db.tracks.search({ query: "Cover Track" }).items[0]?.artworkHash).toBe(hashA);

    // Re-indexing without specifying artworkHash preserves existing artworkHash.
    const reindexed = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "album/01.mp3",
      contentHash: "sha256-01-v2",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 181,
      sizeBytes: 4005,
      mtimeMs: 2000,
      metadata: {
        title: "Stale",
        artist: null,
        album: null,
        albumArtist: null,
        trackNumber: null,
        year: null,
        genres: [],
      },
    });
    expect(reindexed.artworkHash).toBe(hashA);

    // Explicitly clearing artworkHash updates it to null.
    const cleared = db.tracks.setArtworkHash(track.id, null);
    expect(cleared?.artworkHash).toBeNull();

    // Simulate a v1 database upgraded to 0002_artwork_support (and idempotent re-application).
    const nodeRequire = createRequire(import.meta.url);
    const sqliteMod = nodeRequire("node:sqlite") as {
      readonly DatabaseSync: new (path: string, options?: DatabaseSyncOptions) => DatabaseSync;
    };
    const legacyClient = new sqliteMod.DatabaseSync(":memory:", {
      enableForeignKeyConstraints: true,
    });
    try {
      const migration0001 = HUM_MIGRATIONS[0];
      expect(migration0001?.id).toBe("0001_initial_schema");
      legacyClient.exec(`
        CREATE TABLE __hum_migrations (id TEXT PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL);
      `);
      if (migration0001) {
        legacyClient.exec(migration0001.sql);
        legacyClient
          .prepare("INSERT INTO __hum_migrations (id, applied_at) VALUES (?, ?)")
          .run(migration0001.id, "2026-12-17T00:00:00.000Z");
      }
      legacyClient
        .prepare(
          "INSERT INTO library_roots (id, name, path, kind, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run("r1", "Legacy", "D:\\Legacy", "watched", "2026-12-17T00:00:00.000Z");
      legacyClient
        .prepare(
          `INSERT INTO tracks (
            id, library_root_id, relative_path, content_hash, codec, bitrate_kbps,
            duration_seconds, size_bytes, mtime_ms, title, artist, album, album_artist,
            track_number, year, preference, play_count, added_at, updated_at, missing
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "t1",
          "r1",
          "legacy.mp3",
          "hash-legacy",
          "mp3",
          320,
          120,
          1000,
          500,
          "Legacy Track",
          "Legacy Artist",
          null,
          null,
          null,
          null,
          "neutral",
          0,
          "2026-12-17T00:00:00.000Z",
          "2026-12-17T00:00:00.000Z",
          0,
        );

      const firstUpgrade = runMigrations(legacyClient);
      expect(firstUpgrade.appliedIds).toEqual(HUM_MIGRATIONS.slice(1).map((m) => m.id));

      const upgradedRow = legacyClient
        .prepare("SELECT id, artwork_hash FROM tracks WHERE id = ?")
        .get("t1");
      expect(upgradedRow).toEqual({ id: "t1", artwork_hash: null });

      // Even if __hum_migrations were missing 0002/0003, re-running migrations stays idempotent.
      legacyClient.prepare("DELETE FROM __hum_migrations WHERE id = ?").run("0002_artwork_support");
      legacyClient.prepare("DELETE FROM __hum_migrations WHERE id = ?").run("0003_track_lyrics");
      const reApplied = runMigrations(legacyClient);
      expect(reApplied.appliedIds).toEqual(["0002_artwork_support", "0003_track_lyrics"]);
    } finally {
      legacyClient.close();
    }
  });
});
