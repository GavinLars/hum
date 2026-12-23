import { type HumDatabase, openHumDatabase } from "@hum/db";
import {
  DeleteRecapHistoryResultSchema,
  ListeningRecapSchema,
  PlayEventSchema,
  RecapHistoryDaySummarySchema,
  RecapHistoryEventSchema,
  RecapRangeSchema,
} from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { createServerApp } from "./index.js";
import { createAuthenticatedServerApp } from "./test-auth-helpers.js";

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

    const { app } = await createAuthenticatedServerApp({ db });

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

  it("requires authentication on recap and play-event endpoints", async () => {
    const db = openTestDb();
    const { app } = createServerApp({ db });

    const recapRes = await app.request("/api/stats/recap?range=7d");
    expect(recapRes.status).toBe(401);

    const postRes = await app.request("/api/tracks/any-id/play-events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ listenedSeconds: 40 }),
    });
    expect(postRes.status).toBe(401);

    expect((await app.request("/api/recap/history/days")).status).toBe(401);
    expect((await app.request("/api/recap/history/events?day=2026-12-20")).status).toBe(401);
    expect(
      (
        await app.request("/api/recap/history/delete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "day", day: "2026-12-20" }),
        })
      ).status,
    ).toBe(401);
  });

  it("deduplicates duplicate POST /play-events and enforces strict Profile isolation on Recap History routes", async () => {
    const db = openTestDb();
    const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });
    const profileB = db.profiles.create({ name: "Partner", avatarColor: "rose" });

    const track = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "iso.opus",
      contentHash: "hash-iso",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 3_000_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Isolated Anthem",
        artist: "Shared Artist",
        album: "Shared Album",
        albumArtist: "Shared Artist",
        trackNumber: 1,
        year: 2026,
        genres: ["electronic"],
      },
    });

    const { app } = await createAuthenticatedServerApp({ db });

    // Submit identical PlayEvent twice as default profile -> deduplicated to 1 row & playCount === 1
    const payload = {
      listenedSeconds: 180,
      completed: true,
      playedAt: "2026-12-20T14:00:00.000Z",
    };
    const firstRes = await app.request(`/api/tracks/${track.id}/play-events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    expect(firstRes.status).toBe(201);
    const firstBody = (await firstRes.json()) as {
      playEvent: { id: string };
      track: { playCount: number };
    };
    expect(firstBody.track.playCount).toBe(1);

    const dupRes = await app.request(`/api/tracks/${track.id}/play-events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    expect(dupRes.status).toBe(201);
    const dupBody = (await dupRes.json()) as {
      playEvent: { id: string };
      track: { playCount: number };
    };
    expect(dupBody.playEvent.id).toBe(firstBody.playEvent.id);
    expect(dupBody.track.playCount).toBe(1);

    // Select Profile B and capture its signed profile cookie
    const selectB = await app.request(`/api/profiles/${profileB.id}/select`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(selectB.status).toBe(200);
    const profileBCookie = (selectB.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(profileBCookie.length).toBeGreaterThan(0);

    // Profile B sees 0 days and 0 events from default profile
    const daysAsB = await app.request("/api/recap/history/days", {
      headers: { Cookie: profileBCookie },
    });
    expect(daysAsB.status).toBe(200);
    expect(daysAsB.headers.get("Cache-Control")).toBe("no-store");
    expect(await daysAsB.json()).toEqual({ items: [] });

    const eventsAsB = await app.request("/api/recap/history/events?day=2026-12-20", {
      headers: { Cookie: profileBCookie },
    });
    expect(eventsAsB.status).toBe(200);
    expect(eventsAsB.headers.get("Cache-Control")).toBe("no-store");
    expect(await eventsAsB.json()).toEqual({ day: "2026-12-20", items: [] });

    // Profile B cannot delete default profile's PlayEvent by ID or by day
    const delByIdAsB = await app.request("/api/recap/history/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: profileBCookie },
      body: JSON.stringify({ mode: "events", eventIds: [firstBody.playEvent.id] }),
    });
    expect(delByIdAsB.status).toBe(200);
    expect(delByIdAsB.headers.get("Cache-Control")).toBe("no-store");
    expect(DeleteRecapHistoryResultSchema.parse(await delByIdAsB.json())).toEqual({
      deletedCount: 0,
      affectedTrackIds: [],
    });

    const delByDayAsB = await app.request("/api/recap/history/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: profileBCookie },
      body: JSON.stringify({ mode: "day", day: "2026-12-20" }),
    });
    expect(delByDayAsB.status).toBe(200);
    expect(DeleteRecapHistoryResultSchema.parse(await delByDayAsB.json())).toEqual({
      deletedCount: 0,
      affectedTrackIds: [],
    });

    // Default profile still has its PlayEvent intact and can inspect & delete it
    const daysAsDefault = await app.request("/api/recap/history/days");
    expect(daysAsDefault.status).toBe(200);
    expect(daysAsDefault.headers.get("Cache-Control")).toBe("no-store");
    const defaultDaysBody = (await daysAsDefault.json()) as { items: unknown[] };
    expect(defaultDaysBody.items).toHaveLength(1);
    expect(RecapHistoryDaySummarySchema.parse(defaultDaysBody.items[0]).playCount).toBe(1);

    const eventsAsDefault = await app.request("/api/recap/history/events?day=2026-12-20");
    expect(eventsAsDefault.status).toBe(200);
    const defaultEventsBody = (await eventsAsDefault.json()) as { day: string; items: unknown[] };
    expect(defaultEventsBody.items).toHaveLength(1);
    expect(RecapHistoryEventSchema.parse(defaultEventsBody.items[0]).id).toBe(
      firstBody.playEvent.id,
    );

    const delAsDefault = await app.request("/api/recap/history/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "day", day: "2026-12-20", artist: "Shared Artist" }),
    });
    expect(delAsDefault.status).toBe(200);
    expect(DeleteRecapHistoryResultSchema.parse(await delAsDefault.json())).toEqual({
      deletedCount: 1,
      affectedTrackIds: [track.id],
    });
    expect(db.tracks.getById(track.id, "default")?.playCount).toBe(0);

    // Validation boundaries return 400
    expect((await app.request("/api/recap/history/events?day=not-a-date")).status).toBe(400);
    expect((await app.request("/api/recap/history/events?day=2026-02-30")).status).toBe(400);
    expect((await app.request("/api/recap/history/days?limit=9999")).status).toBe(400);
    expect(
      (
        await app.request("/api/recap/history/delete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "events", eventIds: [] }),
        })
      ).status,
    ).toBe(400);
  });
});
