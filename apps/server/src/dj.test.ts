import { type HumDatabase, openHumDatabase } from "@hum/db";
import { DjFeedbackResponseSchema, DjNextSetResponseSchema } from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { IMPERSONATE_COOKIE_NAME } from "./index.js";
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

function seedDjTracks(db: HumDatabase): void {
  const root = db.libraryRoots.create({
    id: "root-dj-http",
    name: "Music",
    path: "/music",
    kind: "watched",
  });
  db.tracks.insertTracksBatch([
    {
      id: "trk-clean-1",
      libraryRootId: root.id,
      relativePath: "clean-1.opus",
      contentHash: "h1",
      codec: "opus",
      bitrateKbps: 192,
      durationSeconds: 200,
      sizeBytes: 4_000_000,
      mtimeMs: 1_700_000_000_001,
      metadata: {
        title: "Clean Glow",
        artist: "Artist One",
        album: "Album One",
        albumArtist: "Artist One",
        trackNumber: 1,
        year: 2024,
        genres: ["ambient", "chill"],
      },
      tags: ["chill", "late-night"],
      contentRating: "clean",
      contentRatingSource: "manual",
    },
    {
      id: "trk-clean-2",
      libraryRootId: root.id,
      relativePath: "clean-2.opus",
      contentHash: "h2",
      codec: "opus",
      bitrateKbps: 192,
      durationSeconds: 210,
      sizeBytes: 4_000_000,
      mtimeMs: 1_700_000_000_002,
      metadata: {
        title: "Quiet Tide",
        artist: "Artist Two",
        album: "Album Two",
        albumArtist: "Artist Two",
        trackNumber: 1,
        year: 2024,
        genres: ["ambient", "downtempo"],
      },
      tags: ["chill", "late-night"],
      contentRating: "clean",
      contentRatingSource: "manual",
    },
    {
      id: "trk-clean-3",
      libraryRootId: root.id,
      relativePath: "clean-3.opus",
      contentHash: "h3",
      codec: "opus",
      bitrateKbps: 192,
      durationSeconds: 205,
      sizeBytes: 4_000_000,
      mtimeMs: 1_700_000_000_003,
      metadata: {
        title: "Velvet Horizon",
        artist: "Artist Three",
        album: "Album Three",
        albumArtist: "Artist Three",
        trackNumber: 1,
        year: 2024,
        genres: ["ambient", "lo-fi"],
      },
      tags: ["chill", "late-night"],
      contentRating: "clean",
      contentRatingSource: "manual",
    },
    {
      id: "trk-explicit-raw",
      libraryRootId: root.id,
      relativePath: "explicit-raw.opus",
      contentHash: "h4",
      codec: "opus",
      bitrateKbps: 192,
      durationSeconds: 190,
      sizeBytes: 4_000_000,
      mtimeMs: 1_700_000_000_004,
      metadata: {
        title: "Uncleaned Explicit",
        artist: "Artist Four",
        album: "Album Four",
        albumArtist: "Artist Four",
        trackNumber: 1,
        year: 2024,
        genres: ["hip-hop"],
      },
      tags: ["hype", "late-night"],
      contentRating: "explicit",
      contentRatingSource: "manual",
    },
    {
      id: "trk-live-unliked",
      libraryRootId: root.id,
      relativePath: "live.opus",
      contentHash: "h5",
      codec: "opus",
      bitrateKbps: 192,
      durationSeconds: 240,
      sizeBytes: 4_000_000,
      mtimeMs: 1_700_000_000_005,
      metadata: {
        title: "Stage Jam (Live at Red Rocks)",
        artist: "Artist Five",
        album: "Live Album",
        albumArtist: "Artist Five",
        trackNumber: 1,
        year: 2024,
        genres: ["rock"],
      },
      tags: ["chill", "late-night"],
      contentRating: "clean",
      contentRatingSource: "manual",
    },
  ]);
}

describe("POST /api/dj/next-set & POST /api/dj/feedback", () => {
  it("scopes DJ generation and feedback per Profile, honors FamilyMode and Hide Live Recordings, and sets Cache-Control: no-store", async () => {
    const db = openTestDb();
    seedDjTracks(db);
    const { app } = await createAuthenticatedServerApp({ db });

    // Enable FamilyMode & Hide Live Recordings on default profile
    db.settings.setFamilyMode(true, "default");
    db.settings.setHideLiveRecordings(true, "default");

    const nextSetRes = await app.request("/api/dj/next-set", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ localHour: 23 }),
    });
    expect(nextSetRes.status).toBe(200);
    expect(nextSetRes.headers.get("Cache-Control")).toBe("no-store");
    const nextSetBody = DjNextSetResponseSchema.parse(await nextSetRes.json());
    expect(nextSetBody.tracks).toHaveLength(3);
    expect(nextSetBody.set.trackIds).not.toContain("trk-explicit-raw");
    expect(nextSetBody.set.trackIds).not.toContain("trk-live-unliked");

    // Record feedback on default profile
    const fbRes = await app.request("/api/dj/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chapterKind: nextSetBody.set.kind,
        event: "early_skip",
        vibeSlug: nextSetBody.set.vibeSlug ?? null,
        artist: "Artist One",
        trackId: "trk-clean-1",
      }),
    });
    expect(fbRes.status).toBe(201);
    expect(fbRes.headers.get("Cache-Control")).toBe("no-store");
    const fbBody = DjFeedbackResponseSchema.parse(await fbRes.json());
    expect(fbBody.feedback.profileId).toBe("default");
    expect(fbBody.feedback.event).toBe("early_skip");

    // Create and select a second profile — feedback stays strictly isolated
    const createProfRes = await app.request("/api/profiles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Brother", avatarColor: "emerald" }),
    });
    expect(createProfRes.status).toBe(201);
    const { profile: brother } = (await createProfRes.json()) as { profile: { id: string } };
    const selectRes = await app.request(`/api/profiles/${encodeURIComponent(brother.id)}/select`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(selectRes.status).toBe(200);
    const profileCookie = selectRes.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect(profileCookie).toContain(`${IMPERSONATE_COOKIE_NAME}=`);

    const brotherFbRes = await app.request("/api/dj/feedback", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: profileCookie,
      },
      body: JSON.stringify({
        chapterKind: "fresh_additions",
        event: "completed",
        trackId: "trk-clean-2",
      }),
    });
    expect(brotherFbRes.status).toBe(201);
    const brotherFb = DjFeedbackResponseSchema.parse(await brotherFbRes.json());
    expect(brotherFb.feedback.profileId).toBe(brother.id);
    expect(db.djFeedback.listRecent("default")).toHaveLength(1);
    expect(db.djFeedback.listRecent(brother.id)).toHaveLength(1);

    // Invalid payloads and forged profileId fields return 400
    const badRes = await app.request("/api/dj/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chapterKind: "not_real", event: "completed" }),
    });
    expect(badRes.status).toBe(400);

    const forgedNextSetRes = await app.request("/api/dj/next-set", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ localHour: 22, profileId: brother.id }),
    });
    expect(forgedNextSetRes.status).toBe(400);

    const forgedFeedbackRes = await app.request("/api/dj/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chapterKind: "fresh_additions",
        event: "completed",
        profileId: brother.id,
      }),
    });
    expect(forgedFeedbackRes.status).toBe(400);
  });
});
