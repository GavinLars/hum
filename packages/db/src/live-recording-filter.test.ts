import { afterEach, describe, expect, it } from "vitest";
import { type HumDatabase, openHumDatabase } from "./index.js";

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

describe("Hide Live Recordings persistence & repository filtering", () => {
  it("persists hideLiveRecordings setting in SQLite and defaults to false", () => {
    const db = createMemoryDb();
    expect(db.settings.getHideLiveRecordings()).toBe(false);

    expect(db.settings.setHideLiveRecordings(true)).toBe(true);
    expect(db.settings.getHideLiveRecordings()).toBe(true);

    expect(db.settings.setHideLiveRecordings(false)).toBe(false);
    expect(db.settings.getHideLiveRecordings()).toBe(false);
  });

  it("filters unliked live recordings from tracks, search, albums, artists, and genres while keeping liked live tracks and manual playlists", () => {
    const db = createMemoryDb();
    const root = db.libraryRoots.create({
      id: "root-live",
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    db.tracks.insertTracksBatch([
      {
        id: "studio-1",
        libraryRootId: root.id,
        relativePath: "studio/live-forever.opus",
        contentHash: "h-1",
        codec: "opus",
        bitrateKbps: 160,
        durationSeconds: 240,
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
      },
      {
        id: "live-neutral",
        libraryRootId: root.id,
        relativePath: "live/basket-case.opus",
        contentHash: "h-2",
        codec: "opus",
        bitrateKbps: 160,
        durationSeconds: 180,
        sizeBytes: 1000,
        mtimeMs: 2,
        metadata: {
          title: "Basket Case (Live at Woodstock 1994)",
          artist: "Green Day",
          album: "Dookie",
          albumArtist: "Green Day",
          trackNumber: 2,
          year: 1994,
          genres: ["Punk"],
        },
        preference: "neutral",
      },
      {
        id: "live-liked",
        libraryRootId: root.id,
        relativePath: "live/cigarette-smoke.opus",
        contentHash: "h-3",
        codec: "opus",
        bitrateKbps: 160,
        durationSeconds: 200,
        sizeBytes: 1000,
        mtimeMs: 3,
        metadata: {
          title: "cigarette smoke (live from The Unraveled Tour)",
          artist: "Olivia Rodrigo",
          album: "Unraveled Live Album",
          albumArtist: "Olivia Rodrigo",
          trackNumber: 1,
          year: 2024,
          genres: ["Pop"],
        },
        preference: "liked",
      },
      {
        id: "live-only-album",
        libraryRootId: root.id,
        relativePath: "live/unplugged.opus",
        contentHash: "h-4",
        codec: "opus",
        bitrateKbps: 160,
        durationSeconds: 210,
        sizeBytes: 1000,
        mtimeMs: 4,
        metadata: {
          title: "About a Girl",
          artist: "Nirvana",
          album: "MTV Unplugged in New York",
          albumArtist: "Nirvana",
          trackNumber: 1,
          year: 1994,
          genres: ["Grunge"],
        },
        preference: "neutral",
      },
      {
        id: "live-missing",
        libraryRootId: root.id,
        relativePath: "live/missing.opus",
        contentHash: "h-5",
        codec: "opus",
        bitrateKbps: 160,
        durationSeconds: 190,
        sizeBytes: 1000,
        mtimeMs: 5,
        metadata: {
          title: "Ghost (Live)",
          artist: "Ghost Band",
          album: "Ghost Live",
          albumArtist: "Ghost Band",
          trackNumber: 1,
          year: 2020,
          genres: ["Rock"],
        },
        missing: true,
      },
    ]);

    // Counts exclude missing tracks and separate hidden vs liked live tracks.
    expect(db.tracks.getLiveRecordingCounts()).toEqual({
      hiddenLiveTrackCount: 2,
      likedLiveTrackCount: 1,
    });

    // When off: all 4 non-missing tracks appear.
    expect(db.tracks.list({ hideLiveRecordings: false }).totalCount).toBe(4);
    expect(db.browse.listAlbums({ hideLiveRecordings: false }).totalCount).toBe(4);
    expect(db.browse.listArtists({ hideLiveRecordings: false }).totalCount).toBe(4);

    // When on: studio track + liked live track remain; neutral live tracks are hidden.
    const filteredList = db.tracks.list({ hideLiveRecordings: true });
    expect(filteredList.totalCount).toBe(2);
    expect(filteredList.items.map((t) => t.id).sort()).toEqual(["live-liked", "studio-1"]);

    // Search respects hideLiveRecordings and still returns liked live tracks.
    expect(db.tracks.search({ query: "Basket", hideLiveRecordings: true }).totalCount).toBe(0);
    expect(db.tracks.search({ query: "Basket", hideLiveRecordings: false }).totalCount).toBe(1);
    expect(db.tracks.search({ query: "cigarette", hideLiveRecordings: true }).totalCount).toBe(1);

    // onlyHiddenLive lists only unliked live tracks for the Review drawer.
    const hiddenOnly = db.tracks.list({ onlyHiddenLive: true });
    expect(hiddenOnly.totalCount).toBe(2);
    expect(hiddenOnly.items.map((t) => t.id).sort()).toEqual(["live-neutral", "live-only-album"]);

    // Albums: live-only albums with no liked tracks are hidden; album with liked live track stays.
    const filteredAlbums = db.browse.listAlbums({ hideLiveRecordings: true });
    expect(filteredAlbums.totalCount).toBe(2);
    expect(filteredAlbums.items.map((a) => a.album).sort()).toEqual([
      "Definitely Maybe",
      "Unraveled Live Album",
    ]);

    // Artists: artists whose only tracks are hidden live recordings are hidden.
    const filteredArtists = db.browse.listArtists({ hideLiveRecordings: true });
    expect(filteredArtists.totalCount).toBe(2);
    expect(filteredArtists.items.map((a) => a.artist).sort()).toEqual(["Oasis", "Olivia Rodrigo"]);

    // Genres: genres belonging only to hidden live tracks are excluded.
    const filteredGenres = db.browse.listGenres({ hideLiveRecordings: true });
    expect(filteredGenres.map((g) => g.genre).sort()).toEqual(["Pop", "Rock"]);

    // Manual Playlists always keep tracks the user explicitly added, even if live & unliked.
    const playlist = db.playlists.create({ name: "My Mix" });
    db.playlists.addTracks(playlist.id, ["live-neutral", "studio-1"]);
    const detail = db.playlists.getById(playlist.id);
    expect(detail?.items.map((t) => t.id)).toEqual(["live-neutral", "studio-1"]);

    // Liking a hidden live track immediately moves it from hidden -> visible and updates counts.
    db.tracks.setPreference("live-neutral", "liked");
    expect(db.tracks.getLiveRecordingCounts()).toEqual({
      hiddenLiveTrackCount: 1,
      likedLiveTrackCount: 2,
    });
    expect(db.tracks.list({ hideLiveRecordings: true }).totalCount).toBe(3);
    expect(db.tracks.list({ onlyHiddenLive: true }).items.map((t) => t.id)).toEqual([
      "live-only-album",
    ]);
  });
});
