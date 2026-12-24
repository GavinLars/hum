import { type HumDatabase, openHumDatabase } from "@hum/db";
import { EditorialCollectionDetailResponseSchema, HomeFeedResponseSchema } from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { createAuthenticatedServerApp } from "./test-auth-helpers.js";

const openDbs: HumDatabase[] = [];

function createTestDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDbs.push(db);
  return db;
}

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
});

describe("Home & EditorialCollection HTTP routes", () => {
  it("returns editorialCollections and vibe artistNames on GET /api/home and validates GET /api/home/collections/:id", async () => {
    const db = createTestDb();
    const { app } = await createAuthenticatedServerApp({ db });

    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });

    const t1 = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "daft/one-more-time.opus",
      contentHash: "hash-home-route-1",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 320,
      sizeBytes: 5000,
      mtimeMs: 1000,
      metadata: {
        title: "One More Time",
        artist: "Daft Punk",
        album: "Discovery",
        albumArtist: "Daft Punk",
        trackNumber: 1,
        year: 2001,
        genres: ["electronic", "house"],
      },
    });
    const t2 = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "zach/something-in-the-orange.opus",
      contentHash: "hash-home-route-2",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 228,
      sizeBytes: 4200,
      mtimeMs: 1001,
      metadata: {
        title: "Something in the Orange",
        artist: "Zach Bryan",
        album: "American Heartbreak",
        albumArtist: "Zach Bryan",
        trackNumber: 1,
        year: 2022,
        genres: ["country", "folk"],
      },
    });
    const t3 = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "olivia/vampire.opus",
      contentHash: "hash-home-route-3",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 219,
      sizeBytes: 4100,
      mtimeMs: 1002,
      metadata: {
        title: "vampire",
        artist: "Olivia Rodrigo",
        album: "GUTS",
        albumArtist: "Olivia Rodrigo",
        trackNumber: 3,
        year: 2023,
        genres: ["pop", "rock"],
      },
      contentRating: "explicit",
      contentRatingSource: "tag",
    });

    db.tracks.setPreference(t1.id, "liked");
    db.tracks.attachTag(t1.id, "car");
    db.tracks.attachTag(t2.id, "car");
    db.stats.recordPlayEvent(t1.id, {
      listenedSeconds: 310,
      completed: true,
      playedAt: new Date().toISOString(),
    });
    db.stats.recordPlayEvent(t3.id, {
      listenedSeconds: 210,
      completed: true,
      playedAt: new Date().toISOString(),
    });

    // 1. GET /api/home
    const homeRes = await app.request("/api/home?limit=10");
    expect(homeRes.status).toBe(200);
    expect(homeRes.headers.get("cache-control")).toBe("no-store");
    const homePayload = HomeFeedResponseSchema.parse(await homeRes.json());

    expect(homePayload.editorialCollections.map((c) => c.id)).toEqual([
      "heavy-rotation",
      "your-essentials",
      "unheard-gems",
    ]);
    const heavyCollection = homePayload.editorialCollections.find((c) => c.id === "heavy-rotation");
    expect(heavyCollection?.artistNames).toContain("Daft Punk");
    expect(heavyCollection?.trackCount).toBe(2);

    const carVibe = homePayload.vibes.find((v) => v.vibe.id === "car");
    expect(carVibe?.trackCount).toBeGreaterThanOrEqual(2);
    expect(carVibe?.artistNames).toContain("Daft Punk");
    expect(carVibe?.artistNames).toContain("Zach Bryan");

    // 2. GET /api/home/collections/heavy-rotation honoring ?familyMode=true
    const detailRes = await app.request(
      "/api/home/collections/heavy-rotation?familyMode=true&limit=10",
    );
    expect(detailRes.status).toBe(200);
    expect(detailRes.headers.get("cache-control")).toBe("no-store");
    const detailPayload = EditorialCollectionDetailResponseSchema.parse(await detailRes.json());
    expect(detailPayload.familyMode).toBe(true);
    expect(detailPayload.collection.id).toBe("heavy-rotation");
    expect(detailPayload.tracks.map((t) => t.id)).toEqual([t1.id]);
    expect(detailPayload.tracks.map((t) => t.id)).not.toContain(t3.id);

    // 3. Reject unknown editorial collection id with 400
    const invalidRes = await app.request("/api/home/collections/not-a-real-collection");
    expect(invalidRes.status).toBe(400);
    const invalidBody = (await invalidRes.json()) as { error?: { code?: string } };
    expect(invalidBody.error?.code).toBe("VALIDATION_ERROR");
  });
});
