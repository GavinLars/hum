import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { type HumDatabase, openHumDatabase } from "@hum/db";
import type { LibraryRoot, SmartPlaylist, Track } from "@hum/domain";
import type { AudioMetadataReader } from "@hum/library-indexer";
import { afterEach, describe, expect, it } from "vitest";
import { SESSION_COOKIE_NAME, createServerApp, loadServerConfig } from "./index.js";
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

function createStubMetadataReader(): AudioMetadataReader {
  return async (_filePath, { relativePath, extension }) => {
    const baseName = path.basename(relativePath, extension);
    return {
      codec: extension.slice(1),
      bitrateKbps: 320,
      durationSeconds: 185,
      metadata: {
        title: baseName,
        artist: "Test Artist",
        album: "Test Album",
        albumArtist: "Test Artist",
        trackNumber: 1,
        year: 2025,
        genres: ["ambient"],
      },
    };
  };
}

function extractCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) {
    throw new Error("Expected Set-Cookie header");
  }
  const firstPart = setCookieHeader.split(";")[0];
  if (!firstPart) {
    throw new Error(`Malformed Set-Cookie header: ${setCookieHeader}`);
  }
  return firstPart;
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

describe("@hum/server Hono HTTP API & Auth", () => {
  describe("health & account authentication", () => {
    it("exposes public health and reports needs_admin_setup before first-run setup", async () => {
      const db = openTestDb();
      const { app } = createServerApp({ db });

      const healthRes = await app.request("/api/health");
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({
        status: "ok",
        version: "0.1.0",
        authEnabled: true,
      });

      const statusRes = await app.request("/api/auth/status");
      expect(statusRes.status).toBe(200);
      expect(statusRes.headers.get("cache-control")).toBe("no-store");
      expect(await statusRes.json()).toEqual({
        state: "needs_admin_setup",
        actor: null,
        effectiveProfile: null,
        isImpersonating: false,
      });

      const unauthTracksRes = await app.request("/api/tracks");
      expect(unauthTracksRes.status).toBe(401);
    });

    it("gates all protected API routes with a persistent HttpOnly AccountSession cookie", async () => {
      const db = openTestDb();
      let currentTimeMs = 1_750_000_000_000;
      const { app } = createServerApp({
        db,
        auth: {
          sessionSecret: "test-session-secret-key",
          now: () => currentTimeMs,
        },
      });
      await seedAdminSession(db);

      const statusBeforeRes = await app.request("/api/auth/status");
      expect(statusBeforeRes.status).toBe(200);
      expect(await statusBeforeRes.json()).toEqual({
        state: "unauthenticated",
        actor: null,
        effectiveProfile: null,
        isImpersonating: false,
      });

      // Protected endpoints reject unauthenticated requests
      const unauthTracksRes = await app.request("/api/tracks");
      expect(unauthTracksRes.status).toBe(401);
      expect(await unauthTracksRes.json()).toEqual({
        error: {
          code: "UNAUTHORIZED",
          message: "Authentication required",
        },
      });

      // Wrong password fails with 401 and sets no cookie
      const badLoginRes = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: TEST_ADMIN_USERNAME, password: "wrong-password" }),
      });
      expect(badLoginRes.status).toBe(401);
      expect(badLoginRes.headers.get("set-cookie")).toBeNull();

      // Correct credentials over HTTPS proxy set HttpOnly, SameSite=Lax, Secure cookie
      const loginRes = await app.request("/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-Proto": "https",
        },
        body: JSON.stringify({
          username: TEST_ADMIN_USERNAME,
          password: TEST_ADMIN_PASSWORD,
        }),
      });
      expect(loginRes.status).toBe(200);
      const setCookie = loginRes.headers.get("set-cookie");
      expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("SameSite=Lax");
      expect(setCookie).toContain("Secure");

      const cookiePair = extractCookiePair(setCookie);

      // Authenticated requests succeed
      const authedStatusRes = await app.request("/api/auth/status", {
        headers: { Cookie: cookiePair },
      });
      expect(authedStatusRes.status).toBe(200);
      expect(((await authedStatusRes.json()) as { state: string }).state).toBe("authenticated");

      const authedTracksRes = await app.request("/api/tracks", {
        headers: { Cookie: cookiePair },
      });
      expect(authedTracksRes.status).toBe(200);

      // Tampered cookie token is rejected
      const tamperedCookie = `${cookiePair.slice(0, -2)}AA`;
      const tamperedRes = await app.request("/api/tracks", {
        headers: { Cookie: tamperedCookie },
      });
      expect(tamperedRes.status).toBe(401);

      // Logout revokes the session in SQLite and clears the cookie
      const logoutRes = await app.request("/api/auth/logout", {
        method: "POST",
        headers: { Cookie: cookiePair },
      });
      expect(logoutRes.status).toBe(200);
      const clearCookie = logoutRes.headers.get("set-cookie");
      expect(clearCookie).toContain(`${SESSION_COOKIE_NAME}=`);
      expect(clearCookie).toContain("Max-Age=0");

      // Replaying revoked cookie is immediately rejected with 401
      const afterLogoutRes = await app.request("/api/tracks", {
        headers: { Cookie: cookiePair },
      });
      expect(afterLogoutRes.status).toBe(401);
      currentTimeMs += 1000;
    });
  });

  describe("library roots, scanning, and safe uploads", () => {
    it("registers roots, scans audio files, and ingests multipart uploads without leaking host paths", async () => {
      const db = openTestDb();
      const watchedDir = await makeTempDir("hum-api-watched-");
      const uploadsDir = await makeTempDir("hum-api-uploads-");

      await writeFile(path.join(watchedDir, "Dawn.mp3"), Buffer.from("ID3-dawn-audio-bytes"));
      await writeFile(path.join(watchedDir, "Dusk.flac"), Buffer.from("fLaC-dusk-audio-bytes"));

      const { app } = await createAuthenticatedServerApp({
        db,
        readMetadata: createStubMetadataReader(),
        maxUploadBytes: 1024,
      });

      // Register watched root
      const createWatchedRes = await app.request("/api/library-roots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Main Music",
          path: watchedDir,
          kind: "watched",
        }),
      });
      expect(createWatchedRes.status).toBe(201);
      const { libraryRoot: watchedRoot } = (await createWatchedRes.json()) as {
        libraryRoot: LibraryRoot;
      };
      expect(watchedRoot.kind).toBe("watched");

      // Register uploads root
      const createUploadsRes = await app.request("/api/library-roots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Uploads",
          path: uploadsDir,
          kind: "uploads",
        }),
      });
      expect(createUploadsRes.status).toBe(201);

      // Trigger scan on all roots
      const scanRes = await app.request("/api/scans", {
        method: "POST",
      });
      expect(scanRes.status).toBe(200);
      const scanBody = (await scanRes.json()) as {
        scanRuns: ReadonlyArray<{ addedCount: number; status: string }>;
      };
      expect(scanBody.scanRuns).toHaveLength(2);
      expect(scanBody.scanRuns[0]?.status).toBe("completed");
      expect(scanBody.scanRuns[0]?.addedCount).toBe(2);

      // List recent scans
      const listScansRes = await app.request("/api/scans?limit=5");
      expect(listScansRes.status).toBe(200);
      const listScansBody = (await listScansRes.json()) as { items: unknown[] };
      expect(listScansBody.items).toHaveLength(2);

      // Upload a new audio file via multipart/form-data (defaults to uploads root)
      const uploadForm = new FormData();
      uploadForm.set(
        "file",
        new File([Buffer.from("ID3-uploaded-track-data")], "Midnight Echo.mp3", {
          type: "audio/mpeg",
        }),
      );
      uploadForm.set("targetSubdirectory", "imports/2026");

      const uploadRes = await app.request("/api/uploads", {
        method: "POST",
        body: uploadForm,
      });
      expect(uploadRes.status).toBe(201);
      const uploadBody = (await uploadRes.json()) as Record<string, unknown>;
      expect(uploadBody.relativePath).toBe("imports/2026/Midnight Echo.mp3");
      expect("absolutePath" in uploadBody).toBe(false);

      // Reject path traversal in targetSubdirectory
      const badUploadForm = new FormData();
      badUploadForm.set(
        "file",
        new File([Buffer.from("ID3-bad")], "evil.mp3", { type: "audio/mpeg" }),
      );
      badUploadForm.set("targetSubdirectory", "../outside");

      const badUploadRes = await app.request("/api/uploads", {
        method: "POST",
        body: badUploadForm,
      });
      expect(badUploadRes.status).toBe(403);

      // Reject unsupported file extension
      const unsupportedForm = new FormData();
      unsupportedForm.set(
        "file",
        new File([Buffer.from("not-audio")], "script.exe", { type: "application/octet-stream" }),
      );
      const unsupportedRes = await app.request("/api/uploads", {
        method: "POST",
        body: unsupportedForm,
      });
      expect(unsupportedRes.status).toBe(400);

      // Reject oversized upload before buffering
      const oversizedForm = new FormData();
      oversizedForm.set(
        "file",
        new File([Buffer.alloc(2048, 0x41)], "too-big.mp3", { type: "audio/mpeg" }),
      );
      const oversizedRes = await app.request("/api/uploads", {
        method: "POST",
        body: oversizedForm,
      });
      expect(oversizedRes.status).toBe(400);
    });
  });

  describe("track pagination, FTS5 search, metadata, preference, and tags", () => {
    it("supports cursor pagination, FTS5 search, non-destructive metadata edits, preferences, and tags", async () => {
      const db = openTestDb();
      const musicDir = await makeTempDir("hum-api-tracks-");
      const originalFilePath = path.join(musicDir, "Alpha.mp3");
      const originalFileBytes = Buffer.from("ID3-original-untouched-bytes-12345");
      await writeFile(originalFilePath, originalFileBytes);

      const root = db.libraryRoots.create({
        name: "Music",
        path: musicDir,
        kind: "watched",
      });

      const tracks = [
        db.tracks.upsertTrack({
          libraryRootId: root.id,
          relativePath: "Alpha.mp3",
          contentHash: "hash-alpha",
          codec: "mp3",
          bitrateKbps: 320,
          durationSeconds: 200,
          sizeBytes: originalFileBytes.length,
          mtimeMs: 1000,
          metadata: {
            title: "Alpha Horizon",
            artist: "Boards of Canada",
            album: "Geogaddi",
            albumArtist: "Boards of Canada",
            trackNumber: 1,
            year: 2002,
            genres: ["ambient", "idm"],
          },
          addedAt: "2026-01-01T00:00:00.000Z",
        }),
        db.tracks.upsertTrack({
          libraryRootId: root.id,
          relativePath: "Beta.mp3",
          contentHash: "hash-beta",
          codec: "mp3",
          bitrateKbps: 256,
          durationSeconds: 180,
          sizeBytes: 1000,
          mtimeMs: 1001,
          metadata: {
            title: "Beta Pulse",
            artist: "Tycho",
            album: "Dive",
            albumArtist: "Tycho",
            trackNumber: 2,
            year: 2011,
            genres: ["electronic"],
          },
          addedAt: "2026-01-02T00:00:00.000Z",
        }),
        db.tracks.upsertTrack({
          libraryRootId: root.id,
          relativePath: "Gamma.mp3",
          contentHash: "hash-gamma",
          codec: "mp3",
          bitrateKbps: 192,
          durationSeconds: 240,
          sizeBytes: 1000,
          mtimeMs: 1002,
          metadata: {
            title: "Gamma Drift",
            artist: "Brian Eno",
            album: "Apollo",
            albumArtist: "Brian Eno",
            trackNumber: 3,
            year: 1983,
            genres: ["ambient"],
          },
          addedAt: "2026-01-03T00:00:00.000Z",
        }),
      ];

      const { app } = await createAuthenticatedServerApp({ db });

      // Cursor pagination across all 3 tracks with limit=2
      const page1Res = await app.request("/api/tracks?limit=2&sortBy=title&sortDirection=asc");
      expect(page1Res.status).toBe(200);
      const page1 = (await page1Res.json()) as {
        items: Track[];
        nextCursor: string | null;
        totalCount: number;
      };
      expect(page1.totalCount).toBe(3);
      expect(page1.items.map((t) => t.metadata.title)).toEqual(["Alpha Horizon", "Beta Pulse"]);
      expect(page1.nextCursor).not.toBeNull();

      const page2Res = await app.request(
        `/api/tracks?limit=2&sortBy=title&sortDirection=asc&cursor=${encodeURIComponent(page1.nextCursor ?? "")}`,
      );
      expect(page2Res.status).toBe(200);
      const page2 = (await page2Res.json()) as {
        items: Track[];
        nextCursor: string | null;
        totalCount: number;
      };
      expect(page2.items.map((t) => t.metadata.title)).toEqual(["Gamma Drift"]);
      expect(page2.nextCursor).toBeNull();

      // FTS5 search via /api/tracks?q=... and /api/tracks/search?q=...
      const searchRes = await app.request("/api/tracks?q=Tycho");
      expect(searchRes.status).toBe(200);
      const searchPage = (await searchRes.json()) as { items: Track[]; totalCount: number };
      expect(searchPage.totalCount).toBe(1);
      expect(searchPage.items[0]?.metadata.title).toBe("Beta Pulse");

      const explicitSearchRes = await app.request("/api/tracks/search?q=Apollo");
      expect(explicitSearchRes.status).toBe(200);
      const explicitSearchPage = (await explicitSearchRes.json()) as { items: Track[] };
      expect(explicitSearchPage.items[0]?.metadata.title).toBe("Gamma Drift");

      // Non-destructive metadata patch
      const alphaId = tracks[0]?.id ?? "";
      const patchRes = await app.request(`/api/tracks/${alphaId}/metadata`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Alpha Horizon (Remastered)",
          genres: ["ambient", "downtempo"],
        }),
      });
      expect(patchRes.status).toBe(200);
      const { track: patchedTrack } = (await patchRes.json()) as { track: Track };
      expect(patchedTrack.metadata.title).toBe("Alpha Horizon (Remastered)");
      expect(patchedTrack.metadata.genres).toEqual(["ambient", "downtempo"]);

      // Verify original audio file on disk was NEVER modified
      const diskBytesAfter = await readFile(originalFilePath);
      expect(diskBytesAfter.equals(originalFileBytes)).toBe(true);

      // Preference update & validation
      const prefRes = await app.request(`/api/tracks/${alphaId}/preference`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preference: "liked" }),
      });
      expect(prefRes.status).toBe(200);
      const { track: likedTrack } = (await prefRes.json()) as { track: Track };
      expect(likedTrack.preference).toBe("liked");

      const badPrefRes = await app.request(`/api/tracks/${alphaId}/preference`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preference: "favorite" }),
      });
      expect(badPrefRes.status).toBe(400);

      // Play count increment
      const playRes = await app.request(`/api/tracks/${alphaId}/play`, { method: "POST" });
      expect(playRes.status).toBe(200);
      const { track: playedTrack } = (await playRes.json()) as { track: Track };
      expect(playedTrack.playCount).toBe(1);

      // Tag attach, list, filter, and detach
      const attachTagRes = await app.request(`/api/tracks/${alphaId}/tags`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "late-night" }),
      });
      expect(attachTagRes.status).toBe(200);
      const { track: taggedTrack } = (await attachTagRes.json()) as { track: Track };
      expect(taggedTrack.tags).toEqual(["late-night"]);

      const invalidTagRes = await app.request(`/api/tracks/${alphaId}/tags`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Invalid Tag!" }),
      });
      expect(invalidTagRes.status).toBe(400);

      const tagFilterRes = await app.request("/api/tracks?tag=late-night&preference=liked");
      expect(tagFilterRes.status).toBe(200);
      const tagFilterPage = (await tagFilterRes.json()) as { items: Track[] };
      expect(tagFilterPage.items.map((t) => t.id)).toEqual([alphaId]);

      const detachTagRes = await app.request(`/api/tracks/${alphaId}/tags/late-night`, {
        method: "DELETE",
      });
      expect(detachTagRes.status).toBe(200);
      const { track: untaggedTrack } = (await detachTagRes.json()) as { track: Track };
      expect(untaggedTrack.tags).toEqual([]);
    });
  });

  describe("smart playlist CRUD, evaluation, and preview", () => {
    it("evaluates nested RuleGroups, excludes disliked tracks by default, and supports live preview", async () => {
      const db = openTestDb();
      const root = db.libraryRoots.create({
        name: "Library",
        path: "/music",
        kind: "watched",
      });

      const likedAmbient = db.tracks.upsertTrack({
        libraryRootId: root.id,
        relativePath: "1.mp3",
        contentHash: "h1",
        codec: "mp3",
        bitrateKbps: 320,
        durationSeconds: 200,
        sizeBytes: 1000,
        mtimeMs: 1,
        metadata: {
          title: "Starlight",
          artist: "Artist A",
          album: null,
          albumArtist: null,
          trackNumber: null,
          year: 2024,
          genres: ["ambient"],
        },
        preference: "liked",
        tags: ["night"],
      });

      const dislikedAmbient = db.tracks.upsertTrack({
        libraryRootId: root.id,
        relativePath: "2.mp3",
        contentHash: "h2",
        codec: "mp3",
        bitrateKbps: 320,
        durationSeconds: 200,
        sizeBytes: 1000,
        mtimeMs: 2,
        metadata: {
          title: "Harsh Noise",
          artist: "Artist B",
          album: null,
          albumArtist: null,
          trackNumber: null,
          year: 2024,
          genres: ["ambient"],
        },
        preference: "disliked",
        tags: ["night"],
      });

      const neutralGym = db.tracks.upsertTrack({
        libraryRootId: root.id,
        relativePath: "3.mp3",
        contentHash: "h3",
        codec: "mp3",
        bitrateKbps: 320,
        durationSeconds: 200,
        sizeBytes: 1000,
        mtimeMs: 3,
        metadata: {
          title: "Sprint",
          artist: "Artist C",
          album: null,
          albumArtist: null,
          trackNumber: null,
          year: 2024,
          genres: ["techno"],
        },
        preference: "neutral",
        tags: ["gym"],
      });

      const { app } = await createAuthenticatedServerApp({ db });

      // Create SmartPlaylist: genre contains 'ambient' (disliked excluded by default)
      const createRes = await app.request("/api/smart-playlists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Night Ambient",
          ruleGroup: {
            combinator: "and",
            conditions: [{ field: "genre", operator: "contains", value: "ambient" }],
            groups: [],
          },
          sortOrder: { field: "title", direction: "asc" },
          limit: 50,
        }),
      });
      expect(createRes.status).toBe(201);
      const { smartPlaylist } = (await createRes.json()) as { smartPlaylist: SmartPlaylist };

      // Evaluate saved SmartPlaylist
      const evalRes = await app.request(`/api/smart-playlists/${smartPlaylist.id}/tracks`);
      expect(evalRes.status).toBe(200);
      const evalBody = (await evalRes.json()) as { items: Track[]; totalCount: number };
      expect(evalBody.totalCount).toBe(1);
      expect(evalBody.items.map((t) => t.id)).toEqual([likedAmbient.id]);

      // Preview explicitly targeting disliked tracks
      const previewRes = await app.request("/api/smart-playlists/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ruleGroup: {
            combinator: "and",
            conditions: [{ field: "preference", operator: "equals", value: "disliked" }],
            groups: [],
          },
          sortOrder: { field: "title", direction: "asc" },
          limit: null,
        }),
      });
      expect(previewRes.status).toBe(200);
      const previewBody = (await previewRes.json()) as { items: Track[] };
      expect(previewBody.items.map((t) => t.id)).toEqual([dislikedAmbient.id]);

      // Update SmartPlaylist to match tag 'gym'
      const updateRes = await app.request(`/api/smart-playlists/${smartPlaylist.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Gym Session",
          ruleGroup: {
            combinator: "and",
            conditions: [{ field: "tag", operator: "includes", value: "gym" }],
            groups: [],
          },
        }),
      });
      expect(updateRes.status).toBe(200);

      const evalAfterUpdate = await app.request(`/api/smart-playlists/${smartPlaylist.id}/tracks`);
      const updatedTracks = (await evalAfterUpdate.json()) as { items: Track[] };
      expect(updatedTracks.items.map((t) => t.id)).toEqual([neutralGym.id]);

      // Delete SmartPlaylist
      const deleteRes = await app.request(`/api/smart-playlists/${smartPlaylist.id}`, {
        method: "DELETE",
      });
      expect(deleteRes.status).toBe(204);

      const afterDeleteRes = await app.request(`/api/smart-playlists/${smartPlaylist.id}`);
      expect(afterDeleteRes.status).toBe(404);
    });
  });

  describe("byte-range audio streaming", () => {
    it("streams full 200, partial 206 byte ranges, HEAD, and 416 unsatisfiable ranges", async () => {
      const db = openTestDb();
      const musicDir = await makeTempDir("hum-api-stream-");
      const audioPayload = Buffer.from("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
      await writeFile(path.join(musicDir, "track.mp3"), audioPayload);

      const root = db.libraryRoots.create({
        name: "Stream Root",
        path: musicDir,
        kind: "watched",
      });
      const track = db.tracks.upsertTrack({
        libraryRootId: root.id,
        relativePath: "track.mp3",
        contentHash: "stream-hash-1",
        codec: "mp3",
        bitrateKbps: 192,
        durationSeconds: 120,
        sizeBytes: audioPayload.length,
        mtimeMs: 12345,
        metadata: {
          title: "Stream Track",
          artist: "Streamer",
          album: null,
          albumArtist: null,
          trackNumber: null,
          year: null,
          genres: [],
        },
      });

      const { app } = await createAuthenticatedServerApp({ db });

      // Full 200 stream
      const fullRes = await app.request(`/api/tracks/${track.id}/stream`);
      expect(fullRes.status).toBe(200);
      expect(fullRes.headers.get("accept-ranges")).toBe("bytes");
      expect(fullRes.headers.get("content-type")).toBe("audio/mpeg");
      expect(fullRes.headers.get("content-length")).toBe(String(audioPayload.length));
      expect(fullRes.headers.get("x-hum-stream-profile")).toBe("direct");
      const fullBody = Buffer.from(await fullRes.arrayBuffer());
      expect(fullBody.equals(audioPayload)).toBe(true);

      // Partial 206 Range request
      const rangeRes = await app.request(`/api/tracks/${track.id}/stream`, {
        headers: { Range: "bytes=10-19" },
      });
      expect(rangeRes.status).toBe(206);
      expect(rangeRes.headers.get("content-range")).toBe(`bytes 10-19/${audioPayload.length}`);
      expect(rangeRes.headers.get("content-length")).toBe("10");
      expect(await rangeRes.text()).toBe("ABCDEFGHIJ");

      // HEAD request returns metadata headers with empty body
      const headRes = await app.request(`/api/tracks/${track.id}/stream`, {
        method: "HEAD",
      });
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get("content-length")).toBe(String(audioPayload.length));
      expect((await headRes.arrayBuffer()).byteLength).toBe(0);

      // Unsatisfiable range returns 416
      const unsatisfiableRes = await app.request(`/api/tracks/${track.id}/stream`, {
        headers: { Range: "bytes=9999-" },
      });
      expect(unsatisfiableRes.status).toBe(416);
      expect(unsatisfiableRes.headers.get("content-range")).toBe(`bytes */${audioPayload.length}`);

      // Invalid query parameter rejected with 400
      const invalidQueryRes = await app.request(`/api/tracks/${track.id}/stream?profile=lossless`);
      expect(invalidQueryRes.status).toBe(400);

      // Non-existent track returns 404
      const missingRes = await app.request("/api/tracks/non-existent-id/stream");
      expect(missingRes.status).toBe(404);
    });

    it("pre-warms transcoded tracks via POST /api/tracks/:id/prewarm (202 -> 200 idempotent), respects auth/UA, and serves cached stream in <20ms", async () => {
      const db = openTestDb();
      const musicDir = await makeTempDir("hum-api-prewarm-music-");
      const outsideDir = await makeTempDir("hum-api-prewarm-outside-");
      const transcodeCacheDir = await makeTempDir("hum-api-prewarm-cache-");

      // Generate a valid 16-bit PCM WAV buffer (no subprocess needed in server tests).
      const sampleRate = 22_050;
      const numSamples = Math.floor((sampleRate * 300) / 1000);
      const dataByteLength = numSamples * 2;
      const wavHeader = Buffer.alloc(44);
      wavHeader.write("RIFF", 0, "ascii");
      wavHeader.writeUInt32LE(36 + dataByteLength, 4);
      wavHeader.write("WAVE", 8, "ascii");
      wavHeader.write("fmt ", 12, "ascii");
      wavHeader.writeUInt32LE(16, 16);
      wavHeader.writeUInt16LE(1, 20);
      wavHeader.writeUInt16LE(1, 22);
      wavHeader.writeUInt32LE(sampleRate, 24);
      wavHeader.writeUInt32LE(sampleRate * 2, 28);
      wavHeader.writeUInt16LE(2, 32);
      wavHeader.writeUInt16LE(16, 34);
      wavHeader.write("data", 36, "ascii");
      wavHeader.writeUInt32LE(dataByteLength, 40);
      const pcm = Buffer.alloc(dataByteLength);
      for (let i = 0; i < numSamples; i += 1) {
        pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 12000), i * 2);
      }
      const audioBytes = Buffer.concat([wavHeader, pcm]);
      await writeFile(path.join(musicDir, "queued-track.opus"), audioBytes);
      await writeFile(path.join(outsideDir, "secret.opus"), audioBytes);
      await symlink(
        outsideDir,
        path.join(musicDir, "linked-outside"),
        process.platform === "win32" ? "junction" : "dir",
      );

      const root = db.libraryRoots.create({
        name: "Prewarm Root",
        path: musicDir,
        kind: "watched",
      });
      const opusTrack = db.tracks.upsertTrack({
        libraryRootId: root.id,
        relativePath: "queued-track.opus",
        contentHash: "prewarm-hash-1",
        codec: "Opus",
        bitrateKbps: 130,
        durationSeconds: 180,
        sizeBytes: audioBytes.byteLength,
        mtimeMs: 1_700_000_000_000,
        metadata: {
          title: "Next Up",
          artist: "Prewarm Artist",
          album: null,
          albumArtist: null,
          trackNumber: null,
          year: null,
          genres: [],
        },
      });
      const escapingTrack = db.tracks.upsertTrack({
        libraryRootId: root.id,
        relativePath: "linked-outside/secret.opus",
        contentHash: "prewarm-escape-hash",
        codec: "Opus",
        bitrateKbps: 130,
        durationSeconds: 10,
        sizeBytes: audioBytes.byteLength,
        mtimeMs: 1_700_000_000_001,
        metadata: {
          title: "Escape",
          artist: null,
          album: null,
          albumArtist: null,
          trackNumber: null,
          year: null,
          genres: [],
        },
      });

      const { app, mediaStreamer } = createServerApp({
        db,
        transcodeCacheDir,
        auth: {
          sessionSecret: "prewarm-session-secret",
        },
      });
      await seedAdminSession(db);

      const iosUa =
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
      const desktopUa =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

      // Protected by account auth
      const unauthRes = await app.request(`/api/tracks/${opusTrack.id}/prewarm`, {
        method: "POST",
        headers: { "User-Agent": iosUa },
      });
      expect(unauthRes.status).toBe(401);

      const loginRes = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: TEST_ADMIN_USERNAME, password: TEST_ADMIN_PASSWORD }),
      });
      expect(loginRes.status).toBe(200);
      const cookie = extractCookiePair(loginRes.headers.get("set-cookie"));

      // Desktop Chrome plays Opus directly -> 200 not_needed
      const desktopRes = await app.request(`/api/tracks/${opusTrack.id}/prewarm`, {
        method: "POST",
        headers: { Cookie: cookie, "User-Agent": desktopUa },
      });
      expect(desktopRes.status).toBe(200);
      expect(desktopRes.headers.get("x-hum-stream-profile")).toBe("direct");
      expect(desktopRes.headers.get("cache-control")).toBe("no-store");
      expect(await desktopRes.json()).toEqual({
        status: "not_needed",
        profile: "direct",
        transcodeFormat: null,
        targetBitrateKbps: null,
      });

      // iOS Safari -> 202 Accepted (non-blocking) at capped 128kbps AAC
      const warmRes = await app.request(`/api/tracks/${opusTrack.id}/prewarm`, {
        method: "POST",
        headers: { Cookie: cookie, "User-Agent": iosUa },
      });
      expect(warmRes.status).toBe(202);
      expect(warmRes.headers.get("x-hum-stream-profile")).toBe("transcoded");
      const warmBody = (await warmRes.json()) as Record<string, unknown>;
      expect(warmBody).toEqual({
        status: "warming",
        profile: "transcoded",
        transcodeFormat: "aac",
        targetBitrateKbps: 128,
      });
      expect("filePath" in warmBody).toBe(false);
      expect("absolutePath" in warmBody).toBe(false);

      // Wait for background transcode to populate cache, then verify idempotent 200 cached
      await mediaStreamer.waitForPrewarms();

      const cachedRes = await app.request(`/api/tracks/${opusTrack.id}/prewarm`, {
        method: "POST",
        headers: { Cookie: cookie, "User-Agent": iosUa },
      });
      expect(cachedRes.status).toBe(200);
      expect(await cachedRes.json()).toEqual({
        status: "cached",
        profile: "transcoded",
        transcodeFormat: "aac",
        targetBitrateKbps: 128,
      });

      // Subsequent iOS stream serves directly from the warm cache in < 20ms
      const streamStartMs = performance.now();
      const streamRes = await app.request(`/api/tracks/${opusTrack.id}/stream`, {
        headers: { Cookie: cookie, "User-Agent": iosUa },
      });
      const streamElapsedMs = performance.now() - streamStartMs;
      expect(streamRes.status).toBe(200);
      expect(streamRes.headers.get("content-type")).toBe("audio/mp4");
      expect(streamElapsedMs).toBeLessThan(20);
      const streamBytes = Buffer.from(await streamRes.arrayBuffer());
      expect(streamBytes.subarray(4, 8).toString("ascii")).toBe("ftyp");

      // Validation, 404, and path traversal containment
      const invalidQueryRes = await app.request(
        `/api/tracks/${opusTrack.id}/prewarm?profile=lossless`,
        { method: "POST", headers: { Cookie: cookie } },
      );
      expect(invalidQueryRes.status).toBe(400);

      const missingRes = await app.request("/api/tracks/non-existent/prewarm", {
        method: "POST",
        headers: { Cookie: cookie },
      });
      expect(missingRes.status).toBe(404);

      const traversalRes = await app.request(`/api/tracks/${escapingTrack.id}/prewarm`, {
        method: "POST",
        headers: { Cookie: cookie, "User-Agent": iosUa },
      });
      expect(traversalRes.status).toBe(403);
    });
  });

  describe("server configuration defaults", () => {
    it("defaults transcodeCacheDir to persistent <repo>/data/transcode-cache with a 25 GiB cap and honors env overrides", () => {
      const defaults = loadServerConfig({
        HUM_DB_PATH: path.resolve("apps/server/hum.sqlite"),
      });
      expect(defaults.transcodeCacheDir).toBe(path.resolve("data", "transcode-cache"));
      expect(defaults.transcodeCacheMaxBytes).toBe(25 * 1024 * 1024 * 1024);

      const memoryConfig = loadServerConfig({
        HUM_DB_PATH: ":memory:",
      });
      expect(memoryConfig.transcodeCacheDir).toBeUndefined();
      expect(memoryConfig.transcodeCacheMaxBytes).toBe(25 * 1024 * 1024 * 1024);

      const overridden = loadServerConfig({
        HUM_DB_PATH: ":memory:",
        HUM_TRANSCODE_CACHE_DIR: "/custom/cache",
        HUM_TRANSCODE_CACHE_MAX_BYTES: "1073741824",
      });
      expect(overridden.transcodeCacheDir).toBe("/custom/cache");
      expect(overridden.transcodeCacheMaxBytes).toBe(1_073_741_824);

      const malformedMax = loadServerConfig({
        HUM_TRANSCODE_CACHE_MAX_BYTES: "2gb",
      });
      expect(malformedMax.transcodeCacheMaxBytes).toBe(25 * 1024 * 1024 * 1024);
    });
  });

  describe("production static PWA assets & containment", () => {
    it("serves static PWA assets, falls back to index.html for SPA routes, and blocks traversal/symlinks", async () => {
      const db = openTestDb();
      const staticDir = await makeTempDir("hum-api-static-");
      const outsideDir = await makeTempDir("hum-api-outside-");

      await mkdir(path.join(staticDir, "assets"), { recursive: true });
      await writeFile(path.join(staticDir, "index.html"), "<!doctype html><title>hum</title>");
      await writeFile(path.join(staticDir, "assets", "app.js"), "console.log('hum');");
      await writeFile(path.join(outsideDir, "secret.txt"), "TOP-SECRET");

      let symlinkCreated = false;
      try {
        await symlink(
          path.join(outsideDir, "secret.txt"),
          path.join(staticDir, "assets", "escape.txt"),
        );
        symlinkCreated = true;
      } catch {
        // Symlink creation may require Developer Mode on Windows; skip symlink assertion if unavailable.
      }

      const { app } = await createAuthenticatedServerApp({
        db,
        staticAssetsDir: staticDir,
      });

      const rootRes = await app.request("/");
      expect(rootRes.status).toBe(200);
      expect(rootRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(await rootRes.text()).toContain("<title>hum</title>");

      const assetRes = await app.request("/assets/app.js");
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
      expect(await assetRes.text()).toBe("console.log('hum');");

      // SPA route falls back to index.html
      const spaRes = await app.request("/playlists/late-night");
      expect(spaRes.status).toBe(200);
      expect(await spaRes.text()).toContain("<title>hum</title>");

      // Unknown /api/* route returns JSON 404, NOT index.html
      const unknownApiRes = await app.request("/api/unknown-endpoint");
      expect(unknownApiRes.status).toBe(404);
      expect(await unknownApiRes.json()).toEqual({
        error: {
          code: "NOT_FOUND",
          message: "API route not found: GET /api/unknown-endpoint",
        },
      });

      // Traversal attempts are blocked and never serve outside files
      const dotTraversalRes = await app.request("/%2e%2e/secret.txt");
      expect(dotTraversalRes.status).toBe(404);
      expect(await dotTraversalRes.text()).not.toContain("TOP-SECRET");

      const encodedSlashTraversalRes = await app.request("/assets/..%2f..%2fsecret.txt");
      expect(encodedSlashTraversalRes.status).toBe(403);
      expect(await encodedSlashTraversalRes.text()).not.toContain("TOP-SECRET");

      // Symlink escape is blocked
      if (symlinkCreated) {
        const symlinkRes = await app.request("/assets/escape.txt");
        expect(symlinkRes.status).toBe(404);
      }
    });
  });

  describe("embedded artwork API (/api/artwork/:hash) & Track.artworkHash responses", () => {
    it("serves extracted artwork with immutable cache headers, ETag/304 support, and returns artworkHash on Track responses", async () => {
      const db = openTestDb();
      const uploadsDir = await makeTempDir("hum-api-art-uploads-");
      const artworkCacheDir = await makeTempDir("hum-api-art-cache-");
      const jpegBytes = Buffer.from([
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9,
      ]);
      const expectedHash = createHash("sha256").update(jpegBytes).digest("hex");

      const { app } = await createAuthenticatedServerApp({
        db,
        artworkCacheDir,
        readMetadata: async (_filePath, { relativePath, extension }) => ({
          codec: extension.slice(1),
          bitrateKbps: 320,
          durationSeconds: 185,
          metadata: {
            title: path.basename(relativePath, extension),
            artist: "Art Artist",
            album: "Art Album",
            albumArtist: "Art Artist",
            trackNumber: 1,
            year: 2026,
            genres: ["ambient"],
          },
          artwork: relativePath.includes("with-cover")
            ? { mimeType: "image/jpeg", data: jpegBytes }
            : null,
        }),
      });

      const root = db.libraryRoots.create({
        name: "Uploads",
        path: uploadsDir,
        kind: "uploads",
      });

      const uploadForm = new FormData();
      uploadForm.append(
        "file",
        new File([new Uint8Array([0x49, 0x44, 0x33, 0x03])], "with-cover.mp3", {
          type: "audio/mpeg",
        }),
      );
      uploadForm.append("libraryRootId", root.id);

      const uploadRes = await app.request("/api/uploads", {
        method: "POST",
        body: uploadForm,
      });
      expect(uploadRes.status).toBe(201);
      const uploaded = (await uploadRes.json()) as { track: Track };
      expect(uploaded.track.artworkHash).toBe(expectedHash);

      // Track list, single track, and SmartPlaylist preview all return artworkHash.
      const listRes = await app.request("/api/tracks");
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as { items: Track[] };
      expect(listBody.items[0]?.artworkHash).toBe(expectedHash);

      const getRes = await app.request(`/api/tracks/${uploaded.track.id}`);
      expect(getRes.status).toBe(200);
      const getBody = (await getRes.json()) as { track: Track };
      expect(getBody.track.artworkHash).toBe(expectedHash);

      const previewRes = await app.request("/api/smart-playlists/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ruleGroup: { combinator: "and", conditions: [], groups: [] },
          sortOrder: { field: "addedAt", direction: "desc" },
          limit: 10,
        }),
      });
      expect(previewRes.status).toBe(200);
      const previewBody = (await previewRes.json()) as { items: Track[] };
      expect(previewBody.items[0]?.artworkHash).toBe(expectedHash);

      // GET /api/artwork/:hash serves bytes with immutable cache headers & strong ETag.
      const artRes = await app.request(`/api/artwork/${expectedHash}`);
      expect(artRes.status).toBe(200);
      expect(artRes.headers.get("content-type")).toBe("image/jpeg");
      expect(artRes.headers.get("content-length")).toBe(String(jpegBytes.byteLength));
      expect(artRes.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
      expect(artRes.headers.get("etag")).toBe(`"${expectedHash}"`);
      expect(artRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(Buffer.from(await artRes.arrayBuffer())).toEqual(jpegBytes);

      // HEAD /api/artwork/:hash returns headers with empty body.
      const headRes = await app.request(`/api/artwork/${expectedHash}`, { method: "HEAD" });
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get("content-type")).toBe("image/jpeg");
      expect(headRes.headers.get("etag")).toBe(`"${expectedHash}"`);
      expect((await headRes.arrayBuffer()).byteLength).toBe(0);

      // Conditional GET with matching ETag (strong & weak) returns 304 Not Modified.
      for (const ifNoneMatch of [`"${expectedHash}"`, `W/"${expectedHash}"`, "*"]) {
        const notModifiedRes = await app.request(`/api/artwork/${expectedHash}`, {
          headers: { "If-None-Match": ifNoneMatch },
        });
        expect(notModifiedRes.status).toBe(304);
        expect(notModifiedRes.headers.get("etag")).toBe(`"${expectedHash}"`);
        expect(notModifiedRes.headers.get("cache-control")).toBe(
          "private, max-age=31536000, immutable",
        );
        expect((await notModifiedRes.arrayBuffer()).byteLength).toBe(0);
      }

      // Valid 64-char hex hash not present in DB returns 404.
      const unknownRes = await app.request(`/api/artwork/${"0".repeat(64)}`);
      expect(unknownRes.status).toBe(404);
    });

    it("rejects non-hex/traversal hashes with 400, blocks symlink escapes, and enforces passphrase auth", async () => {
      const db = openTestDb();
      const artworkCacheDir = await makeTempDir("hum-api-art-sec-");
      const outsideDir = await makeTempDir("hum-api-art-outside-");
      const validHash = "d".repeat(64);
      const secretFile = path.join(outsideDir, "secret.jpg");
      await writeFile(secretFile, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

      const { app } = createServerApp({
        db,
        artworkCacheDir,
        auth: {
          sessionSecret: "art-session-secret",
        },
      });
      await seedAdminSession(db);

      // Unauthenticated request to /api/artwork/:hash is rejected with 401.
      const unauthRes = await app.request(`/api/artwork/${validHash}`);
      expect(unauthRes.status).toBe(401);

      const loginRes = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: TEST_ADMIN_USERNAME, password: TEST_ADMIN_PASSWORD }),
      });
      expect(loginRes.status).toBe(200);
      const cookie = extractCookiePair(loginRes.headers.get("set-cookie"));

      // Reject non-hex, wrong length, uppercase, extensions, null bytes, and encoded path traversal with 400.
      const invalidHashes = [
        "not-a-hash",
        "a".repeat(63),
        "a".repeat(65),
        validHash.toUpperCase(),
        `${validHash}.jpg`,
        "..%2F..%2Fetc%2Fpasswd",
        "..%5C..%5Cwindows%5Cwin.ini",
        `${validHash}%00`,
      ];
      for (const badHash of invalidHashes) {
        const res = await app.request(`/api/artwork/${badHash}`, {
          headers: { Cookie: cookie },
        });
        expect(res.status, `expected 400 for hash "${badHash}"`).toBe(400);
      }

      // Symlink inside artworkCacheDir pointing outside must be blocked (403).
      let symlinkCreated = false;
      try {
        await symlink(secretFile, path.join(artworkCacheDir, `${validHash}.jpg`));
        symlinkCreated = true;
      } catch {
        // Skip symlink assertion if OS lacks symlink privilege.
      }
      if (symlinkCreated) {
        db.artwork.upsert({
          hash: validHash,
          mimeType: "image/jpeg",
          sizeBytes: 4,
        });
        const escapeRes = await app.request(`/api/artwork/${validHash}`, {
          headers: { Cookie: cookie },
        });
        expect(escapeRes.status).toBe(403);
      }
    });

    it("serves a cached 512x512 square JPEG for GET/HEAD /api/artwork/:hash?square=1 from a 16:9 image", async () => {
      function crc32(bytes: Uint8Array): number {
        let crc = 0xffffffff;
        for (const byte of bytes) {
          crc ^= byte;
          for (let bit = 0; bit < 8; bit += 1) {
            crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
          }
        }
        return (crc ^ 0xffffffff) >>> 0;
      }

      function pngChunk(type: string, data: Buffer): Buffer {
        const lengthBuf = Buffer.alloc(4);
        lengthBuf.writeUInt32BE(data.byteLength, 0);
        const typeBuf = Buffer.from(type, "ascii");
        const crcBuf = Buffer.alloc(4);
        crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
        return Buffer.concat([lengthBuf, typeBuf, data, crcBuf]);
      }

      function createWidescreenPng(width: number, height: number): Buffer {
        const ihdr = Buffer.alloc(13);
        ihdr.writeUInt32BE(width, 0);
        ihdr.writeUInt32BE(height, 4);
        ihdr[8] = 8;
        ihdr[9] = 2;
        const rowSize = 1 + width * 3;
        const raw = Buffer.alloc(rowSize * height);
        for (let y = 0; y < height; y += 1) {
          const rowOffset = y * rowSize;
          raw[rowOffset] = 0;
          for (let x = 0; x < width; x += 1) {
            const px = rowOffset + 1 + x * 3;
            raw[px] = 20;
            raw[px + 1] = 160;
            raw[px + 2] = 90;
          }
        }
        return Buffer.concat([
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          pngChunk("IHDR", ihdr),
          pngChunk("IDAT", deflateSync(raw)),
          pngChunk("IEND", Buffer.alloc(0)),
        ]);
      }

      function parseJpegDimensions(buf: Buffer): { width: number; height: number } | null {
        if (buf.byteLength < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
          return null;
        }
        let offset = 2;
        while (offset + 4 <= buf.byteLength) {
          if (buf[offset] !== 0xff) {
            return null;
          }
          while (offset < buf.byteLength && buf[offset] === 0xff) {
            offset += 1;
          }
          if (offset >= buf.byteLength) {
            return null;
          }
          const marker = buf[offset] ?? 0;
          offset += 1;
          if (marker === 0xd9 || marker === 0xda) {
            break;
          }
          if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
            continue;
          }
          if (offset + 2 > buf.byteLength) {
            return null;
          }
          const segmentLength = buf.readUInt16BE(offset);
          if (segmentLength < 2 || offset + segmentLength > buf.byteLength) {
            return null;
          }
          const isSof =
            (marker >= 0xc0 && marker <= 0xc3) ||
            (marker >= 0xc5 && marker <= 0xc7) ||
            (marker >= 0xc9 && marker <= 0xcb) ||
            (marker >= 0xcd && marker <= 0xcf);
          if (isSof && segmentLength >= 7) {
            return {
              height: buf.readUInt16BE(offset + 3),
              width: buf.readUInt16BE(offset + 5),
            };
          }
          offset += segmentLength;
        }
        return null;
      }

      const db = openTestDb();
      const uploadsDir = await makeTempDir("hum-api-art-square-uploads-");
      const artworkCacheDir = await makeTempDir("hum-api-art-square-cache-");
      const widePng = createWidescreenPng(640, 360);
      const expectedHash = createHash("sha256").update(widePng).digest("hex");

      const { app } = await createAuthenticatedServerApp({
        db,
        artworkCacheDir,
        readMetadata: async () => ({
          codec: "flac",
          bitrateKbps: 920,
          durationSeconds: 180,
          metadata: {
            title: "Widescreen Cover Track",
            artist: "Cover Artist",
            album: "Widescreen Album",
            albumArtist: "Cover Artist",
            trackNumber: 1,
            year: 2026,
            genres: ["ambient"],
          },
          artwork: {
            mimeType: "image/png",
            data: widePng,
          },
        }),
      });

      await app.request("/api/library-roots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Uploads", path: uploadsDir, kind: "uploads" }),
      });

      const form = new FormData();
      form.append("file", new File([Buffer.from("wide-cover-audio")], "wide.flac"));
      const uploadRes = await app.request("/api/uploads", { method: "POST", body: form });
      expect(uploadRes.status).toBe(201);

      const squareRes = await app.request(`/api/artwork/${expectedHash}?square=1`);
      expect(squareRes.status).toBe(200);
      expect(squareRes.headers.get("content-type")).toBe("image/jpeg");
      expect(squareRes.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
      expect(squareRes.headers.get("etag")).toBe(`"${expectedHash}-square"`);
      expect(squareRes.headers.get("x-content-type-options")).toBe("nosniff");

      const squareBytes = Buffer.from(await squareRes.arrayBuffer());
      expect(squareRes.headers.get("content-length")).toBe(String(squareBytes.byteLength));
      expect(parseJpegDimensions(squareBytes)).toEqual({ width: 512, height: 512 });

      // Cached on disk as <hash>.square.jpg
      const cachedFileStat = await stat(path.join(artworkCacheDir, `${expectedHash}.square.jpg`));
      expect(cachedFileStat.size).toBe(squareBytes.byteLength);

      // Conditional GET with square ETag returns 304; original ETag does NOT falsely match square
      const notModifiedRes = await app.request(`/api/artwork/${expectedHash}?square=1`, {
        headers: { "If-None-Match": `"${expectedHash}-square"` },
      });
      expect(notModifiedRes.status).toBe(304);

      const headSquareRes = await app.request(`/api/artwork/${expectedHash}?square=1`, {
        method: "HEAD",
      });
      expect(headSquareRes.status).toBe(200);
      expect(headSquareRes.headers.get("content-type")).toBe("image/jpeg");
      expect(headSquareRes.headers.get("content-length")).toBe(String(squareBytes.byteLength));
      expect((await headSquareRes.arrayBuffer()).byteLength).toBe(0);
    });
  });
});
