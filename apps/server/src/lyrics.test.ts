import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type HumDatabase, openHumDatabase } from "@hum/db";
import { LyricsSchema } from "@hum/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  type LyricsFetchLike,
  MAX_SIDECAR_LRC_BYTES,
  SERVER_VERSION,
  createServerApp,
} from "./index.js";

const LyricsEnvelopeSchema = z.strictObject({
  lyrics: LyricsSchema,
});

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

describe("GET /api/tracks/:id/lyrics & LyricsResolver", () => {
  it("loads read-only sidecar .lrc files (standard and enhanced) and caches them in SQLite without calling LRCLIB", async () => {
    const db = openTestDb();
    const musicDir = await makeTempDir("hum-lyrics-music-");
    await mkdir(path.join(musicDir, "album"), { recursive: true });
    await writeFile(path.join(musicDir, "album", "glow.opus"), new Uint8Array([1, 2, 3, 4]));
    const enhancedLrc = [
      "[00:02.00] <00:02.00>Golden <00:02.60>light <00:03.20>",
      "[00:05.00]Drifting through the quiet room",
    ].join("\n");
    await writeFile(path.join(musicDir, "album", "glow.lrc"), enhancedLrc, "utf8");

    const root = db.libraryRoots.create({
      name: "Music",
      path: musicDir,
      kind: "watched",
    });
    const track = db.tracks.upsertTrack({
      id: "trk-sidecar-1",
      libraryRootId: root.id,
      relativePath: "album/glow.opus",
      contentHash: "hash-sidecar-1",
      codec: "opus",
      bitrateKbps: 130,
      durationSeconds: 184,
      sizeBytes: 4,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Glow",
        artist: "Aurora",
        album: "Evening",
        albumArtist: "Aurora",
        trackNumber: 1,
        year: 2026,
        genres: ["ambient"],
      },
    });

    const lrclibFetch = vi.fn<LyricsFetchLike>(
      async () => new Response("Not Found", { status: 404 }),
    );
    const { app } = createServerApp({ db, lrclibFetch });

    const firstRes = await app.request(`/api/tracks/${track.id}/lyrics`);
    expect(firstRes.status).toBe(200);
    const firstBody = LyricsEnvelopeSchema.parse(await firstRes.json());
    expect(firstBody.lyrics.status).toBe("found");
    if (firstBody.lyrics.status !== "found") {
      throw new Error("Expected found lyrics");
    }
    expect(firstBody.lyrics.source).toBe("sidecar");
    expect(firstBody.lyrics.hasWordTimings).toBe(true);
    expect(firstBody.lyrics.syncedLines).toHaveLength(2);
    expect(firstBody.lyrics.syncedLines[0]?.words).toEqual([
      { startTimeMs: 2000, endTimeMs: 2600, text: "Golden " },
      { startTimeMs: 2600, endTimeMs: 3200, text: "light" },
    ]);
    expect(lrclibFetch).not.toHaveBeenCalled();

    // Remove the sidecar file from disk; subsequent request must still serve from SQLite cache.
    await rm(path.join(musicDir, "album", "glow.lrc"));
    const secondRes = await app.request(`/api/tracks/${track.id}/lyrics`);
    expect(secondRes.status).toBe(200);
    const secondBody = LyricsEnvelopeSchema.parse(await secondRes.json());
    expect(secondBody.lyrics).toEqual(firstBody.lyrics);
    expect(lrclibFetch).not.toHaveBeenCalled();
  });

  it("blocks sidecar .lrc symlink/junction escapes outside LibraryRoot and skips oversized files", async () => {
    const db = openTestDb();
    const musicDir = await makeTempDir("hum-lyrics-sec-root-");
    const outsideDir = await makeTempDir("hum-lyrics-sec-outside-");
    await writeFile(
      path.join(outsideDir, "secret.lrc"),
      "[00:01.00]TOP-SECRET-OUTSIDE-LYRICS",
      "utf8",
    );
    await writeFile(path.join(outsideDir, "secret.opus"), new Uint8Array([1, 2, 3]));

    // Directory junction / symlink inside LibraryRoot pointing outside
    const linkType = process.platform === "win32" ? "junction" : "dir";
    await symlink(outsideDir, path.join(musicDir, "linked-outside"), linkType);

    const root = db.libraryRoots.create({
      name: "Music",
      path: musicDir,
      kind: "watched",
    });

    const linkedTrack = db.tracks.upsertTrack({
      id: "trk-sec-junction",
      libraryRootId: root.id,
      relativePath: "linked-outside/secret.opus",
      contentHash: "hash-sec-1",
      codec: "opus",
      bitrateKbps: 128,
      durationSeconds: 120,
      sizeBytes: 3,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Secret",
        artist: "Escape",
        album: null,
        albumArtist: null,
        trackNumber: null,
        year: null,
        genres: [],
      },
    });

    // Oversized sidecar file (> MAX_SIDECAR_LRC_BYTES) must be ignored
    await writeFile(path.join(musicDir, "huge.opus"), new Uint8Array([1, 2, 3]));
    await writeFile(
      path.join(musicDir, "huge.lrc"),
      `[00:01.00]${"A".repeat(MAX_SIDECAR_LRC_BYTES + 128)}`,
      "utf8",
    );
    const hugeTrack = db.tracks.upsertTrack({
      id: "trk-sec-huge",
      libraryRootId: root.id,
      relativePath: "huge.opus",
      contentHash: "hash-sec-huge",
      codec: "opus",
      bitrateKbps: 128,
      durationSeconds: 120,
      sizeBytes: 3,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Huge",
        artist: "Tester",
        album: null,
        albumArtist: null,
        trackNumber: null,
        year: null,
        genres: [],
      },
    });

    // Optional file-level symlink escape (when OS grants symlink privileges)
    let fileSymlinkTrackId: string | null = null;
    try {
      await writeFile(path.join(musicDir, "direct.opus"), new Uint8Array([1, 2, 3]));
      await symlink(path.join(outsideDir, "secret.lrc"), path.join(musicDir, "direct.lrc"));
      const fileLinkTrack = db.tracks.upsertTrack({
        id: "trk-sec-filelink",
        libraryRootId: root.id,
        relativePath: "direct.opus",
        contentHash: "hash-sec-filelink",
        codec: "opus",
        bitrateKbps: 128,
        durationSeconds: 120,
        sizeBytes: 3,
        mtimeMs: 1_700_000_000_000,
        metadata: {
          title: "Direct",
          artist: "Escape",
          album: null,
          albumArtist: null,
          trackNumber: null,
          year: null,
          genres: [],
        },
      });
      fileSymlinkTrackId = fileLinkTrack.id;
    } catch {
      // Skip leaf file symlink test if OS requires elevated symlink privilege.
    }

    const lrclibFetch = vi.fn<LyricsFetchLike>(
      async () => new Response("Not Found", { status: 404 }),
    );
    const { app } = createServerApp({ db, lrclibFetch });

    const junctionRes = await app.request(`/api/tracks/${linkedTrack.id}/lyrics`);
    expect(junctionRes.status).toBe(200);
    const junctionBody = LyricsEnvelopeSchema.parse(await junctionRes.json());
    expect(junctionBody.lyrics.status).toBe("not_found");
    expect(JSON.stringify(junctionBody)).not.toContain("TOP-SECRET-OUTSIDE-LYRICS");
    expect(JSON.stringify(junctionBody)).not.toContain(musicDir);

    const hugeRes = await app.request(`/api/tracks/${hugeTrack.id}/lyrics`);
    expect(hugeRes.status).toBe(200);
    const hugeBody = LyricsEnvelopeSchema.parse(await hugeRes.json());
    expect(hugeBody.lyrics.status).toBe("not_found");

    if (fileSymlinkTrackId) {
      const fileLinkRes = await app.request(`/api/tracks/${fileSymlinkTrackId}/lyrics`);
      expect(fileLinkRes.status).toBe(200);
      const fileLinkBody = LyricsEnvelopeSchema.parse(await fileLinkRes.json());
      expect(fileLinkBody.lyrics.status).toBe("not_found");
      expect(JSON.stringify(fileLinkBody)).not.toContain("TOP-SECRET-OUTSIDE-LYRICS");
    }
  });

  it("queries LRCLIB with polite User-Agent and caches both found and not_found responses, while not caching transient 5xx", async () => {
    const db = openTestDb();
    const musicDir = await makeTempDir("hum-lyrics-lrclib-");
    const root = db.libraryRoots.create({
      name: "Music",
      path: musicDir,
      kind: "watched",
    });

    const foundTrack = db.tracks.upsertTrack({
      id: "trk-lrc-found",
      libraryRootId: root.id,
      relativePath: "found.opus",
      contentHash: "hash-lrc-1",
      codec: "opus",
      bitrateKbps: 130,
      durationSeconds: 204.6,
      sizeBytes: 1000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Starlight",
        artist: "M83",
        album: "Hurry Up",
        albumArtist: "M83",
        trackNumber: 2,
        year: 2011,
        genres: ["synthwave"],
      },
    });

    const missTrack = db.tracks.upsertTrack({
      id: "trk-lrc-miss",
      libraryRootId: root.id,
      relativePath: "miss.opus",
      contentHash: "hash-lrc-2",
      codec: "opus",
      bitrateKbps: 130,
      durationSeconds: 150,
      sizeBytes: 1000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Unknown Demo",
        artist: "Unsigned",
        album: null,
        albumArtist: null,
        trackNumber: null,
        year: null,
        genres: [],
      },
    });

    const flakyTrack = db.tracks.upsertTrack({
      id: "trk-lrc-flaky",
      libraryRootId: root.id,
      relativePath: "flaky.opus",
      contentHash: "hash-lrc-3",
      codec: "opus",
      bitrateKbps: 130,
      durationSeconds: 180,
      sizeBytes: 1000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Transient",
        artist: "Retry Band",
        album: null,
        albumArtist: null,
        trackNumber: null,
        year: null,
        genres: [],
      },
    });

    let flakyAttempts = 0;
    const seenRequests: Array<{ readonly url: string; readonly userAgent: string | null }> = [];
    const lrclibFetch = vi.fn<LyricsFetchLike>(async (input, init) => {
      const headers = new Headers(init?.headers);
      seenRequests.push({ url: input, userAgent: headers.get("user-agent") });
      const parsedUrl = new URL(input);
      const trackName = parsedUrl.searchParams.get("track_name");

      if (trackName === "Starlight") {
        return new Response(
          JSON.stringify({
            id: 42,
            trackName: "Starlight",
            artistName: "M83",
            albumName: "Hurry Up",
            duration: 205,
            instrumental: false,
            plainLyrics: "Hold on\nTo the sky",
            syncedLyrics: "[00:10.00]Hold on\n[00:15.50]To the sky",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (trackName === "Transient") {
        flakyAttempts += 1;
        if (flakyAttempts === 1) {
          return new Response("Service Unavailable", { status: 503 });
        }
        return new Response(
          JSON.stringify({
            plainLyrics: "Recovered lyrics",
            syncedLyrics: "[00:04.00]Recovered lyrics",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response(JSON.stringify({ message: "Not Found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    });

    const { app } = createServerApp({ db, lrclibFetch });

    // 1. Found via LRCLIB + cached on 2nd call
    const foundRes1 = await app.request(`/api/tracks/${foundTrack.id}/lyrics`);
    expect(foundRes1.status).toBe(200);
    const foundBody1 = LyricsEnvelopeSchema.parse(await foundRes1.json());
    expect(foundBody1.lyrics.status).toBe("found");
    if (foundBody1.lyrics.status !== "found") {
      throw new Error("Expected found lyrics");
    }
    expect(foundBody1.lyrics.source).toBe("lrclib");
    expect(foundBody1.lyrics.syncedLines).toHaveLength(2);
    expect(seenRequests[0]?.userAgent).toContain(`hum/${SERVER_VERSION}`);
    const reqUrl = new URL(seenRequests[0]?.url ?? "");
    expect(reqUrl.origin + reqUrl.pathname).toBe("https://lrclib.net/api/get");
    expect(reqUrl.searchParams.get("track_name")).toBe("Starlight");
    expect(reqUrl.searchParams.get("artist_name")).toBe("M83");
    expect(reqUrl.searchParams.get("album_name")).toBe("Hurry Up");
    expect(reqUrl.searchParams.get("duration")).toBe("205");

    const foundRes2 = await app.request(`/api/tracks/${foundTrack.id}/lyrics`);
    expect(foundRes2.status).toBe(200);
    expect(lrclibFetch).toHaveBeenCalledTimes(1);

    // 2. 404 negative caching: only 1 LRCLIB call across 2 requests
    const missRes1 = await app.request(`/api/tracks/${missTrack.id}/lyrics`);
    expect(missRes1.status).toBe(200);
    expect(LyricsEnvelopeSchema.parse(await missRes1.json()).lyrics.status).toBe("not_found");
    const missRes2 = await app.request(`/api/tracks/${missTrack.id}/lyrics`);
    expect(missRes2.status).toBe(200);
    expect(LyricsEnvelopeSchema.parse(await missRes2.json()).lyrics.status).toBe("not_found");
    expect(lrclibFetch).toHaveBeenCalledTimes(2);
    expect(db.lyrics.getByTrackId(missTrack.id)?.status).toBe("not_found");

    // 3. Transient 503 does NOT poison negative cache, so next request retries and succeeds
    const flakyRes1 = await app.request(`/api/tracks/${flakyTrack.id}/lyrics`);
    expect(flakyRes1.status).toBe(200);
    expect(LyricsEnvelopeSchema.parse(await flakyRes1.json()).lyrics.status).toBe("not_found");
    expect(db.lyrics.getByTrackId(flakyTrack.id)).toBeNull();

    const flakyRes2 = await app.request(`/api/tracks/${flakyTrack.id}/lyrics`);
    expect(flakyRes2.status).toBe(200);
    const flakyBody2 = LyricsEnvelopeSchema.parse(await flakyRes2.json());
    expect(flakyBody2.lyrics.status).toBe("found");
    expect(db.lyrics.getByTrackId(flakyTrack.id)?.status).toBe("found");
  });

  it("returns 404 for unknown Track id and enforces passphrase auth when enabled", async () => {
    const db = openTestDb();
    const { app } = createServerApp({
      db,
      auth: { passphrase: "secret-lyrics-passphrase" },
      lrclibFetch: async () => new Response("Not Found", { status: 404 }),
    });

    const unauthRes = await app.request("/api/tracks/missing-track/lyrics");
    expect(unauthRes.status).toBe(401);

    const { app: openApp } = createServerApp({
      db,
      lrclibFetch: async () => new Response("Not Found", { status: 404 }),
    });
    const missingRes = await openApp.request("/api/tracks/missing-track/lyrics");
    expect(missingRes.status).toBe(404);
  });
});
