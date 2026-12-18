import {
  AlbumListSortFieldSchema,
  AlbumSummarySchema,
  ArtistListSortFieldSchema,
  ArtistSummarySchema,
  type SortDirection,
} from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import {
  type HumDatabase,
  HumDatabaseError,
  type UpsertTrackInput,
  openHumDatabase,
} from "./index.js";

const openDbs: HumDatabase[] = [];

function createMemoryDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDbs.push(db);
  return db;
}

afterEach(() => {
  while (openDbs.length > 0) {
    const db = openDbs.pop();
    if (db) {
      db.close();
    }
  }
});

function makeArtworkHash(seed: number): string {
  return seed.toString(16).padStart(64, "a");
}

function seedLargeCatalog(
  db: HumDatabase,
  trackCount: number,
): {
  readonly artistCount: number;
  readonly albumCount: number;
} {
  const root = db.libraryRoots.create({
    id: "root-browse",
    name: "Music",
    path: "/music",
    kind: "watched",
  });

  const artistCount = 40;
  const albumsPerArtist = 3; // 120 distinct albums across 1,200 tracks (10 tracks each)
  const baseMs = Date.parse("2026-01-01T00:00:00.000Z");
  const batch: UpsertTrackInput[] = [];

  for (let i = 0; i < trackCount; i += 1) {
    const artistIdx = i % artistCount;
    const albumIdx = Math.floor(i / artistCount) % albumsPerArtist;
    const trackInAlbum = Math.floor(i / (artistCount * albumsPerArtist)) + 1;
    const padded = String(i).padStart(4, "0");
    const artistName = `Artist ${String(artistIdx).padStart(2, "0")}`;
    const albumName = `${artistName} — Album ${albumIdx + 1}`;
    const year = 1990 + ((artistIdx + albumIdx) % 35);
    const artworkHash = makeArtworkHash(artistIdx * 10 + albumIdx + 1);

    batch.push({
      id: `trk-${padded}`,
      libraryRootId: root.id,
      relativePath: `a${artistIdx}/alb${albumIdx}/t${padded}.flac`,
      contentHash: `hash-${padded}`,
      artworkHash,
      codec: "flac",
      bitrateKbps: 900,
      durationSeconds: 180 + (i % 60),
      sizeBytes: 10_000_000,
      mtimeMs: 1_700_000_000_000 + i,
      metadata: {
        title: `Track ${String(trackInAlbum).padStart(2, "0")} (${padded})`,
        artist: artistName,
        album: albumName,
        albumArtist: artistName,
        trackNumber: trackInAlbum,
        year,
        genres: ["Electronic"],
      },
      addedAt: new Date(baseMs + i * 1000).toISOString(),
    });
  }

  db.tracks.insertTracksBatch(batch);
  return { artistCount, albumCount: artistCount * albumsPerArtist };
}

