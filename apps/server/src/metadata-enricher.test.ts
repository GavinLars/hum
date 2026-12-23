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
import {
  TEST_ADMIN_PASSWORD,
  TEST_ADMIN_USERNAME,
  createAuthenticatedServerApp,
  seedAdminSession,
} from "./test-auth-helpers.js";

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

    const { app, metadataEnricher } = await createAuthenticatedServerApp({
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

      if (query.includes("Unknown Album") || query.includes("Track 1")) {
        if (input.includes("/ws/2/release?")) {
          return jsonResponse({ releases: [] });
        }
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

    const { app, metadataEnricher } = await createAuthenticatedServerApp({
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
    expect(finalStatus.attempted).toBe(3);
    expect(finalStatus.enriched).toBe(1);
    expect(finalStatus.stillMissed).toBe(2);
    expect(finalStatus.updatedTracks).toBe(1);
    expect(finalStatus.skippedAlbums).toBe(1);
    expect(finalStatus.failedAlbums).toBe(1);
    // 1 initial 503 + 1 retry + 1 release-group not_found + 2 release fallbacks (album + single track) + 1 HTTP 500 = 6 HTTP calls total (no duplicate batch).
    expect(totalCalls).toBe(6);
  });

  it("retries 429, 503, and transient network errors with jittered exponential backoff and Retry-After up to bounded maxRetries", async () => {
    const db = openTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "recovering/01.mp3",
      contentHash: "hash-rec-1",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 200,
      sizeBytes: 1000,
      mtimeMs: 100,
      metadata: {
        title: "Track A",
        artist: "Alpha Band",
        album: "Recovering Album",
        albumArtist: "Alpha Band",
        trackNumber: 1,
        year: 2024,
        genres: ["Music"],
      },
    });
    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "exhausted/01.mp3",
      contentHash: "hash-exh-1",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 200,
      sizeBytes: 1000,
      mtimeMs: 100,
      metadata: {
        title: "Track B",
        artist: "Beta Band",
        album: "Always Throttled",
        albumArtist: "Beta Band",
        trackNumber: 1,
        year: 2024,
        genres: ["Music"],
      },
    });

    let virtualClockMs = 50_000;
    const sleepDurations: number[] = [];
    const requestTimestamps: number[] = [];
    let alphaCalls = 0;
    let betaCalls = 0;

    const enricher = createMetadataEnricher({
      db,
      serverVersion: SERVER_VERSION,
      minRequestIntervalMs: 1100,
      maxRetries: 3,
      baseBackoffMs: 1500,
      maxBackoffMs: 30_000,
      random: () => 0.4, // +10% jitter (0.4 * 0.25 = 0.1)
      nowMs: () => virtualClockMs,
      sleep: async (ms) => {
        sleepDurations.push(ms);
        virtualClockMs += ms;
      },
      fetchImpl: async (input) => {
        requestTimestamps.push(virtualClockMs);
        virtualClockMs += 20;
        const query = new URL(input).searchParams.get("query") ?? "";

        if (query.includes("Recovering Album")) {
          alphaCalls += 1;
          if (alphaCalls === 1) {
            return new Response("Too Many Requests", {
              status: 429,
              headers: { "Retry-After": "4" },
            });
          }
          if (alphaCalls === 2) {
            return new Response("Service Unavailable", { status: 503 });
          }
          if (alphaCalls === 3) {
            throw new TypeError("fetch failed: ECONNRESET");
          }
          return jsonResponse({
            "release-groups": [
              {
                score: 100,
                title: "Recovering Album",
                "primary-type": "Album",
                "first-release-date": "2001-05-01",
                tags: [{ name: "rock", count: 9 }],
              },
            ],
          });
        }

        betaCalls += 1;
        return new Response("Rate limit exceeded", { status: 503 });
      },
    });

    enricher.start();
    await enricher.waitForIdle();

    const status = enricher.getStatus();
    expect(status.state).toBe("completed");
    expect(status.attempted).toBe(2);
    expect(status.enriched).toBe(1);
    expect(status.stillMissed).toBe(1);
    expect(status.failedAlbums).toBe(1);
    expect(status.updatedTracks).toBe(1);

    // Alpha succeeded on attempt 4 (initial + 3 retries); Beta stopped at maxRetries + 1 = 4 calls.
    expect(alphaCalls).toBe(4);
    expect(betaCalls).toBe(4);

    // Verify Retry-After (4000ms) and jittered exponential backoff (3300ms, 6600ms) were honored.
    expect(sleepDurations).toContain(4000);
    expect(sleepDurations).toContain(3300); // 1500 * 2^1 * 1.1 = 3300
    expect(sleepDurations).toContain(6600); // 1500 * 2^2 * 1.1 = 6600

    // Every consecutive request respected >= 1,100ms minimum spacing.
    for (let i = 1; i < requestTimestamps.length; i += 1) {
      const prev = requestTimestamps[i - 1] ?? 0;
      const curr = requestTimestamps[i] ?? 0;
      expect(curr - prev).toBeGreaterThanOrEqual(1100);
    }
  });

  it("normalizes noise suffixes and falls back to /ws/2/release lookup when release-group returns zero hits while preserving original TrackMetadata", async () => {
    const db = openTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    const editionTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "lp/01.mp3",
      contentHash: "hash-edition",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 200,
      sizeBytes: 1000,
      mtimeMs: 100,
      metadata: {
        title: "Numb (Official Video)",
        artist: "Linkin Park - Topic",
        album: "Meteora (Remastered 2011) [Explicit]",
        albumArtist: "Linkin Park - Topic",
        trackNumber: 1,
        year: 2023,
        genres: ["Music"],
      },
    });

    const singleTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "single/01.mp3",
      contentHash: "hash-single",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 195,
      sizeBytes: 1000,
      mtimeMs: 100,
      metadata: {
        title: "Sunflower (feat. Swae Lee) [Explicit]",
        artist: "Post Malone (feat. Swae Lee)",
        album: "Spider-Man Playlist Rip (Bonus Track Version)",
        albumArtist: null,
        trackNumber: 1,
        year: 2024,
        genres: ["Music"],
      },
    });

    const requestedUrls: string[] = [];
    const enricher = createMetadataEnricher({
      db,
      serverVersion: SERVER_VERSION,
      minRequestIntervalMs: 0,
      sleep: async () => undefined,
      fetchImpl: async (input) => {
        requestedUrls.push(input);
        const parsed = new URL(input);
        const query = parsed.searchParams.get("query") ?? "";

        // Meteora: release-group returns 0 hits -> fallback to /ws/2/release by cleaned album title succeeds.
        if (
          parsed.pathname === "/ws/2/release" &&
          query.includes('release:"Meteora"') &&
          query.includes('artist:"Linkin Park"')
        ) {
          return jsonResponse({
            releases: [
              {
                score: 96,
                title: "Meteora",
                date: "2003-03-25",
                "release-group": {
                  title: "Meteora",
                  "primary-type": "Album",
                  "first-release-date": "2003-03-25",
                  tags: [{ name: "nu metal", count: 14 }],
                },
              },
            ],
          });
        }

        // Single: release-group and album release return 0 hits -> fallback to /ws/2/release by cleaned track title succeeds.
        if (
          parsed.pathname === "/ws/2/release" &&
          query.includes('release:"Sunflower"') &&
          query.includes('artist:"Post Malone"')
        ) {
          return jsonResponse({
            releases: [
              {
                score: 95,
                title: "Sunflower",
                date: "2018-10-18",
                "release-group": {
                  title: "Sunflower",
                  "primary-type": "Single",
                  "first-release-date": "2018-10-18",
                  tags: [{ name: "hip-hop", count: 10 }],
                },
              },
            ],
          });
        }

        return jsonResponse(
          parsed.pathname === "/ws/2/release" ? { releases: [] } : { "release-groups": [] },
        );
      },
    });

    enricher.start();
    await enricher.waitForIdle();

    const status = enricher.getStatus();
    expect(status.attempted).toBe(2);
    expect(status.enriched).toBe(2);
    expect(status.stillMissed).toBe(0);
    expect(status.updatedTracks).toBe(2);

    // Original album/artist/title strings in SQLite must remain untouched.
    const refreshedEdition = db.tracks.getById(editionTrack.id);
    expect(refreshedEdition?.metadata.album).toBe("Meteora (Remastered 2011) [Explicit]");
    expect(refreshedEdition?.metadata.artist).toBe("Linkin Park - Topic");
    expect(refreshedEdition?.metadata.year).toBe(2003);
    expect(refreshedEdition?.metadata.genres).toEqual(["Metal"]);

    const refreshedSingle = db.tracks.getById(singleTrack.id);
    expect(refreshedSingle?.metadata.title).toBe("Sunflower (feat. Swae Lee) [Explicit]");
    expect(refreshedSingle?.metadata.album).toBe("Spider-Man Playlist Rip (Bonus Track Version)");
    expect(refreshedSingle?.metadata.year).toBe(2018);
    expect(refreshedSingle?.metadata.genres).toEqual(["Hip-Hop"]);

    expect(requestedUrls.some((url) => url.includes("/ws/2/release?"))).toBe(true);
  });

  it("supports retryMissed=true to query only previously missed/un-enriched albums and report { attempted, enriched, stillMissed }", async () => {
    const db = openTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    // Already enriched -> must NOT be queried in retryMissed mode.
    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "done/01.mp3",
      contentHash: "hash-done",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 200,
      sizeBytes: 1000,
      mtimeMs: 100,
      metadata: {
        title: "Back In Black",
        artist: "AC/DC",
        album: "Back In Black",
        albumArtist: "AC/DC",
        trackNumber: 1,
        year: 1980,
        genres: ["Hard Rock"],
      },
    });

    // Missed #1: generic genre -> will be enriched on retry.
    const missedTrack1 = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "missed1/01.mp3",
      contentHash: "hash-missed-1",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 210,
      sizeBytes: 1000,
      mtimeMs: 100,
      metadata: {
        title: "Them Bones",
        artist: "Alice In Chains",
        album: "Dirt (Deluxe Edition)",
        albumArtist: "Alice In Chains",
        trackNumber: 1,
        year: 2017,
        genres: ["Music"],
      },
    });

    // Missed #2: generic genre -> still not found on retry.
    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "missed2/01.mp3",
      contentHash: "hash-missed-2",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 180,
      sizeBytes: 1000,
      mtimeMs: 100,
      metadata: {
        title: "Obscure Demo",
        artist: "Unknown Garage Band",
        album: "Basement Tape",
        albumArtist: "Unknown Garage Band",
        trackNumber: 1,
        year: 2024,
        genres: ["Music"],
      },
    });

    const queriedStrings: string[] = [];
    const { app, metadataEnricher } = await createAuthenticatedServerApp({
      db,
      musicBrainzMinIntervalMs: 0,
      musicBrainzSleep: async () => undefined,
      musicBrainzFetch: async (input) => {
        const parsed = new URL(input);
        const query = parsed.searchParams.get("query") ?? "";
        queriedStrings.push(query);

        if (
          parsed.pathname === "/ws/2/release-group" &&
          query.includes('releasegroup:"Dirt"') &&
          query.includes('artist:"Alice In Chains"')
        ) {
          return jsonResponse({
            "release-groups": [
              {
                score: 100,
                title: "Dirt",
                "primary-type": "Album",
                "first-release-date": "1992-09-29",
                tags: [{ name: "grunge", count: 18 }],
              },
            ],
          });
        }

        return jsonResponse(
          parsed.pathname === "/ws/2/release" ? { releases: [] } : { "release-groups": [] },
        );
      },
    });

    const res = await app.request("/api/metadata/enrich", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ retryMissed: true }),
    });
    expect(res.status).toBe(202);
    await metadataEnricher.waitForIdle();

    const finalStatus = MetadataEnrichmentStatusSchema.parse(
      ((await (await app.request("/api/metadata/enrich/status")).json()) as { status: unknown })
        .status,
    );

    expect(finalStatus.state).toBe("completed");
    expect(finalStatus.retryMissed).toBe(true);
    expect(finalStatus.totalAlbums).toBe(2);
    expect(finalStatus.attempted).toBe(2);
    expect(finalStatus.enriched).toBe(1);
    expect(finalStatus.stillMissed).toBe(1);
    expect(finalStatus.updatedTracks).toBe(1);

    // Already-enriched album (AC/DC - Back In Black) must NEVER be queried.
    expect(queriedStrings.some((q) => q.includes("Back In Black"))).toBe(false);
    expect(db.tracks.getById(missedTrack1.id)?.metadata.year).toBe(1992);
    expect(db.tracks.getById(missedTrack1.id)?.metadata.genres).toEqual(["Grunge"]);
  });

  it("completes immediately with HTTP 200 on an empty library and enforces auth & body validation", async () => {
    const db = openTestDb();
    const { app } = createServerApp({
      db,
      musicBrainzFetch: async () => {
        throw new Error("should not be called for empty library");
      },
    });
    await seedAdminSession(db);

    // Unauthenticated requests are rejected with 401.
    expect((await app.request("/api/metadata/enrich/status")).status).toBe(401);
    expect((await app.request("/api/metadata/enrich", { method: "POST" })).status).toBe(401);

    // Authenticate.
    const loginRes = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: TEST_ADMIN_USERNAME, password: TEST_ADMIN_PASSWORD }),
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

  it("backfills missing trackNumbers from MusicBrainz release tracklists so albums sort in true track order", async () => {
    const db = openTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    // Alphabetically "Back In Black" comes before "Hells Bells",
    // but true album order is: 1. Hells Bells, 6. Back In Black.
    const backInBlack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "acdc/back-in-black.opus",
      contentHash: "hash-bib",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 255,
      sizeBytes: 3_000_000,
      mtimeMs: 1000,
      metadata: {
        title: "Back In Black",
        artist: "AC/DC",
        album: "Back In Black",
        albumArtist: "AC/DC",
        trackNumber: null,
        year: null,
        genres: [],
      },
    });
    const hellsBells = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "acdc/hells-bells.opus",
      contentHash: "hash-hb",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 312,
      sizeBytes: 3_500_000,
      mtimeMs: 1001,
      metadata: {
        title: "Hells Bells",
        artist: "AC/DC",
        album: "Back In Black",
        albumArtist: "AC/DC",
        trackNumber: null,
        year: null,
        genres: [],
      },
    });
    const shootToThrill = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "acdc/shoot-to-thrill.opus",
      contentHash: "hash-stt",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 317,
      sizeBytes: 3_600_000,
      mtimeMs: 1002,
      metadata: {
        title: "Shoot to Thrill",
        artist: "AC/DC",
        album: "Back In Black",
        albumArtist: "AC/DC",
        trackNumber: 2, // Already populated -> must stay 2
        year: null,
        genres: [],
      },
    });

    const requestedUrls: string[] = [];
    const enricher = createMetadataEnricher({
      db,
      serverVersion: SERVER_VERSION,
      minRequestIntervalMs: 0,
      fetchImpl: async (input) => {
        requestedUrls.push(input);
        const parsedUrl = new URL(input);
        if (parsedUrl.pathname.endsWith("/ws/2/release-group")) {
          return jsonResponse({
            "release-groups": [
              {
                id: "rg-back-in-black",
                score: 100,
                title: "Back in Black",
                "primary-type": "Album",
                "first-release-date": "1980-07-25",
                tags: [{ name: "hard rock", count: 15 }],
              },
            ],
          });
        }
        if (
          parsedUrl.pathname.endsWith("/ws/2/release") &&
          parsedUrl.searchParams.get("release-group") === "rg-back-in-black"
        ) {
          return jsonResponse({
            releases: [
              {
                id: "rel-official-bib",
                status: "Official",
                media: [
                  {
                    position: 1,
                    tracks: [
                      { position: 1, title: "Hells Bells" },
                      { position: 2, title: "Shoot to Thrill" },
                      { position: 6, title: "Back in Black" },
                    ],
                  },
                ],
              },
            ],
          });
        }
        return jsonResponse({});
      },
    });

    enricher.start();
    await enricher.waitForIdle();

    expect(requestedUrls).toHaveLength(2);
    expect(db.tracks.getById(hellsBells.id)?.metadata.trackNumber).toBe(1);
    expect(db.tracks.getById(hellsBells.id)?.metadata.discNumber).toBe(1);
    expect(db.tracks.getById(shootToThrill.id)?.metadata.trackNumber).toBe(2);
    expect(db.tracks.getById(backInBlack.id)?.metadata.trackNumber).toBe(6);

    // Verify album track listing now returns true album track order instead of alphabetical order.
    const albumTracks = db.tracks.list({
      album: "Back In Black",
      sortBy: "trackNumber",
      sortDirection: "asc",
    });
    expect(albumTracks.items.map((track) => track.metadata.title)).toEqual([
      "Hells Bells",
      "Shoot to Thrill",
      "Back In Black",
    ]);
  });
});
