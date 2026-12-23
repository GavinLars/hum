import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type HumDatabase, openHumDatabase } from "@hum/db";
import { type FetchLike, HumApiError, createHumApiClient } from "@hum/web/api-client";
import { afterEach, describe, expect, it } from "vitest";
import { createServerApp } from "./index.js";
import {
  TEST_ADMIN_PASSWORD,
  TEST_ADMIN_USERNAME,
  createAuthenticatedServerApp,
  seedAdminSession,
} from "./test-auth-helpers.js";

const tempDirs: string[] = [];
const openDatabases: HumDatabase[] = [];

// Minimal valid 1x1 PNG bytes (magic header + IHDR + IDAT + IEND).
const SAMPLE_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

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

function seedTrack(db: HumDatabase, libraryRootId: string, index: number, artworkHash?: string) {
  return db.tracks.upsertTrack({
    id: `trk-${index}`,
    libraryRootId,
    relativePath: `artist/album/0${index}.opus`,
    contentHash: `sha256:pl-test-${index}`,
    artworkHash: artworkHash ?? null,
    codec: "opus",
    bitrateKbps: 160,
    durationSeconds: 120 + index * 10,
    sizeBytes: 2_000_000,
    mtimeMs: 1_700_000_000_000 + index,
    metadata: {
      title: `Track ${index}`,
      artist: `Artist ${index}`,
      album: `Album ${index}`,
      albumArtist: `Artist ${index}`,
      trackNumber: index,
      year: 2025,
      genres: ["ambient"],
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

describe("@hum/server manual Playlists HTTP API & client contract", () => {
  it("round-trips all /api/playlists CRUD, track add/remove/reorder, and custom cover upload endpoints", async () => {
    const db = openTestDb();
    const artworkCacheDir = await makeTempDir("hum-playlist-covers-");
    const { app } = await createAuthenticatedServerApp({
      db,
      artworkCacheDir,
      maxArtworkBytes: 2048,
    });

    const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });
    const hash1 = "1".repeat(64);
    const hash2 = "2".repeat(64);
    const hash3 = "3".repeat(64);
    const t1 = seedTrack(db, root.id, 1, hash1);
    const t2 = seedTrack(db, root.id, 2, hash2);
    const t3 = seedTrack(db, root.id, 3, hash3);

    const fetchImpl: FetchLike = (input, init) => Promise.resolve(app.request(input, init));
    const client = createHumApiClient({ fetchImpl });

    // Empty initial list
    expect(await client.listPlaylists()).toEqual([]);

    // Create seeded playlist (snapshot use-case)
    const created = await client.createPlaylist({
      name: "Road Trip",
      description: "Night highway essentials",
      coverStyle: "gradient",
      coverPreset: "sunset",
      trackIds: [t1.id, t2.id, t1.id],
    });
    expect(created.name).toBe("Road Trip");
    expect(created.description).toBe("Night highway essentials");
    expect(created.coverStyle).toBe("gradient");
    expect(created.coverPreset).toBe("sunset");
    expect(created.trackCount).toBe(2);
    expect(created.mosaicArtworkHashes).toEqual([hash1, hash2]);

    // List reflects created playlist
    const listed = await client.listPlaylists();
    expect(listed.map((p) => p.id)).toEqual([created.id]);

    // Get detail returns metadata + ordered tracks
    const detail = await client.getPlaylist(created.id);
    expect(detail.playlist.id).toBe(created.id);
    expect(detail.totalCount).toBe(2);
    expect(detail.items.map((t) => t.id)).toEqual([t1.id, t2.id]);

    // Patch metadata + switch cover style
    const patched = await client.updatePlaylist(created.id, {
      name: "Midnight Highway",
      coverStyle: "mosaic",
    });
    expect(patched.name).toBe("Midnight Highway");
    expect(patched.coverStyle).toBe("mosaic");

    // Add tracks with duplicates (idempotent)
    const added = await client.addPlaylistTracks(created.id, [t2.id, t3.id, t1.id]);
    expect(added.addedCount).toBe(1);
    expect(added.skippedDuplicateIds).toEqual([t2.id, t1.id]);
    expect(added.playlist.trackCount).toBe(3);
    expect(added.playlist.mosaicArtworkHashes).toEqual([hash1, hash2, hash3]);

    // Reorder tracks atomically
    const reordered = await client.reorderPlaylistTracks(created.id, [t3.id, t1.id, t2.id]);
    expect(reordered.items.map((t) => t.id)).toEqual([t3.id, t1.id, t2.id]);
    expect(reordered.playlist.mosaicArtworkHashes).toEqual([hash3, hash1, hash2]);

    // Remove a track
    const afterRemove = await client.removePlaylistTrack(created.id, t1.id);
    expect(afterRemove.trackCount).toBe(2);
    expect(afterRemove.mosaicArtworkHashes).toEqual([hash3, hash2]);
    expect((await client.getPlaylist(created.id)).items.map((t) => t.id)).toEqual([t3.id, t2.id]);

    // Upload custom cover image (with traversal filename ignored safely) and verify served via /api/artwork/:hash
    const coverFile = new File([SAMPLE_PNG_BYTES], "../../evil-cover.png", { type: "image/png" });
    const withCover = await client.uploadPlaylistCover(created.id, coverFile);
    expect(withCover.coverStyle).toBe("custom");
    expect(withCover.coverImageHash).toMatch(/^[0-9a-f]{64}$/);

    const artworkResponse = await app.request(client.getArtworkUrl(withCover.coverImageHash ?? ""));
    expect(artworkResponse.status).toBe(200);
    expect(artworkResponse.headers.get("content-type")).toBe("image/png");
    expect(artworkResponse.headers.get("x-content-type-options")).toBe("nosniff");
    const servedBytes = new Uint8Array(await artworkResponse.arrayBuffer());
    expect(servedBytes).toEqual(SAMPLE_PNG_BYTES);

    // Delete playlist
    await client.deletePlaylist(created.id);
    expect(await client.listPlaylists()).toEqual([]);
  });

  it("enforces 400 validation, 404 not-found, cover upload safety, and 401 auth boundaries", async () => {
    const db = openTestDb();
    const artworkCacheDir = await makeTempDir("hum-playlist-errors-");
    const { app } = createServerApp({
      db,
      artworkCacheDir,
      maxArtworkBytes: 256,
    });
    await seedAdminSession(db);

    const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });
    const t1 = seedTrack(db, root.id, 1);

    // Unauthenticated request rejected with 401
    const unauthClient = createHumApiClient({
      fetchImpl: (input, init) => Promise.resolve(app.request(input, init)),
    });
    await expect(unauthClient.listPlaylists()).rejects.toMatchObject({
      name: "HumApiError",
      status: 401,
    });

    // Authenticated client
    let cookieHeader: string | null = null;
    const client = createHumApiClient({
      fetchImpl: async (input, init) => {
        const headers = new Headers(init?.headers);
        if (cookieHeader) {
          headers.set("Cookie", cookieHeader);
        }
        const res = await app.request(input, { ...init, headers });
        const setCookie = res.headers.get("set-cookie");
        if (setCookie) {
          cookieHeader = setCookie.split(";")[0] ?? null;
        }
        return res;
      },
    });
    await client.login({ username: TEST_ADMIN_USERNAME, password: TEST_ADMIN_PASSWORD });

    // 400 validation errors on create
    await expect(client.createPlaylist({ name: "   " })).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });
    await expect(
      client.createPlaylist({ name: "Bad Cover", coverStyle: "custom" }),
    ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });
    await expect(
      client.createPlaylist({ name: "Bad Gradient", coverStyle: "gradient" }),
    ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });

    // 404 when seeding with unknown trackId
    await expect(
      client.createPlaylist({ name: "Missing Track", trackIds: ["trk-nonexistent"] }),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

    const playlist = await client.createPlaylist({ name: "Boundary Test", trackIds: [t1.id] });

    // 400 on invalid patch, empty addTracks, invalid reorder permutation
    await expect(client.updatePlaylist(playlist.id, {})).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });
    await expect(
      client.updatePlaylist(playlist.id, { coverStyle: "custom" }),
    ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });
    await expect(client.addPlaylistTracks(playlist.id, [])).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });
    await expect(client.reorderPlaylistTracks(playlist.id, [])).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });
    await expect(client.reorderPlaylistTracks(playlist.id, [t1.id, t1.id])).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });

    // Cover upload security boundaries: SVG rejected, disguised HTML rejected, oversized rejected
    const svgFile = new File(["<svg onload=alert(1)></svg>"], "cover.svg", {
      type: "image/svg+xml",
    });
    await expect(client.uploadPlaylistCover(playlist.id, svgFile)).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });

    const disguisedHtml = new File(["<html><body>nope</body></html>"], "fake.jpg", {
      type: "image/jpeg",
    });
    await expect(client.uploadPlaylistCover(playlist.id, disguisedHtml)).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });

    const oversizedPng = new File(
      [new Uint8Array([...SAMPLE_PNG_BYTES, ...new Uint8Array(300)])],
      "big.png",
      {
        type: "image/png",
      },
    );
    await expect(client.uploadPlaylistCover(playlist.id, oversizedPng)).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });

    // 404 on unknown playlist IDs and unknown tracks
    await expect(client.getPlaylist("pl-unknown")).rejects.toBeInstanceOf(HumApiError);
    await expect(client.getPlaylist("pl-unknown")).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
    await expect(client.updatePlaylist("pl-unknown", { name: "X" })).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
    await expect(client.deletePlaylist("pl-unknown")).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
    await expect(client.addPlaylistTracks("pl-unknown", [t1.id])).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
    await expect(client.addPlaylistTracks(playlist.id, ["trk-unknown"])).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
    await expect(client.removePlaylistTrack(playlist.id, "trk-not-in-pl")).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
    await expect(client.removePlaylistTrack("pl-unknown", t1.id)).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
    await expect(client.reorderPlaylistTracks("pl-unknown", [])).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
    await expect(
      client.uploadPlaylistCover(
        "pl-unknown",
        new File([SAMPLE_PNG_BYTES], "cover.png", { type: "image/png" }),
      ),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
  });
});
