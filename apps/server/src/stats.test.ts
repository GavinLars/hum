import { type HumDatabase, openHumDatabase } from "@hum/db";
import { ListeningRecapSchema, PlayEventSchema, RecapRangeSchema } from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { createServerApp } from "./index.js";

const openDatabases: HumDatabase[] = [];

function openTestDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDatabases.push(db);
  return db;
}

afterEach(() => {
  while (openDatabases.length > 0) {
    openDatabases.pop()?.close();
  }
});

describe("@hum/server PlayEvents & Recap Stats API", () => {
  it("ingests PlayEvents, enforces thresholds & validation, and returns accurate ListeningRecap across ranges", async () => {
    const db = openTestDb();
    const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });

    const trackA = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "a.flac",
      contentHash: "hash-a",
      codec: "flac",
      bitrateKbps: 1000,
      durationSeconds: 220,
      sizeBytes: 20_000_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Dayvan Cowboy",
        artist: "Boards of Canada",
        album: "The Campfire Headphase",
        albumArtist: "Boards of Canada",
        trackNumber: 1,
        year: 2005,
        genres: ["electronic"],
      },
    });

    const trackB = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "b.mp3",
      contentHash: "hash-b",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 180,
      sizeBytes: 7_000_000,
      mtimeMs: 1_700_000_000_001,
      metadata: {
        title: "Lush",
        artist: "Four Tet",
        album: "New Energy",
        albumArtist: "Four Tet",
        trackNumber: 2,
        year: 2017,
        genres: ["electronic"],
      },
    });

    const { app } = createServerApp({ db });

    // Sub-threshold PlayEvent records listened seconds without incrementing playCount.
    const subRes = await app.request(`/api/tracks/${trackA.id}/play-events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ listenedSeconds: 10, completed: false }),
    });
    expect(subRes.status).toBe(201);
    const subBody = (await subRes.json()) as {
      playEvent: unknown;
      track: { playCount: number };
      countedAsPlay: boolean;
    };
    expect(PlayEventSchema.parse(subBody.playEvent).listenedSeconds).toBe(10);
    expect(subBody.countedAsPlay).toBe(false);
    expect(subBody.track.playCount).toBe(0);

    // Qualified PlayEvents (>= 30s or completed) increment playCount.
    const nowMs = Date.now();
    const recentIso = new Date(nowMs - 2 * 86_400_000).toISOString();
    const twentyDaysAgoIso = new Date(nowMs - 20 * 86_400_000).toISOString();
    const lastYearIso = new Date(
      Date.UTC(new Date(nowMs).getUTCFullYear() - 1, 5, 10),
    ).toISOString();

    const play1 = await app.request(`/api/tracks/${trackA.id}/play-events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ listenedSeconds: 215, completed: true, playedAt: recentIso }),
    });
    expect(play1.status).toBe(201);
    const play1Body = (await play1.json()) as {
      countedAsPlay: boolean;
      track: { playCount: number };
    };
    expect(play1Body.countedAsPlay).toBe(true);
    expect(play1Body.track.playCount).toBe(1);

    const play2 = await app.request(`/api/tracks/${trackB.id}/play-events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ listenedSeconds: 180, completed: true, playedAt: twentyDaysAgoIso }),
    });
    expect(play2.status).toBe(201);

    const playOld = await app.request(`/api/tracks/${trackB.id}/play-events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ listenedSeconds: 500, completed: true, playedAt: lastYearIso }),
    });
    expect(playOld.status).toBe(201);

    // Verify all 4 ranges return schema-valid responses with proper filtering.
    for (const range of RecapRangeSchema.options) {
      const res = await app.request(`/api/stats/recap?range=${range}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      const parsed = ListeningRecapSchema.parse(await res.json());
      expect(parsed.range).toBe(range);
    }

    const recap7d = ListeningRecapSchema.parse(
      await (await app.request("/api/stats/recap?range=7d")).json(),
    );
    expect(recap7d.totalListenedSeconds).toBe(225); // 10s + 215s
    expect(recap7d.totalPlays).toBe(1);
    expect(recap7d.topArtists[0]?.artist).toBe("Boards of Canada");

    const recap30d = ListeningRecapSchema.parse(
      await (await app.request("/api/stats/recap?range=30d")).json(),
    );
    expect(recap30d.totalListenedSeconds).toBe(405); // 225s + 180s
    expect(recap30d.totalPlays).toBe(2);
    expect(recap30d.uniqueArtistsPlayed).toBe(2);

    const recapAll = ListeningRecapSchema.parse(
      await (await app.request("/api/stats/recap?range=all")).json(),
    );
    expect(recapAll.totalListenedSeconds).toBe(905); // 405s + 500s
    expect(recapAll.topArtists[0]?.artist).toBe("Four Tet");
    expect(recapAll.topArtists[0]?.totalListenedSeconds).toBe(680);

    // Validation & 404 boundaries
    const badSeconds = await app.request(`/api/tracks/${trackA.id}/play-events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ listenedSeconds: 0 }),
    });
    expect(badSeconds.status).toBe(400);

    const unknownTrack = await app.request("/api/tracks/does-not-exist/play-events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ listenedSeconds: 45 }),
    });
    expect(unknownTrack.status).toBe(404);

    const badRange = await app.request("/api/stats/recap?range=99d");
    expect(badRange.status).toBe(400);
  });

  it("requires authentication when passphrase auth is enabled", async () => {
    const db = openTestDb();
    const { app } = createServerApp({ db, auth: { passphrase: "top-secret-passphrase" } });

    const recapRes = await app.request("/api/stats/recap?range=7d");
    expect(recapRes.status).toBe(401);

    const postRes = await app.request("/api/tracks/any-id/play-events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ listenedSeconds: 40 }),
    });
    expect(postRes.status).toBe(401);
  });
});
