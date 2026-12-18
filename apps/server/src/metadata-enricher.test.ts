import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type HumDatabase, openHumDatabase } from "@hum/db";
import { MetadataEnrichmentStatusSchema } from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_MUSICBRAINZ_MIN_INTERVAL_MS,
  type MetadataEnricherFetchLike,
  SERVER_VERSION,
  createMetadataEnricher,
  createServerApp,
} from "./index.js";

const tempDirs: string[] = [];
const openDatabases: HumDatabase[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function openTestDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDatabases.push(db);
  return db;
}

function jsonResponse(
  payload: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
  });
}

afterEach(async () => {
  while (openDatabases.length > 0) {
    openDatabases.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("MusicBrainz metadata enricher & HTTP endpoints", () => {
  it("resolves original first-release years and canonical genres, preserves custom genres unless overwrite=true, and never touches audio files on disk", async () => {
    const db = openTestDb();
    const watchedDir = await makeTempDir("hum-mb-watched-");

    const file1Path = path.join(watchedDir, "back-in-black.mp3");
    const file2Path = path.join(watchedDir, "welcome-to-the-jungle.mp3");
    const file3Path = path.join(watchedDir, "in-the-end.mp3");
    const file1Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x01, 0x02, 0x03]);
    const file2Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x10, 0x11, 0x12, 0x13]);
    const file3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x20, 0x21, 0x22, 0x23]);

    await writeFile(file1Path, file1Bytes);
    await writeFile(file2Path, file2Bytes);
    await writeFile(file3Path, file3Bytes);

    const root = db.libraryRoots.create({
      name: "Watched Music",
      path: watchedDir,
      kind: "watched",
    });

    const acdcTrack1 = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "back-in-black.mp3",
      contentHash: "hash-acdc-1",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 255,
      sizeBytes: file1Bytes.byteLength,
      mtimeMs: 1000,
      preference: "liked",
      tags: ["classic"],
      metadata: {
        title: "Back In Black",
        artist: "AC/DC",
        album: "Back In Black (2003 Remaster)",
        albumArtist: "AC/DC",
        trackNumber: 6,
        year: 2023,
        genres: ["Music"],
      },
    });

    // Second track on the same album with a featured artist should share the single lookup.
    const acdcTrack2 = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "hells-bells.mp3",
      contentHash: "hash-acdc-2",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 312,
      sizeBytes: 1024,
      mtimeMs: 1000,
      metadata: {
        title: "Hells Bells",
        artist: "AC/DC feat. Live Crowd",
        album: "Back In Black (2003 Remaster)",
        albumArtist: "AC/DC",
        trackNumber: 1,
        year: 2023,
        genres: ["Music"],
      },
    });

    const gnrTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "welcome-to-the-jungle.mp3",
      contentHash: "hash-gnr-1",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 273,
      sizeBytes: file2Bytes.byteLength,
      mtimeMs: 1000,
      metadata: {
        title: "Welcome to the Jungle",
        artist: "Guns N' Roses",
        album: "Appetite For Destruction",
        albumArtist: "Guns N' Roses",
        trackNumber: 1,
        year: 2022,
        genres: ["Workout Classics"],
      },
    });

    const lpTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "in-the-end.mp3",
      contentHash: "hash-lp-1",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 216,
      sizeBytes: file3Bytes.byteLength,
      mtimeMs: 1000,
      metadata: {
        title: "In the End",
        artist: "Linkin Park",
        album: "Hybrid Theory",
        albumArtist: "Linkin Park",
        trackNumber: 8,
        year: 2021,
        genres: [],
      },
    });

    const recordedRequests: Array<{
      url: string;
      userAgent: string | null;
      accept: string | null;
    }> = [];

    const musicBrainzFetch: MetadataEnricherFetchLike = async (input, init) => {
      const headers = new Headers(init?.headers);
      recordedRequests.push({
        url: input,
        userAgent: headers.get("user-agent"),
        accept: headers.get("accept"),
      });

      const parsedUrl = new URL(input);
      const query = parsedUrl.searchParams.get("query") ?? "";

      if (query.includes('releasegroup:"Back In Black"') && query.includes('artist:"AC/DC"')) {
        return jsonResponse({
          "release-groups": [
            {
              score: 98,
              title: "Back In Black",
              "primary-type": "Album",
              "secondary-types": ["Compilation"],
              "first-release-date": "2003-01-01",
              tags: [{ name: "rock", count: 5 }],
            },
            {
              score: 96,
              title: "Back in Black",
              "primary-type": "Album",
              "secondary-types": [],
              "first-release-date": "1980-07-25",
              tags: [
                { name: "australian", count: 22 },
                { name: "80s", count: 15 },
                { name: "hard rock", count: 14 },
                { name: "rock", count: 10 },
                { name: "seen live", count: 7 },
              ],
            },
          ],
        });
      }

      if (
        query.includes('releasegroup:"Appetite For Destruction"') &&
        query.includes('artist:"Guns N\' Roses"')
      ) {
        return jsonResponse({
          "release-groups": [
            {
              score: 100,
              title: "Appetite for Destruction",
              "primary-type": "Album",
              "first-release-date": "1987-07-21",
              tags: [
                { name: "hard rock", count: 12 },
                { name: "rock", count: 8 },
              ],
            },
          ],
        });
      }

      if (
        query.includes('releasegroup:"Hybrid Theory"') &&
        query.includes('artist:"Linkin Park"')
      ) {
        return jsonResponse({
          "release-groups": [
            {
              score: 100,
              title: "Hybrid Theory",
              "primary-type": "Album",
              "first-release-date": "2000-10-24",
              tags: [
                { name: "nu metal", count: 11 },
                { name: "alternative rock", count: 9 },
                { name: "rap metal", count: 6 },
              ],
            },
          ],
        });
      }

      return jsonResponse({ "release-groups": [] });
    };

    const { app, metadataEnricher } = createServerApp({
      db,
      musicBrainzFetch,
      musicBrainzMinIntervalMs: 0,
    });

    // Initial status is idle.
    const idleRes = await app.request("/api/metadata/enrich/status");
    expect(idleRes.status).toBe(200);
    const idleBody = (await idleRes.json()) as { status: unknown };
    const idleStatus = MetadataEnrichmentStatusSchema.parse(idleBody.status);
    expect(idleStatus.state).toBe("idle");
    expect(idleStatus.totalAlbums).toBe(0);

    // Start enrichment (default overwrite: false).
    const startRes = await app.request("/api/metadata/enrich", { method: "POST" });
    expect(startRes.status).toBe(202);

    await metadataEnricher.waitForIdle();

    const statusRes = await app.request("/api/metadata/enrich/status");
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as { status: unknown };
    const completedStatus = MetadataEnrichmentStatusSchema.parse(statusBody.status);

    expect(completedStatus.state).toBe("completed");
    expect(completedStatus.totalAlbums).toBe(3);
    expect(completedStatus.processedAlbums).toBe(3);
    expect(completedStatus.updatedTracks).toBe(4);
    expect(completedStatus.skippedAlbums).toBe(0);
    expect(completedStatus.failedAlbums).toBe(0);
    expect(completedStatus.overwrite).toBe(false);
    expect(completedStatus.startedAt).not.toBeNull();
    expect(completedStatus.finishedAt).not.toBeNull();

    // Only 3 MusicBrainz lookups for 4 tracks (deduplicated per unique primaryArtist + album).
    expect(recordedRequests).toHaveLength(3);
    for (const req of recordedRequests) {
      expect(req.userAgent).toBe(`hum-music-server/${SERVER_VERSION}`);
      expect(req.accept).toBe("application/json");
    }

    // Verify SQLite updates.
    const refreshedAcdc1 = db.tracks.getById(acdcTrack1.id);
    const refreshedAcdc2 = db.tracks.getById(acdcTrack2.id);
    expect(refreshedAcdc1?.metadata.year).toBe(1980);
    expect(refreshedAcdc1?.metadata.genres).toEqual(["Hard Rock", "Rock"]);
    expect(refreshedAcdc1?.preference).toBe("liked");
    expect(refreshedAcdc1?.tags).toEqual(["classic"]);
    expect(refreshedAcdc2?.metadata.year).toBe(1980);
    expect(refreshedAcdc2?.metadata.genres).toEqual(["Hard Rock", "Rock"]);

    const refreshedGnr = db.tracks.getById(gnrTrack.id);
    expect(refreshedGnr?.metadata.year).toBe(1987);
    // Custom genre preserved when overwrite is false!
    expect(refreshedGnr?.metadata.genres).toEqual(["Workout Classics"]);

    const refreshedLp = db.tracks.getById(lpTrack.id);
    expect(refreshedLp?.metadata.year).toBe(2000);
    expect(refreshedLp?.metadata.genres).toEqual(["Metal", "Alternative"]);

    // Now run with overwrite: true -> custom genre IS replaced.
    const overwriteRes = await app.request("/api/metadata/enrich", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ overwrite: true }),
    });
    expect(overwriteRes.status).toBe(202);
    await metadataEnricher.waitForIdle();

    const afterOverwrite = MetadataEnrichmentStatusSchema.parse(
      ((await (await app.request("/api/metadata/enrich/status")).json()) as { status: unknown })
        .status,
    );
    expect(afterOverwrite.overwrite).toBe(true);
    expect(afterOverwrite.updatedTracks).toBe(1);
    expect(afterOverwrite.skippedAlbums).toBe(2);
    expect(db.tracks.getById(gnrTrack.id)?.metadata.genres).toEqual(["Hard Rock", "Rock"]);

    // Original audio files on disk must be byte-for-byte untouched (ADR 002).
    expect(new Uint8Array(await readFile(file1Path))).toEqual(file1Bytes);
    expect(new Uint8Array(await readFile(file2Path))).toEqual(file2Bytes);
    expect(new Uint8Array(await readFile(file3Path))).toEqual(file3Bytes);
  });

  it("enforces >= 1,100ms rate-limiting between consecutive MusicBrainz HTTP requests", async () => {
    const db = openTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    for (const [idx, [artist, album]] of (
      [
        ["AC/DC", "Back In Black"],
        ["Guns N' Roses", "Appetite For Destruction"],
        ["Linkin Park", "Hybrid Theory"],
      ] as const
    ).entries()) {
      db.tracks.upsertTrack({
        libraryRootId: root.id,
        relativePath: `track-${idx}.mp3`,
        contentHash: `hash-${idx}`,
        codec: "mp3",
        bitrateKbps: 320,
        durationSeconds: 200,
        sizeBytes: 1000,
        mtimeMs: 100,
        metadata: {
          title: `Track ${idx}`,
          artist,
          album,
          albumArtist: artist,
          trackNumber: 1,
          year: 2024,
          genres: ["Music"],
        },
      });
    }

    let virtualClockMs = 10_000;
    const sleepCalls: number[] = [];
    const requestTimestamps: number[] = [];

    const enricher = createMetadataEnricher({
      db,
      serverVersion: SERVER_VERSION,
      nowMs: () => virtualClockMs,
      sleep: async (ms) => {
        sleepCalls.push(ms);
        virtualClockMs += ms;
      },
      fetchImpl: async () => {
        requestTimestamps.push(virtualClockMs);
        // Simulate fast 40ms MusicBrainz HTTP round-trip.
        virtualClockMs += 40;
        return jsonResponse({
          "release-groups": [
            {
              score: 100,
              title: "Album",
              "primary-type": "Album",
              "first-release-date": "1995",
              tags: [{ name: "rock", count: 5 }],
            },
          ],
        });
      },
    });

    const started = enricher.start();
    expect(started.state).toBe("running");
    await enricher.waitForIdle();

    expect(requestTimestamps).toHaveLength(3);
    expect(sleepCalls).toHaveLength(2);
    for (let i = 1; i < requestTimestamps.length; i += 1) {
      const prev = requestTimestamps[i - 1] ?? 0;
      const curr = requestTimestamps[i] ?? 0;
      expect(curr - prev).toBeGreaterThanOrEqual(DEFAULT_MUSICBRAINZ_MIN_INTERVAL_MS);
    }
  });

  it("deduplicates concurrent start calls, retries 503 politely once, and counts skipped & failed albums accurately", async () => {
    const db = openTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    const albums: readonly (readonly [string, string])[] = [
      ["Alpha Band", "Flaky Album"],
      ["Beta Band", "Unknown Album"],
      ["Gamma Band", "Server Error Album"],
    ];

    for (const [idx, [artist, album]] of albums.entries()) {
      db.tracks.upsertTrack({
        libraryRootId: root.id,
        relativePath: `album-${idx}.mp3`,
        contentHash: `hash-${idx}`,
        codec: "mp3",
        bitrateKbps: 320,
        durationSeconds: 180,
        sizeBytes: 1000,
        mtimeMs: 100,
        metadata: {
          title: `Track ${idx}`,
          artist,
          album,
          albumArtist: artist,
          trackNumber: 1,
          year: 2024,
          genres: ["Music"],
        },
      });
    }

    let releaseFirstRequest: () => void = () => undefined;
    const firstRequestGate = new Promise<void>((resolve) => {
      releaseFirstRequest = resolve;
    });
    let flakyAttempts = 0;
    let totalCalls = 0;

    const musicBrainzFetch: MetadataEnricherFetchLike = async (input) => {
      totalCalls += 1;
      const query = new URL(input).searchParams.get("query") ?? "";

      if (query.includes("Flaky Album")) {
        flakyAttempts += 1;
        if (flakyAttempts === 1) {
          await firstRequestGate;
          return new Response("Rate limit exceeded", {
            status: 503,
            headers: { "Retry-After": "2" },
          });
        }
        return jsonResponse({
          "release-groups": [
            {
              score: 95,
              title: "Flaky Album",
              "primary-type": "Album",
              "first-release-date": "1994-03-08",
              tags: [{ name: "indie rock", count: 8 }],
            },
          ],
        });
      }

      if (query.includes("Unknown Album")) {
        return jsonResponse({
          "release-groups": [
            {
              score: 40, // Below confidence threshold -> skipped.
              title: "Unrelated",
              "primary-type": "Album",
              "first-release-date": "1970",
              tags: [{ name: "jazz", count: 3 }],
            },
          ],
        });
      }

      return new Response("Internal Server Error", { status: 500 });
    };

    const { app, metadataEnricher } = createServerApp({
      db,
      musicBrainzFetch,
      musicBrainzMinIntervalMs: 0,
      musicBrainzSleep: async () => undefined,
    });

    const firstStart = await app.request("/api/metadata/enrich", { method: "POST" });
    expect(firstStart.status).toBe(202);

    // Second POST while running must deduplicate rather than starting a second batch.
    const secondStart = await app.request("/api/metadata/enrich", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ overwrite: true }),
    });
    expect(secondStart.status).toBe(202);
    const secondStatus = MetadataEnrichmentStatusSchema.parse(
      ((await secondStart.json()) as { status: unknown }).status,
    );
    expect(secondStatus.state).toBe("running");
    expect(secondStatus.overwrite).toBe(false);

    releaseFirstRequest();
    await metadataEnricher.waitForIdle();

    const finalStatus = MetadataEnrichmentStatusSchema.parse(
      ((await (await app.request("/api/metadata/enrich/status")).json()) as { status: unknown })
        .status,
    );

    expect(finalStatus.state).toBe("completed");
    expect(finalStatus.totalAlbums).toBe(3);
    expect(finalStatus.processedAlbums).toBe(3);
    expect(finalStatus.updatedTracks).toBe(1);
    expect(finalStatus.skippedAlbums).toBe(1);
    expect(finalStatus.failedAlbums).toBe(1);
    // 1 initial 503 + 1 retry + 1 not_found + 1 500 = 4 HTTP calls total (no duplicate batch).
    expect(totalCalls).toBe(4);
  });

  it("completes immediately with HTTP 200 on an empty library and enforces auth & body validation", async () => {
    const db = openTestDb();
    const { app } = createServerApp({
      db,
      auth: { passphrase: "top-secret-passphrase" },
      musicBrainzFetch: async () => {
        throw new Error("should not be called for empty library");
      },
    });

    // Unauthenticated requests are rejected with 401.
    expect((await app.request("/api/metadata/enrich/status")).status).toBe(401);
    expect((await app.request("/api/metadata/enrich", { method: "POST" })).status).toBe(401);

    // Authenticate.
    const loginRes = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passphrase: "top-secret-passphrase" }),
    });
    expect(loginRes.status).toBe(200);
    const cookie = (loginRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    // Invalid body rejected with 400.
    const badBodyRes = await app.request("/api/metadata/enrich", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ overwrite: "yes" }),
    });
    expect(badBodyRes.status).toBe(400);

    // Empty library completes immediately with HTTP 200.
    const emptyRes = await app.request("/api/metadata/enrich", {
      method: "POST",
      headers: { Cookie: cookie },
    });
    expect(emptyRes.status).toBe(200);
    const emptyStatus = MetadataEnrichmentStatusSchema.parse(
      ((await emptyRes.json()) as { status: unknown }).status,
    );
    expect(emptyStatus.state).toBe("completed");
    expect(emptyStatus.totalAlbums).toBe(0);
    expect(emptyStatus.processedAlbums).toBe(0);
  });
});
