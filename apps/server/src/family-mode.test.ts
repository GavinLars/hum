import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type HumDatabase, openHumDatabase } from "@hum/db";
import { afterEach, describe, expect, it } from "vitest";
import { createAuthenticatedServerApp } from "./test-auth-helpers.js";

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

describe("@hum/server FamilyMode streaming, filtering, review, and clean-release discovery", () => {
  it("transparently swaps linked_track and generated_audio CleanVariants on stream under the original Track ID and excludes un-cleaned explicit tracks across all query endpoints", async () => {
    const db = openTestDb();
    const musicDir = await makeTempDir("hum-fm-music-");
    const cleanVariantsDir = await makeTempDir("hum-fm-clean-variants-");
    const outsideDir = await makeTempDir("hum-fm-outside-");

    const explicitBytes = Buffer.from("EXPLICIT-ORIGINAL-MP3-BYTES");
    const linkedCleanBytes = Buffer.from("LINKED-CLEAN-COUNTERPART-MP3-BYTES");
    const generatedCleanBytes = Buffer.from("GENERATED-STEM-SPLICED-CLEAN-MP3");
    const cleanTrackBytes = Buffer.from("REGULAR-CLEAN-TRACK-MP3");

    await writeFile(path.join(musicDir, "vampire-explicit.mp3"), explicitBytes);
    await writeFile(path.join(musicDir, "vampire-clean.mp3"), linkedCleanBytes);
    await writeFile(path.join(musicDir, "raw-explicit.mp3"), explicitBytes);
    await writeFile(path.join(musicDir, "sunshine.mp3"), cleanTrackBytes);
    await writeFile(path.join(cleanVariantsDir, "vampire-stem.mp3"), generatedCleanBytes);
    await writeFile(path.join(outsideDir, "secret.mp3"), Buffer.from("SECRET"));

    const root = db.libraryRoots.create({
      name: "Music",
      path: musicDir,
      kind: "watched",
    });

    const explicitLinkedTarget = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "vampire-explicit.mp3",
      contentHash: "hash-vamp-exp",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 219,
      sizeBytes: explicitBytes.length,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Vampire",
        artist: "Olivia Rodrigo",
        album: "GUTS",
        albumArtist: "Olivia Rodrigo",
        trackNumber: 1,
        year: 2023,
        genres: ["Pop"],
      },
      contentRating: "explicit",
      contentRatingSource: "tag",
    });

    const ownedCleanCounterpart = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "vampire-clean.mp3",
      contentHash: "hash-vamp-clean",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 219,
      sizeBytes: linkedCleanBytes.length,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Vampire (Clean)",
        artist: "Olivia Rodrigo",
        album: "GUTS (Clean)",
        albumArtist: "Olivia Rodrigo",
        trackNumber: 1,
        year: 2023,
        genres: ["Pop"],
      },
      contentRating: "clean",
      contentRatingSource: "tag",
    });

    const explicitUncleaned = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "raw-explicit.mp3",
      contentHash: "hash-raw-exp",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 200,
      sizeBytes: explicitBytes.length,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Raw Explicit Only",
        artist: "Uncleaned Artist",
        album: "Uncleaned Album",
        albumArtist: "Uncleaned Artist",
        trackNumber: 1,
        year: 2024,
        genres: ["Pop"],
      },
      contentRating: "explicit",
      contentRatingSource: "tag",
    });

    const regularClean = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "sunshine.mp3",
      contentHash: "hash-sunshine",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 190,
      sizeBytes: cleanTrackBytes.length,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Sunshine",
        artist: "Clean Artist",
        album: "Bright Album",
        albumArtist: "Clean Artist",
        trackNumber: 1,
        year: 2024,
        genres: ["Pop"],
      },
      contentRating: "clean",
      contentRatingSource: "tag",
    });

    const popPlaylist = db.smartPlaylists.create({
      name: "All Pop",
      ruleGroup: {
        combinator: "and",
        conditions: [{ field: "genre", operator: "includes", value: "Pop" }],
        groups: [],
      },
      sortOrder: { field: "title", direction: "asc" },
      limit: null,
    });

    const { app } = await createAuthenticatedServerApp({
      db,
      cleanVariantsDir,
      cleanReleaseMinIntervalMs: 0,
      cleanReleaseFetch: async (url) => {
        if (url.includes("itunes.apple.com")) {
          return new Response(
            JSON.stringify({
              results: [
                {
                  trackName: "Raw Explicit Only (Clean)",
                  artistName: "Uncleaned Artist",
                  collectionName: "Uncleaned Album (Clean)",
                  releaseDate: "2024-03-01T00:00:00Z",
                  trackViewUrl: "https://music.apple.com/us/album/example",
                  trackExplicitness: "cleaned",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ recordings: [] }), { status: 200 });
      },
    });

    // Review endpoint suggests ownedCleanCounterpart for explicitLinkedTarget
    const reviewRes = await app.request("/api/family-mode/review?filter=needs_clean");
    expect(reviewRes.status).toBe(200);
    const reviewBody = (await reviewRes.json()) as {
      items: Array<{ track: { id: string }; suggestedCleanTrack: { id: string } | null }>;
    };
    const vampItem = reviewBody.items.find((item) => item.track.id === explicitLinkedTarget.id);
    expect(vampItem?.suggestedCleanTrack?.id).toBe(ownedCleanCounterpart.id);

    // Reject path traversal when registering generated_audio CleanVariant
    const badVariantRes = await app.request(
      `/api/tracks/${explicitLinkedTarget.id}/clean-variant`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "generated_audio",
          generatedAudioPath: "../secret.mp3",
        }),
      },
    );
    expect(badVariantRes.status).toBe(400);

    // Link owned clean counterpart to explicitLinkedTarget
    const linkRes = await app.request(`/api/tracks/${explicitLinkedTarget.id}/clean-variant`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "linked_track",
        linkedTrackId: ownedCleanCounterpart.id,
      }),
    });
    expect(linkRes.status).toBe(200);

    // FamilyMode OFF streams original audio
    const origStreamRes = await app.request(`/api/tracks/${explicitLinkedTarget.id}/stream`);
    expect(origStreamRes.status).toBe(200);
    expect(origStreamRes.headers.get("X-Hum-Audio-Variant")).toBe("original");
    expect(Buffer.from(await origStreamRes.arrayBuffer())).toEqual(explicitBytes);

    // Turn FamilyMode ON via PATCH /api/settings
    const patchSettingsRes = await app.request("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ familyMode: true }),
    });
    expect(patchSettingsRes.status).toBe(200);
    const settingsJson = (await patchSettingsRes.json()) as {
      familyMode: boolean;
      explicitTrackCount: number;
      cleanedTrackCount: number;
      uncleanedExplicitTrackCount: number;
    };
    expect(settingsJson.familyMode).toBe(true);
    expect(settingsJson.explicitTrackCount).toBe(2);
    expect(settingsJson.cleanedTrackCount).toBe(1);
    expect(settingsJson.uncleanedExplicitTrackCount).toBe(1);

    // FamilyMode ON transparently streams linked clean audio under original Track ID!
    const linkedStreamRes = await app.request(`/api/tracks/${explicitLinkedTarget.id}/stream`);
    expect(linkedStreamRes.status).toBe(200);
    expect(linkedStreamRes.headers.get("X-Hum-Audio-Variant")).toBe("clean");
    expect(Buffer.from(await linkedStreamRes.arrayBuffer())).toEqual(linkedCleanBytes);

    // Switch to generated_audio CleanVariant and verify transparent streaming from data/clean-variants/
    const genRes = await app.request(`/api/tracks/${explicitLinkedTarget.id}/clean-variant`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "generated_audio",
        generatedAudioPath: "vampire-stem.mp3",
      }),
    });
    expect(genRes.status).toBe(200);

    const genStreamRes = await app.request(`/api/tracks/${explicitLinkedTarget.id}/stream`);
    expect(genStreamRes.status).toBe(200);
    expect(genStreamRes.headers.get("X-Hum-Audio-Variant")).toBe("clean");
    expect(Buffer.from(await genStreamRes.arrayBuffer())).toEqual(generatedCleanBytes);

    // Explicit ?variant=original bypasses swap cleanly
    const forcedOrigRes = await app.request(
      `/api/tracks/${explicitLinkedTarget.id}/stream?variant=original`,
    );
    expect(forcedOrigRes.headers.get("X-Hum-Audio-Variant")).toBe("original");
    expect(Buffer.from(await forcedOrigRes.arrayBuffer())).toEqual(explicitBytes);

    // Fail-closed: streaming an un-cleaned explicit track while FamilyMode is ON returns 403,
    // and requesting ?variant=clean explicitly returns 404 (never silently serves explicit audio).
    const blockedStreamRes = await app.request(`/api/tracks/${explicitUncleaned.id}/stream`);
    expect(blockedStreamRes.status).toBe(403);
    const missingCleanStreamRes = await app.request(
      `/api/tracks/${explicitUncleaned.id}/stream?variant=clean`,
    );
    expect(missingCleanStreamRes.status).toBe(404);
    const explicitAdminPreviewRes = await app.request(
      `/api/tracks/${explicitUncleaned.id}/stream?variant=original`,
    );
    expect(explicitAdminPreviewRes.status).toBe(200);
    expect(explicitAdminPreviewRes.headers.get("X-Hum-Audio-Variant")).toBe("original");

    // Reject linking an explicit Track as another explicit Track's CleanVariant
    const badExplicitLinkRes = await app.request(
      `/api/tracks/${explicitLinkedTarget.id}/clean-variant`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "linked_track",
          linkedTrackId: explicitUncleaned.id,
        }),
      },
    );
    expect(badExplicitLinkRes.status).toBe(400);

    // Query endpoints exclude explicitUncleaned while keeping explicitLinkedTarget
    const tracksRes = await app.request("/api/tracks");
    const tracksJson = (await tracksRes.json()) as { items: Array<{ id: string }> };
    expect(tracksJson.items.map((t) => t.id)).not.toContain(explicitUncleaned.id);
    expect(tracksJson.items.map((t) => t.id)).toContain(explicitLinkedTarget.id);

    const albumsRes = await app.request("/api/albums");
    const albumsJson = (await albumsRes.json()) as { items: Array<{ album: string }> };
    expect(albumsJson.items.map((a) => a.album)).not.toContain("Uncleaned Album");
    expect(albumsJson.items.map((a) => a.album)).toContain("GUTS");

    const spRes = await app.request(`/api/smart-playlists/${popPlaylist.id}/tracks`);
    const spJson = (await spRes.json()) as { items: Array<{ id: string }> };
    expect(spJson.items.map((t) => t.id)).not.toContain(explicitUncleaned.id);
    expect(spJson.items.map((t) => t.id)).toContain(explicitLinkedTarget.id);

    const searchRes = await app.request("/api/search?q=Raw+Explicit");
    const searchJson = (await searchRes.json()) as { tracks: Array<{ id: string }> };
    expect(searchJson.tracks).toHaveLength(0);

    const radioRes = await app.request("/api/radio", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        seed: { kind: "track", trackId: regularClean.id },
        limit: 10,
      }),
    });
    expect(radioRes.status).toBe(200);
    const radioJson = (await radioRes.json()) as { tracks: Array<{ id: string }> };
    expect(radioJson.tracks.map((t) => t.id)).not.toContain(explicitUncleaned.id);
    expect(radioJson.tracks.map((t) => t.id)).toContain(explicitLinkedTarget.id);

    // Clean-release external lookup (iTunes)
    const cleanRelRes = await app.request(`/api/tracks/${explicitUncleaned.id}/clean-releases`);
    expect(cleanRelRes.status).toBe(200);
    const cleanRelJson = (await cleanRelRes.json()) as {
      source: string;
      found: boolean;
      candidates: Array<{ explicitness: string }>;
    };
    expect(cleanRelJson.source).toBe("itunes");
    expect(cleanRelJson.found).toBe(true);
    expect(cleanRelJson.candidates[0]?.explicitness).toBe("cleaned");

    // Manual override marks uncleaned track as clean
    const overrideRes = await app.request(`/api/tracks/${explicitUncleaned.id}/content-rating`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contentRating: "clean" }),
    });
    expect(overrideRes.status).toBe(200);
    const tracksAfterOverride = (await (await app.request("/api/tracks")).json()) as {
      items: Array<{ id: string }>;
    };
    expect(tracksAfterOverride.items.map((t) => t.id)).toContain(explicitUncleaned.id);

    // Verify cleanVariantsDir mkdir isn't unused
    await mkdir(cleanVariantsDir, { recursive: true });
  });
});
