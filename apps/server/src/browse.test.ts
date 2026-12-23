import { openHumDatabase } from "@hum/db";
import { createHumApiClient } from "@hum/web/api-client";
import { describe, expect, it } from "vitest";
import { createAuthenticatedServerApp } from "./test-auth-helpers.js";

async function createTestServerWithCatalog(trackCount: number) {
  const db = openHumDatabase({ path: ":memory:" });
  const root = db.libraryRoots.create({
    id: "root-api-browse",
    name: "Music",
    path: "/music",
    kind: "watched",
  });

  const batch = [];
  for (let i = 0; i < trackCount; i += 1) {
    const artistIdx = i % 25;
    const albumIdx = Math.floor(i / 25) % 2; // 50 albums
    const trackNum = Math.floor(i / 50) + 1;
    const padded = String(i).padStart(4, "0");
    const artist = `Artist ${String(artistIdx).padStart(2, "0")}`;
    const album = `Album ${String(artistIdx).padStart(2, "0")}-${albumIdx + 1}`;
    batch.push({
      id: `t-${padded}`,
      libraryRootId: root.id,
      relativePath: `a${artistIdx}/t${padded}.flac`,
      contentHash: `hash-${padded}`,
      artworkHash: (artistIdx + 1).toString(16).padStart(64, "b"),
      codec: "flac",
      bitrateKbps: 900,
      durationSeconds: 200,
      sizeBytes: 4_000_000,
      mtimeMs: 1000 + i,
      metadata: {
        title: `Song ${String(trackNum).padStart(2, "0")}`,
        artist,
        album,
        albumArtist: artist,
        trackNumber: trackNum,
        year: 2000 + artistIdx,
        genres: ["Ambient"],
      },
    });
  }
  db.tracks.insertTracksBatch(batch);

  const server = await createAuthenticatedServerApp({ db });
  const client = createHumApiClient({
    baseUrl: "http://hum.local",
    fetchImpl: async (input, init) => {
      const request = new Request(input, init);
      return server.app.fetch(request);
    },
  });

  return { db, server, client };
}

