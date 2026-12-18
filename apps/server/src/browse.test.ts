import { openHumDatabase } from "@hum/db";
import { createHumApiClient } from "@hum/web/api-client";
import { describe, expect, it } from "vitest";
import { createServerApp } from "./app.js";

function createTestServerWithCatalog(trackCount: number) {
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

  const server = createServerApp({ db });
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
    const { db, client } = createTestServerWithCatalog(1050);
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
    const { db, server } = createTestServerWithCatalog(10);
    try {
      const badAlbumRes = await server.app.request("/api/albums?sortBy=invalid");
      expect(badAlbumRes.status).toBe(400);

      const badArtistRes = await server.app.request("/api/artists?sortBy=invalid");
      expect(badArtistRes.status).toBe(400);
    } finally {
      db.close();
    }
  });
});
