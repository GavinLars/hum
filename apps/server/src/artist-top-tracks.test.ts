import { type HumDatabase, openHumDatabase } from "@hum/db";
import { afterEach, describe, expect, it } from "vitest";
import { createArtistPopularityFetcher } from "./artist-popularity-fetcher.js";
import { createAuthenticatedServerApp } from "./test-auth-helpers.js";

const openDatabases: HumDatabase[] = [];

function createTestDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDatabases.push(db);
  return db;
}

function seedArtistCatalog(db: HumDatabase): {
  readonly cruelId: string;
  readonly blankId: string;
  readonly deepCutId: string;
} {
  const root = db.libraryRoots.create({
    name: "Music",
    path: "/music",
    kind: "watched",
  });

  const deepCut = db.tracks.upsertTrack({
    libraryRootId: root.id,
    relativePath: "ts/deep-cut.opus",
    contentHash: "hash-deep",
    codec: "opus",
    bitrateKbps: 160,
    durationSeconds: 200,
    sizeBytes: 1_500_000,
    mtimeMs: 1_700_000_000_000,
    metadata: {
      title: "The Lakes",
      artist: "Taylor Swift",
      album: "folklore",
      albumArtist: "Taylor Swift",
      discNumber: 1,
      trackNumber: 17,
      year: 2020,
      genres: ["Pop"],
    },
  });

  const blank = db.tracks.upsertTrack({
    libraryRootId: root.id,
    relativePath: "ts/blank-space.opus",
    contentHash: "hash-blank",
    codec: "opus",
    bitrateKbps: 160,
    durationSeconds: 231,
    sizeBytes: 1_600_000,
    mtimeMs: 1_700_000_000_000,
    metadata: {
      title: "Blank Space (Taylor's Version)",
      artist: "Taylor Swift",
      album: "1989 (Taylor's Version)",
      albumArtist: "Taylor Swift",
      discNumber: 1,
      trackNumber: 2,
      year: 2023,
      genres: ["Pop"],
    },
  });

  const cruel = db.tracks.upsertTrack({
    libraryRootId: root.id,
    relativePath: "ts/cruel-summer.opus",
    contentHash: "hash-cruel",
    codec: "opus",
    bitrateKbps: 160,
    durationSeconds: 178,
    sizeBytes: 1_400_000,
    mtimeMs: 1_700_000_000_000,
    metadata: {
      title: "Cruel Summer",
      artist: "Taylor Swift",
      album: "Lover",
      albumArtist: "Taylor Swift",
      discNumber: 1,
      trackNumber: 2,
      year: 2019,
      genres: ["Pop"],
    },
  });

  // Featured appearance on another artist's album
  db.tracks.upsertTrack({
    libraryRootId: root.id,
    relativePath: "ha/gasoline.opus",
    contentHash: "hash-gasoline",
    codec: "opus",
    bitrateKbps: 160,
    durationSeconds: 193,
    sizeBytes: 1_450_000,
    mtimeMs: 1_700_000_000_000,
    metadata: {
      title: "Gasoline",
      artist: "HAIM feat. Taylor Swift",
      album: "Women in Music Pt. III",
      albumArtist: "HAIM",
      discNumber: 1,
      trackNumber: 14,
      year: 2021,
      genres: ["Indie"],
    },
  });

  return { cruelId: cruel.id, blankId: blank.id, deepCutId: deepCut.id };
}

afterEach(() => {
  while (openDatabases.length > 0) {
    openDatabases.pop()?.close();
  }
});