describe("@hum/db BrowseRepository & Track artist/album filters", () => {
  it("groups, counts, sorts, searches, and paginates accurately across 1,200 tracks", () => {
    const db = createMemoryDb();
    const { artistCount, albumCount } = seedLargeCatalog(db, 1200);

    // Exhaustive album sort matrix + full pagination walk
    const directions: readonly SortDirection[] = ["asc", "desc"];
    for (const sortBy of AlbumListSortFieldSchema.options) {
      for (const sortDirection of directions) {
        const seen = new Set<string>();
        let cursor: string | undefined;
        let pages = 0;

        while (true) {
          const page = db.browse.listAlbums({
            sortBy,
            sortDirection,
            limit: 35,
            cursor,
          });
          expect(page.totalCount).toBe(albumCount);
          for (const item of page.items) {
            AlbumSummarySchema.parse(item);
            expect(seen.has(item.album)).toBe(false);
            seen.add(item.album);
            expect(item.trackCount).toBe(10);
            expect(item.artworkHash).not.toBeNull();
          }
          pages += 1;
          if (!page.nextCursor) {
            break;
          }
          cursor = page.nextCursor;
        }

        expect(seen.size).toBe(albumCount);
        expect(pages).toBe(4);
      }
    }

    // Exhaustive artist sort matrix + full pagination walk
    for (const sortBy of ArtistListSortFieldSchema.options) {
      for (const sortDirection of directions) {
        const seen = new Set<string>();
        let cursor: string | undefined;

        while (true) {
          const page = db.browse.listArtists({
            sortBy,
            sortDirection,
            limit: 15,
            cursor,
          });
          expect(page.totalCount).toBe(artistCount);
          for (const item of page.items) {
            ArtistSummarySchema.parse(item);
            expect(seen.has(item.artist)).toBe(false);
            seen.add(item.artist);
            expect(item.albumCount).toBe(3);
            expect(item.trackCount).toBe(30);
          }
          if (!page.nextCursor) {
            break;
          }
          cursor = page.nextCursor;
        }

        expect(seen.size).toBe(artistCount);
      }
    }

    // Search filtering on albums and artists
    const albumSearch = db.browse.listAlbums({ query: "Artist 07" });
    expect(albumSearch.totalCount).toBe(3);
    expect(albumSearch.items.every((a) => a.artist === "Artist 07")).toBe(true);

    const artistSearch = db.browse.listArtists({ query: "Artist 1" });
    // Matches Artist 10..19 (10 artists)
    expect(artistSearch.totalCount).toBe(10);

    // Exact artist filter on albums
    const artistAlbums = db.browse.listAlbums({ artist: "Artist 00" });
    expect(artistAlbums.totalCount).toBe(3);
    expect(artistAlbums.items.every((a) => a.artist === "Artist 00")).toBe(true);
  });

  it("excludes missing tracks by default, escapes LIKE wildcards, and rejects mismatched cursors", () => {
    const db = createMemoryDb();
    const root = db.libraryRoots.create({
      id: "root-edge",
      name: "Edge",
      path: "/edge",
      kind: "watched",
    });

    db.tracks.insertTracksBatch([
      {
        id: "t-1",
        libraryRootId: root.id,
        relativePath: "a/1.flac",
        contentHash: "h1",
        codec: "flac",
        bitrateKbps: 900,
        durationSeconds: 100,
        sizeBytes: 1000,
        mtimeMs: 1,
        metadata: {
          title: "100% Pure",
          artist: "100%_Artist",
          album: "Album_One",
          albumArtist: null,
          trackNumber: 2,
          year: 2024,
          genres: [],
        },
      },
      {
        id: "t-2",
        libraryRootId: root.id,
        relativePath: "a/2.flac",
        contentHash: "h2",
        codec: "flac",
        bitrateKbps: 900,
        durationSeconds: 200,
        sizeBytes: 1000,
        mtimeMs: 2,
        metadata: {
          title: "Alpha",
          artist: "100%_Artist",
          album: "Album_One",
          albumArtist: null,
          trackNumber: 1,
          year: 2024,
          genres: [],
        },
      },
      {
        id: "t-3",
        libraryRootId: root.id,
        relativePath: "a/3.flac",
        contentHash: "h3",
        codec: "flac",
        bitrateKbps: 900,
        durationSeconds: 150,
        sizeBytes: 1000,
        mtimeMs: 3,
        metadata: {
          title: "Untagged Number",
          artist: "100%_Artist",
          album: "Album_One",
          albumArtist: null,
          trackNumber: null,
          year: 2024,
          genres: [],
        },
      },
      {
        id: "t-missing",
        libraryRootId: root.id,
        relativePath: "a/missing.flac",
        contentHash: "h4",
        codec: "flac",
        bitrateKbps: 900,
        durationSeconds: 300,
        sizeBytes: 1000,
        mtimeMs: 4,
        metadata: {
          title: "Ghost",
          artist: "Ghost Artist",
          album: "Ghost Album",
          albumArtist: null,
          trackNumber: 1,
          year: 2020,
          genres: [],
        },
        missing: true,
      },
      {
        id: "t-other",
        libraryRootId: root.id,
        relativePath: "a/other.flac",
        contentHash: "h5",
        codec: "flac",
        bitrateKbps: 900,
        durationSeconds: 120,
        sizeBytes: 1000,
        mtimeMs: 5,
        metadata: {
          title: "Other",
          artist: "1000XArtist",
          album: "AlbumXOne",
          albumArtist: null,
          trackNumber: 1,
          year: 2022,
          genres: [],
        },
      },
    ]);

    // Missing track excluded by default
    expect(db.browse.listAlbums().totalCount).toBe(2);
    expect(db.browse.listAlbums({ includeMissing: true }).totalCount).toBe(3);

    // Literal % and _ escaping in LIKE search
    const pctSearch = db.browse.listArtists({ query: "100%_" });
    expect(pctSearch.totalCount).toBe(1);
    expect(pctSearch.items[0]?.artist).toBe("100%_Artist");

    const underscoreAlbum = db.browse.listAlbums({ query: "Album_" });
    expect(underscoreAlbum.totalCount).toBe(1);
    expect(underscoreAlbum.items[0]?.album).toBe("Album_One");
    expect(underscoreAlbum.items[0]?.totalDurationSeconds).toBe(450);

    // Exact album filter orders by trackNumber (nulls last), then title
    const albumTracks = db.tracks.list({ album: "Album_One" });
    expect(albumTracks.totalCount).toBe(3);
    expect(albumTracks.items.map((t) => t.id)).toEqual(["t-2", "t-1", "t-3"]);

    // Cursor mismatch rejection
    const firstPage = db.browse.listAlbums({ limit: 1, sortBy: "album" });
    expect(firstPage.nextCursor).not.toBeNull();
    expect(() =>
      db.browse.listAlbums({
        limit: 1,
        sortBy: "year",
        cursor: firstPage.nextCursor ?? undefined,
      }),
    ).toThrow(HumDatabaseError);
  });
});