describe("Browse API endpoints & web client contract", () => {
  it("serves paginated /api/albums, /api/artists, and exact artist/album filters on /api/tracks across 1,000+ tracks", async () => {
    const { db, client } = await createTestServerWithCatalog(1050);
    try {
      // Paginate all albums
      const albumsPage1 = await client.listAlbums({
        sortBy: "year",
        sortDirection: "desc",
        limit: 20,
      });
      expect(albumsPage1.totalCount).toBe(50);
      expect(albumsPage1.items).toHaveLength(20);
      expect(albumsPage1.nextCursor).not.toBeNull();
      expect(albumsPage1.items[0]?.year).toBe(2024);

      const albumsPage2 = await client.listAlbums({
        sortBy: "year",
        sortDirection: "desc",
        limit: 20,
        cursor: albumsPage1.nextCursor ?? undefined,
      });
      expect(albumsPage2.items).toHaveLength(20);
      expect(albumsPage2.nextCursor).not.toBeNull();

      // Search & paginate artists
      const artistsPage = await client.listArtists({ sortBy: "trackCount", limit: 10 });
      expect(artistsPage.totalCount).toBe(25);
      expect(artistsPage.items).toHaveLength(10);
      expect(artistsPage.items[0]?.albumCount).toBe(2);
      expect(artistsPage.items[0]?.trackCount).toBe(42);

      const artistSearch = await client.listArtists({ q: "Artist 05" });
      expect(artistSearch.totalCount).toBe(1);
      expect(artistSearch.items[0]?.artist).toBe("Artist 05");

      // Exact album & artist filter on /api/tracks ordered by trackNumber
      const albumTracks = await client.listTracks({
        album: "Album 05-1",
        artist: "Artist 05",
        limit: 50,
      });
      expect(albumTracks.totalCount).toBe(21);
      expect(albumTracks.items.map((t) => t.metadata.trackNumber)).toEqual(
        Array.from({ length: 21 }, (_, idx) => idx + 1),
      );
    } finally {
      db.close();
    }
  });

  it("rejects invalid sortBy query params with 400 VALIDATION_ERROR", async () => {
    const { db, server } = await createTestServerWithCatalog(10);
    try {
      const badAlbumRes = await server.app.request("/api/albums?sortBy=invalid");
      expect(badAlbumRes.status).toBe(400);

      const badArtistRes = await server.app.request("/api/artists?sortBy=invalid");
      expect(badArtistRes.status).toBe(400);
    } finally {
      db.close();
    }
  });

  it("groups featured tracks under primary artist in GET /api/artists and returns all of them via GET /api/tracks?artist=...", async () => {
    const db = openHumDatabase({ path: ":memory:" });
    try {
      const root = db.libraryRoots.create({
        id: "root-primary",
        name: "Music",
        path: "/music",
        kind: "watched",
      });

      db.tracks.insertTracksBatch([
        {
          id: "t-bk-solo",
          libraryRootId: root.id,
          relativePath: "bk/solo.flac",
          contentHash: "h1",
          codec: "flac",
          bitrateKbps: 900,
          durationSeconds: 180,
          sizeBytes: 1000,
          mtimeMs: 1,
          metadata: {
            title: "orange soda",
            artist: "Baby Keem",
            album: "DIE FOR MY BITCH",
            albumArtist: "Baby Keem",
            trackNumber: 1,
            year: 2019,
            genres: ["Hip-Hop"],
          },
        },
        {
          id: "t-bk-feat",
          libraryRootId: root.id,
          relativePath: "bk/feat.flac",
          contentHash: "h2",
          codec: "flac",
          bitrateKbps: 900,
          durationSeconds: 210,
          sizeBytes: 1000,
          mtimeMs: 2,
          metadata: {
            title: "family ties",
            artist: "Baby Keem, Kendrick Lamar",
            album: "The Melodic Blue",
            albumArtist: null,
            trackNumber: 2,
            year: 2021,
            genres: ["Hip-Hop"],
          },
        },
        {
          id: "t-tyler",
          libraryRootId: root.id,
          relativePath: "tyler/earfquake.flac",
          contentHash: "h3",
          codec: "flac",
          bitrateKbps: 900,
          durationSeconds: 190,
          sizeBytes: 1000,
          mtimeMs: 3,
          metadata: {
            title: "EARFQUAKE",
            artist: "Tyler, The Creator",
            album: "IGOR",
            albumArtist: null,
            trackNumber: 2,
            year: 2019,
            genres: ["Hip-Hop"],
          },
        },
      ]);

      const server = await createAuthenticatedServerApp({ db });
      const client = createHumApiClient({
        baseUrl: "http://hum.local",
        fetchImpl: async (input, init) => server.app.fetch(new Request(input, init)),
      });

      const artists = await client.listArtists({ sortBy: "artist", sortDirection: "asc" });
      expect(artists.totalCount).toBe(2);
      expect(artists.items.map((a) => a.artist)).toEqual(["Baby Keem", "Tyler, The Creator"]);
      expect(artists.items[0]?.trackCount).toBe(2);
      expect(artists.items[0]?.albumCount).toBe(2);

      const keemTracks = await client.listTracks({ artist: "Baby Keem" });
      expect(keemTracks.totalCount).toBe(2);
      expect(keemTracks.items.map((t) => t.id).sort()).toEqual(["t-bk-feat", "t-bk-solo"]);

      const tylerTracks = await client.listTracks({ artist: "Tyler, The Creator" });
      expect(tylerTracks.totalCount).toBe(1);
      expect(tylerTracks.items[0]?.id).toBe("t-tyler");
    } finally {
      db.close();
    }
  });

  it("returns distinct library genres with track counts via GET /api/genres and excludes missing tracks by default", async () => {
    const db = openHumDatabase({ path: ":memory:" });
    try {
      const root = db.libraryRoots.create({
        id: "root-genres",
        name: "Music",
        path: "/music",
        kind: "watched",
      });

      db.tracks.insertTracksBatch([
        {
          id: "t-g1",
          libraryRootId: root.id,
          relativePath: "g1.flac",
          contentHash: "hg1",
          codec: "flac",
          bitrateKbps: 900,
          durationSeconds: 180,
          sizeBytes: 1000,
          mtimeMs: 1,
          metadata: {
            title: "Track 1",
            artist: "Artist A",
            album: "Album A",
            albumArtist: "Artist A",
            trackNumber: 1,
            year: 2021,
            genres: ["Hip-Hop", "Electronic"],
          },
        },
        {
          id: "t-g2",
          libraryRootId: root.id,
          relativePath: "g2.flac",
          contentHash: "hg2",
          codec: "flac",
          bitrateKbps: 900,
          durationSeconds: 190,
          sizeBytes: 1000,
          mtimeMs: 2,
          metadata: {
            title: "Track 2",
            artist: "Artist B",
            album: "Album B",
            albumArtist: "Artist B",
            trackNumber: 1,
            year: 2022,
            genres: ["hip-hop", "Ambient"],
          },
        },
        {
          id: "t-g3",
          libraryRootId: root.id,
          relativePath: "g3.flac",
          contentHash: "hg3",
          codec: "flac",
          bitrateKbps: 900,
          durationSeconds: 200,
          sizeBytes: 1000,
          mtimeMs: 3,
          metadata: {
            title: "Track 3",
            artist: "Artist C",
            album: "Album C",
            albumArtist: "Artist C",
            trackNumber: 1,
            year: 2023,
            genres: ["Ambient", "Jazz"],
          },
        },
        {
          id: "t-g4-missing",
          libraryRootId: root.id,
          relativePath: "g4.flac",
          contentHash: "hg4",
          codec: "flac",
          bitrateKbps: 900,
          durationSeconds: 210,
          sizeBytes: 1000,
          mtimeMs: 4,
          metadata: {
            title: "Missing Track",
            artist: "Artist D",
            album: "Album D",
            albumArtist: "Artist D",
            trackNumber: 1,
            year: 2020,
            genres: ["Classical"],
          },
        },
      ]);

      db.tracks.setMissing("t-g4-missing", true);

      const server = await createAuthenticatedServerApp({ db });
      const client = createHumApiClient({
        baseUrl: "http://hum.local",
        fetchImpl: async (input, init) => server.app.fetch(new Request(input, init)),
      });

      const genres = await client.listGenres();
      expect(genres).toEqual([
        { genre: "Ambient", trackCount: 2 },
        { genre: "Hip-Hop", trackCount: 2 },
        { genre: "Electronic", trackCount: 1 },
        { genre: "Jazz", trackCount: 1 },
      ]);

      // includeMissing=true includes genres from missing tracks
      const withMissingRes = await server.app.request("/api/genres?includeMissing=true");
      expect(withMissingRes.status).toBe(200);
      const withMissingJson = (await withMissingRes.json()) as {
        items: Array<{ genre: string; trackCount: number }>;
      };
      expect(withMissingJson.items.map((item) => item.genre)).toContain("Classical");

      // Invalid query param rejected with 400
      const badRes = await server.app.request("/api/genres?includeMissing=maybe");
      expect(badRes.status).toBe(400);
    } finally {
      db.close();
    }
  });
});