describe("@hum/server Artist Top Tracks fetcher & route", () => {
  it("retries on 429/503 with bounded backoff and returns Deezer rankings", async () => {
    let searchAttempts = 0;
    const sleepCalls: number[] = [];

    const fetcher = createArtistPopularityFetcher({
      serverVersion: "0.1.0",
      deezerMinIntervalMs: 0,
      listenBrainzMinIntervalMs: 0,
      baseBackoffMs: 100,
      maxBackoffMs: 500,
      maxRetries: 2,
      random: () => 0,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
      fetchImpl: async (url) => {
        if (url.includes("/search/artist")) {
          searchAttempts += 1;
          if (searchAttempts === 1) {
            return new Response("Rate limited", {
              status: 429,
              headers: { "Retry-After": "1" },
            });
          }
          return new Response(
            JSON.stringify({
              data: [
                { id: 12246, name: "Taylor Swift", nb_fan: 15_000_000 },
                { id: 99999, name: "Taylor Swift Tribute", nb_fan: 50 },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/artist/12246/top")) {
          return new Response(
            JSON.stringify({
              data: [
                { id: 1, title: "Cruel Summer" },
                { id: 2, title: "Blank Space" },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("Not found", { status: 404 });
      },
    });

    const result = await fetcher.fetchArtistTopTracks("Taylor Swift");
    expect(searchAttempts).toBe(2);
    expect(sleepCalls).toEqual([1000]);
    expect(result).toEqual({
      kind: "found",
      source: "deezer",
      entries: [
        { rank: 1, title: "Cruel Summer" },
        { rank: 2, title: "Blank Space" },
      ],
    });
  });

  it("falls back to ListenBrainz Popularity API when Deezer has no match", async () => {
    const fetcher = createArtistPopularityFetcher({
      serverVersion: "0.1.0",
      deezerMinIntervalMs: 0,
      listenBrainzMinIntervalMs: 0,
      maxRetries: 0,
      fetchImpl: async (url) => {
        if (url.includes("api.deezer.com")) {
          return new Response(JSON.stringify({ data: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.includes("musicbrainz.org/ws/2/artist")) {
          return new Response(
            JSON.stringify({
              artists: [{ id: "mbid-ts-1", name: "Taylor Swift", score: 100 }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("api.listenbrainz.org/1/popularity/top-recordings-for-artist/mbid-ts-1")) {
          return new Response(
            JSON.stringify([
              { recording_mbid: "r1", recording_name: "Blank Space", total_listen_count: 500000 },
              { recording_mbid: "r2", recording_name: "Cruel Summer", total_listen_count: 900000 },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("Not found", { status: 404 });
      },
    });

    const result = await fetcher.fetchArtistTopTracks("Taylor Swift");
    expect(result).toEqual({
      kind: "found",
      source: "listenbrainz",
      entries: [
        { rank: 1, title: "Cruel Summer" },
        { rank: 2, title: "Blank Space" },
      ],
    });
  });

  it("enforces per-request AbortSignal timeout and returns transient_error without throwing", async () => {
    let sawAbortSignal = false;
    const fetcher = createArtistPopularityFetcher({
      serverVersion: "0.1.0",
      deezerMinIntervalMs: 0,
      listenBrainzMinIntervalMs: 0,
      timeoutMs: 60,
      maxRetries: 0,
      fetchImpl: async (_url, init) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            sawAbortSignal = true;
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      },
    });

    const result = await fetcher.fetchArtistTopTracks("Taylor Swift");
    expect(sawAbortSignal).toBe(true);
    expect(result).toEqual({ kind: "transient_error" });
  });

  it("lazy-fetches, caches in SQLite, returns Appears On, and falls back to personal plays when offline", async () => {
    const db = createTestDb();
    const { cruelId, blankId, deepCutId } = seedArtistCatalog(db);
    db.tracks.setPreference(deepCutId, "liked");
    db.stats.recordPlayEvent(deepCutId, {
      listenedSeconds: 180,
      completed: true,
      playedAt: "2026-12-20T12:00:00.000Z",
    });

    let externalCalls = 0;
    let offline = true;

    const { app } = await createAuthenticatedServerApp({
      db,
      popularityMinIntervalMs: 0,
      popularityMaxRetries: 0,
      popularityFetch: async (url) => {
        externalCalls += 1;
        if (offline) {
          throw new Error("ENOTFOUND");
        }
        if (url.includes("/search/artist")) {
          return new Response(
            JSON.stringify({ data: [{ id: 12246, name: "Taylor Swift", nb_fan: 1000000 }] }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            data: [
              { id: 1, title: "Cruel Summer" },
              { id: 2, title: "Blank Space" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });

    // 1. Offline: falls back cleanly to personal PlayEvent + liked order and does NOT poison cache.
    const offlineRes = await app.request("/api/artists/top-tracks?artist=Taylor%20Swift");
    expect(offlineRes.status).toBe(200);
    const offlineJson = (await offlineRes.json()) as {
      origin: string;
      cached: boolean;
      items: { rank: number; track: { id: string } }[];
      appearsOn: { album: string }[];
    };
    expect(offlineJson.origin).toBe("library_fallback");
    expect(offlineJson.cached).toBe(false);
    expect(offlineJson.items[0]?.track.id).toBe(deepCutId);
    expect(offlineJson.appearsOn.map((a) => a.album)).toEqual(["Women in Music Pt. III"]);
    expect(db.artistTopTracks.getByArtistKey("Taylor Swift")).toBeNull();

    // 2. Back online: fetches from Deezer, caches in SQLite, returns real-world order.
    offline = false;
    externalCalls = 0;
    const onlineRes = await app.request("/api/artists/top-tracks?artist=Taylor%20Swift");
    expect(onlineRes.status).toBe(200);
    const onlineJson = (await onlineRes.json()) as {
      origin: string;
      cached: boolean;
      items: { rank: number; track: { id: string } }[];
    };
    expect(onlineJson.origin).toBe("deezer");
    expect(onlineJson.cached).toBe(false);
    expect(onlineJson.items.map((item) => item.track.id)).toEqual([cruelId, blankId]);
    expect(externalCalls).toBe(2);

    // 3. Second request hits SQLite cache with zero external network calls.
    externalCalls = 0;
    const cachedRes = await app.request("/api/artists/top-tracks?artist=Taylor%20Swift");
    expect(cachedRes.status).toBe(200);
    const cachedJson = (await cachedRes.json()) as { origin: string; cached: boolean };
    expect(cachedJson.origin).toBe("deezer");
    expect(cachedJson.cached).toBe(true);
    expect(externalCalls).toBe(0);
  });
});
