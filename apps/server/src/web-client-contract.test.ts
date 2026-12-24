import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type HumDatabase, openHumDatabase } from "@hum/db";
import { TrackListSortFieldSchema } from "@hum/domain";
import type { AudioMetadataReader } from "@hum/library-indexer";
import { type FetchLike, createHumApiClient } from "@hum/web/api-client";
import { afterEach, describe, expect, it } from "vitest";
import { createServerApp } from "./index.js";
import { TEST_ADMIN_PASSWORD, TEST_ADMIN_USERNAME } from "./test-auth-helpers.js";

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
  return async (_filePath, { relativePath, extension }) => ({
    codec: extension.slice(1),
    bitrateKbps: 320,
    durationSeconds: 185,
    metadata: {
      title: path.basename(relativePath, extension),
      artist: "Contract Artist",
      album: "Contract Album",
      albumArtist: "Contract Artist",
      trackNumber: 1,
      year: 2025,
      genres: ["ambient"],
    },
  });
}

function createRealToneWavBytes(durationMs = 1000): Uint8Array {
  const sampleRate = 44100;
  const numSamples = Math.floor((sampleRate * durationMs) / 1000);
  const dataByteLength = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, value: string): void => {
    for (let i = 0; i < value.length; i += 1) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataByteLength, true);
  for (let i = 0; i < numSamples; i += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.25 * 32767);
    view.setInt16(44 + i * 2, sample, true);
  }
  return new Uint8Array(buffer);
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

describe("@hum/web HumApiClient <-> @hum/server Hono contract", () => {
  it("round-trips auth, uploads, track listing, metadata, tags, preferences, and play counts against the real server", async () => {
    const db = openTestDb();
    const uploadsDir = await makeTempDir("hum-contract-uploads-");
    const artworkCacheDir = await makeTempDir("hum-contract-artwork-");
    const artistMediaDir = await makeTempDir("hum-contract-artist-media-");
    const { app, audioAnalysisRunner, metadataEnricher, transcodePrewarmRunner } = createServerApp({
      db,
      artworkCacheDir,
      artistMediaDir,
      artistMediaMinIntervalMs: 0,
      artistMediaFetch: async (url) => {
        if (url.includes("/search/artist")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 4242,
                  name: "Contract Artist",
                  picture_xl:
                    "https://e-cdns-images.dzcdn.net/images/artist/contract/1000x1000.jpg",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/related")) {
          return new Response(JSON.stringify({ data: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.includes("wikipedia.org")) {
          return new Response(
            JSON.stringify({
              extract: "Contract Artist is an electronic ambient project.",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("theaudiodb.com")) {
          return new Response(JSON.stringify({ artists: null }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(
          new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]),
          { status: 200, headers: { "Content-Type": "image/jpeg" } },
        );
      },
      readMetadata: createStubMetadataReader(),
      lrclibFetch: async (input) => {
        const parsed = new URL(input);
        if (parsed.pathname === "/api/search") {
          return new Response(
            JSON.stringify([
              {
                id: 77,
                trackName: "Midnight Drift",
                artistName: "Contract Artist",
                albumName: "Contract Album",
                duration: 180,
                plainLyrics: "Midnight drift across the city",
                syncedLyrics: "[00:05.00]Midnight drift across the city",
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            plainLyrics: "Midnight drift across the city",
            syncedLyrics: "[00:05.00]Midnight drift across the city",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
      musicBrainzMinIntervalMs: 0,
      musicBrainzFetch: async () =>
        new Response(
          JSON.stringify({
            "release-groups": [
              {
                score: 100,
                title: "Contract Album",
                "primary-type": "Album",
                "first-release-date": "1998-05-12",
                tags: [{ name: "electronic", count: 10 }],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      popularityMinIntervalMs: 0,
      popularityMaxRetries: 0,
      popularityFetch: async (url) => {
        if (url.includes("/search/artist")) {
          return new Response(
            JSON.stringify({
              data: [{ id: 4242, name: "Contract Artist", nb_fan: 120_000 }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            data: [
              { id: 1001, title: "Midnight Drift" },
              { id: 1002, title: "Unowned Single" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
      cleanReleaseMinIntervalMs: 0,
      cleanReleaseFetch: async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                trackName: "Midnight Drift (Clean)",
                artistName: "Contract Artist",
                collectionName: "Contract Album (Clean)",
                releaseDate: "2025-01-01T00:00:00Z",
                trackViewUrl: "https://music.apple.com/us/album/contract-clean",
                trackExplicitness: "cleaned",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    });

    db.libraryRoots.create({
      name: "Uploads",
      path: uploadsDir,
      kind: "uploads",
    });

    const cookieJar = new Map<string, string>();
    const fetchImpl: FetchLike = async (input, init) => {
      const headers = new Headers(init?.headers);
      if (cookieJar.size > 0) {
        headers.set(
          "Cookie",
          Array.from(cookieJar.entries())
            .map(([name, val]) => `${name}=${val}`)
            .join("; "),
        );
      }
      const response = await app.request(input, { ...init, headers });
      const getSetCookie = (response.headers as Headers & { getSetCookie?: () => string[] })
        .getSetCookie;
      const setCookies =
        typeof getSetCookie === "function"
          ? getSetCookie.call(response.headers)
          : response.headers.get("set-cookie")
            ? [response.headers.get("set-cookie") ?? ""]
            : [];
      for (const rawSetCookie of setCookies) {
        const pair = rawSetCookie.split(";")[0]?.trim() ?? "";
        const eqIdx = pair.indexOf("=");
        if (eqIdx <= 0) {
          continue;
        }
        const name = pair.slice(0, eqIdx).trim();
        const val = pair.slice(eqIdx + 1).trim();
        if (val.length === 0 || /Max-Age=0/i.test(rawSetCookie)) {
          cookieJar.delete(name);
        } else {
          cookieJar.set(name, val);
        }
      }
      return response;
    };

    const rawClient = createHumApiClient({ fetchImpl });
    const exercisedClientMethods = new Set<string>();
    const client = new Proxy(rawClient, {
      get(target, prop, receiver) {
        const value: unknown = Reflect.get(target, prop, receiver);
        if (typeof prop === "string" && typeof value === "function") {
          return (...args: unknown[]): unknown => {
            exercisedClientMethods.add(prop);
            return Reflect.apply(value, target, args);
          };
        }
        return value;
      },
    });

    // Auth status + one-time admin setup + login + change-password + auth/me
    const setupNeededAuth = await client.getAuthStatus();
    expect(setupNeededAuth).toEqual({
      state: "needs_admin_setup",
      actor: null,
      effectiveProfile: null,
      isImpersonating: false,
    });

    const setupAdminRes = await client.setupAdmin({
      username: TEST_ADMIN_USERNAME,
      displayName: "Gavin",
      password: TEST_ADMIN_PASSWORD,
      deviceLabel: "Contract Admin Browser",
    });
    expect(setupAdminRes.state).toBe("authenticated");
    expect(setupAdminRes.actor.role).toBe("admin");
    expect(setupAdminRes.isImpersonating).toBe(false);

    const meAfterSetup = await client.getAuthMe();
    expect(meAfterSetup.state).toBe("authenticated");
    expect(meAfterSetup.actor?.username).toBe(TEST_ADMIN_USERNAME);

    const changedPw = await client.changePassword({
      currentPassword: TEST_ADMIN_PASSWORD,
      newPassword: "new-contract-password-456",
    });
    expect(changedPw.updated).toBe(true);
    expect(changedPw.profile.username).toBe(TEST_ADMIN_USERNAME);

    const loggedOutAfterSetup = await client.logout();
    expect(loggedOutAfterSetup.state).toBe("unauthenticated");

    const initialAuth = await client.getAuthStatus();
    expect(initialAuth).toEqual({
      state: "unauthenticated",
      actor: null,
      effectiveProfile: null,
      isImpersonating: false,
    });

    const loggedIn = await client.login({
      username: TEST_ADMIN_USERNAME,
      password: "new-contract-password-456",
    });
    expect(loggedIn.state).toBe("authenticated");
    expect(loggedIn.actor.role).toBe("admin");
    expect(loggedIn.isImpersonating).toBe(false);

    // Library roots CRUD + manual ScanRun triggers
    const roots = await client.listLibraryRoots();
    expect(roots).toHaveLength(1);
    expect(roots[0]?.kind).toBe("uploads");

    const watchedDir = await makeTempDir("hum-contract-watched-");
    const createdRoot = await client.createLibraryRoot({
      name: "Contract Watched",
      path: watchedDir,
      kind: "watched",
    });
    expect(createdRoot.name).toBe("Contract Watched");
    expect(createdRoot.kind).toBe("watched");

    const triggeredRuns = await client.triggerScan(createdRoot.id);
    expect(triggeredRuns).toHaveLength(1);
    expect(triggeredRuns[0]?.status).toBe("completed");
    expect(triggeredRuns[0]?.libraryRootIds).toEqual([createdRoot.id]);

    const allTriggeredRuns = await client.triggerScan();
    expect(allTriggeredRuns.length).toBeGreaterThanOrEqual(2);

    const recentScans = await client.listScanRuns(10);
    expect(recentScans.length).toBeGreaterThanOrEqual(2);
    expect(recentScans[0]?.status).toBe("completed");

    await client.deleteLibraryRoot(createdRoot.id);
    const remainingRoots = await client.listLibraryRoots();
    expect(remainingRoots.map((r) => r.id)).toEqual([roots[0]?.id]);

    // Upload audio file
    const audioFile = new File([new Uint8Array([0x49, 0x44, 0x33, 0x03])], "midnight-drift.mp3", {
      type: "audio/mpeg",
    });
    const uploaded = await client.uploadTrackFile(audioFile);
    expect(uploaded.track.metadata.title).toBe("midnight-drift");
    expect(uploaded.relativePath).toContain("midnight-drift.mp3");

    // List tracks across every canonical TrackListSortField
    for (const sortBy of TrackListSortFieldSchema.options) {
      const page = await client.listTracks({ sortBy, sortDirection: "desc", limit: 25 });
      expect(page.totalCount).toBe(1);
      expect(page.items[0]?.id).toBe(uploaded.track.id);
    }

    // Browse Albums, Artists, and Genres endpoints (Tickets 016, 021, 022)
    const albumsPage = await client.listAlbums({
      sortBy: "album",
      sortDirection: "asc",
      limit: 25,
    });
    expect(albumsPage.totalCount).toBe(1);
    expect(albumsPage.items[0]?.album).toBe("Contract Album");

    const artistsPage = await client.listArtists({
      sortBy: "artist",
      sortDirection: "asc",
      limit: 25,
    });
    expect(artistsPage.totalCount).toBe(1);
    expect(artistsPage.items[0]?.artist).toBe("Contract Artist");

    const genresBeforeEnrich = await client.listGenres();
    expect(genresBeforeEnrich).toEqual([{ genre: "ambient", trackCount: 1 }]);

    // Canonical URL builders
    expect(
      client.getTrackStreamUrl(uploaded.track.id, {
        profile: "transcoded",
        quality: "high",
        ios: true,
        mode: "progressive",
      }),
    ).toBe(
      `/api/tracks/${encodeURIComponent(uploaded.track.id)}/stream?profile=transcoded&quality=high&ios=1&mode=progressive`,
    );
    const sampleHash = "a".repeat(64);
    expect(client.getArtworkUrl(sampleHash, { square: true })).toBe(
      `/api/artwork/${sampleHash}?square=1`,
    );

    // Preference + metadata + tags + play count
    const liked = await client.setTrackPreference(uploaded.track.id, "liked");
    expect(liked.preference).toBe("liked");

    const patched = await client.updateTrackMetadata(uploaded.track.id, {
      title: "Midnight Drift (Remastered)",
      year: 2026,
    });
    expect(patched.metadata.title).toBe("Midnight Drift (Remastered)");
    expect(patched.metadata.year).toBe(2026);

    // Uploaded ambient track is automatically tagged into matching Vibes (Ticket 056)
    expect(uploaded.track.autoVibeIds?.length ?? 0).toBeGreaterThan(0);
    expect(uploaded.track.tags).toContain("focus");

    const tagged = await client.attachTrackTag(uploaded.track.id, "late-night");
    expect(tagged.tags).toContain("late-night");

    const tags = await client.listTags();
    expect(tags.map((t) => t.name)).toContain("late-night");

    const untagged = await client.detachTrackTag(uploaded.track.id, "late-night");
    expect(untagged.tags).not.toContain("late-night");

    const played = await client.recordTrackPlay(uploaded.track.id);
    expect(played.playCount).toBe(1);

    // PlayEvent ingestion + ListeningRecap contract round-trip
    const playEventRes = await client.recordTrackPlayEvent(uploaded.track.id, {
      listenedSeconds: 150,
      completed: true,
    });
    expect(playEventRes.countedAsPlay).toBe(true);
    expect(playEventRes.track.playCount).toBe(2);
    expect(playEventRes.playEvent.listenedSeconds).toBe(150);

    const recap = await client.getListeningRecap({ range: "7d" });
    expect(recap.range).toBe("7d");
    expect(recap.totalListenedSeconds).toBe(150);
    expect(recap.totalPlays).toBe(1);
    expect(recap.topArtists[0]?.artist).toBe("Contract Artist");
    expect(recap.topTracks[0]?.track.id).toBe(uploaded.track.id);
    expect(recap.topAlbums[0]?.album).toBe("Contract Album");

    // Recap History inspection & cleanup contract round-trip (Ticket 061b)
    const extraPlay = await client.recordTrackPlayEvent(uploaded.track.id, {
      listenedSeconds: 45,
      completed: false,
      playedAt: "2026-01-15T10:00:00.000Z",
    });
    const historyDays = await client.listRecapHistoryDays(30);
    expect(historyDays.some((d) => d.day === "2026-01-15")).toBe(true);
    const jan15Events = await client.listRecapHistoryEvents("2026-01-15");
    expect(jan15Events.map((ev) => ev.id)).toContain(extraPlay.playEvent.id);
    const deletedHistory = await client.deleteRecapHistory({
      mode: "events",
      eventIds: [extraPlay.playEvent.id],
    });
    expect(deletedHistory).toEqual({
      deletedCount: 1,
      affectedTrackIds: [uploaded.track.id],
    });
    expect(await client.listRecapHistoryEvents("2026-01-15")).toEqual([]);

    const prewarmed = await client.prewarmTrack(uploaded.track.id);
    expect(prewarmed).toEqual({
      status: "not_needed",
      profile: "direct",
      transcodeFormat: null,
      targetBitrateKbps: null,
    });

    const lyrics = await client.getTrackLyrics(uploaded.track.id);
    expect(lyrics.status).toBe("found");
    if (lyrics.status === "found") {
      expect(lyrics.source).toBe("lrclib");
      expect(lyrics.syncedLines).toHaveLength(1);
      expect(lyrics.syncedLines[0]?.text).toBe("Midnight drift across the city");
    }

    const candidates = await client.getTrackLyricsCandidates(uploaded.track.id);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.id).toBe("77");

    const savedManual = await client.saveTrackLyrics(uploaded.track.id, {
      syncedLrc: "[00:02.00]Edited contract line",
      source: "manual",
    });
    expect(savedManual.status).toBe("found");
    if (savedManual.status === "found") {
      expect(savedManual.source).toBe("manual");
      expect(savedManual.syncedLines[0]?.text).toBe("Edited contract line");
    }

    // SmartPlaylist CRUD + nested AND/OR preview + track evaluation
    const nestedRuleGroup = {
      combinator: "and" as const,
      conditions: [
        { field: "preference" as const, operator: "equals" as const, value: "liked" as const },
      ],
      groups: [
        {
          combinator: "or" as const,
          conditions: [
            { field: "genre" as const, operator: "contains" as const, value: "ambient" },
            { field: "playCount" as const, operator: "gte" as const, value: 1 },
          ],
          groups: [],
        },
      ],
    };

    const preview = await client.previewSmartPlaylist({
      ruleGroup: nestedRuleGroup,
      sortOrder: { field: "addedAt", direction: "desc" },
      limit: 50,
    });
    expect(preview.totalCount).toBe(1);
    expect(preview.items[0]?.id).toBe(uploaded.track.id);

    const createdPlaylist = await client.createSmartPlaylist({
      name: "Late Night Ambient",
      ruleGroup: nestedRuleGroup,
      sortOrder: { field: "addedAt", direction: "desc" },
      limit: 25,
    });
    expect(createdPlaylist.name).toBe("Late Night Ambient");

    const listedPlaylists = await client.listSmartPlaylists();
    expect(listedPlaylists.map((p) => p.id)).toEqual([createdPlaylist.id]);

    const evaluated = await client.evaluateSmartPlaylistTracks(createdPlaylist.id);
    expect(evaluated.smartPlaylist.id).toBe(createdPlaylist.id);
    expect(evaluated.totalCount).toBe(1);
    expect(evaluated.items[0]?.id).toBe(uploaded.track.id);

    const updatedPlaylist = await client.updateSmartPlaylist(createdPlaylist.id, {
      name: "Midnight Ambient Picks",
      limit: 10,
    });
    expect(updatedPlaylist.name).toBe("Midnight Ambient Picks");
    expect(updatedPlaylist.limit).toBe(10);

    await client.deleteSmartPlaylist(createdPlaylist.id);
    expect(await client.listSmartPlaylists()).toEqual([]);

    // Manual Playlist CRUD + duplicate-free track add/remove/reorder + custom cover upload
    const manualPlaylist = await client.createPlaylist({
      name: "Contract Manual Playlist",
      description: "Saved from contract test",
      coverStyle: "gradient",
      coverPreset: "ocean",
      trackIds: [uploaded.track.id],
    });
    expect(manualPlaylist.name).toBe("Contract Manual Playlist");
    expect(manualPlaylist.trackCount).toBe(1);

    const manualPlaylists = await client.listPlaylists();
    expect(manualPlaylists.map((p) => p.id)).toEqual([manualPlaylist.id]);

    const manualDetail = await client.getPlaylist(manualPlaylist.id);
    expect(manualDetail.totalCount).toBe(1);
    expect(manualDetail.items[0]?.id).toBe(uploaded.track.id);

    const updatedManual = await client.updatePlaylist(manualPlaylist.id, {
      name: "Contract Manual Playlist Renamed",
      coverStyle: "mosaic",
    });
    expect(updatedManual.name).toBe("Contract Manual Playlist Renamed");

    const addDupes = await client.addPlaylistTracks(manualPlaylist.id, [uploaded.track.id]);
    expect(addDupes.addedCount).toBe(0);
    expect(addDupes.skippedDuplicateIds).toEqual([uploaded.track.id]);

    const reorderedManual = await client.reorderPlaylistTracks(manualPlaylist.id, [
      uploaded.track.id,
    ]);
    expect(reorderedManual.items.map((t) => t.id)).toEqual([uploaded.track.id]);

    const tinyPng = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f,
      0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00,
      0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
      0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ]);
    const coveredManual = await client.uploadPlaylistCover(
      manualPlaylist.id,
      new File([tinyPng], "cover.png", { type: "image/png" }),
    );
    expect(coveredManual.coverStyle).toBe("custom");
    expect(coveredManual.coverImageHash).toMatch(/^[0-9a-f]{64}$/);

    const afterManualRemove = await client.removePlaylistTrack(
      manualPlaylist.id,
      uploaded.track.id,
    );
    expect(afterManualRemove.trackCount).toBe(0);

    await client.deletePlaylist(manualPlaylist.id);
    expect(await client.listPlaylists()).toEqual([]);

    // Equalizer ListeningProfiles + TrackEqOverride round-trip
    const eqProfiles = await client.listListeningProfiles();
    expect(eqProfiles.map((p) => p.name)).toEqual([
      "Flat",
      "Car",
      "Over-Ear Headphones",
      "AirPods / Earbuds",
      "Phone Speaker",
      "Bluetooth Speaker",
      "Desktop",
    ]);

    const customProfile = await client.createListeningProfile({
      name: "Contract Studio",
      bands: { hz60: 2, hz230: -1, hz910: 0, hz3600: 1.5, hz14000: 1 },
      preampDb: -0.5,
    });
    expect(customProfile.isBuiltIn).toBe(false);

    const updatedProfile = await client.updateListeningProfile(customProfile.id, {
      bands: { hz60: 3, hz230: -1, hz910: 0.5, hz3600: 2, hz14000: 1.5 },
      preampDb: -1,
    });
    expect(updatedProfile.bands.hz60).toBe(3);

    await client.deleteListeningProfile(customProfile.id);

    expect(await client.getTrackEqOverride(uploaded.track.id)).toBeNull();
    const savedOverride = await client.saveTrackEqOverride(uploaded.track.id, {
      bands: { hz60: 2.5, hz230: 0, hz910: -1, hz3600: 1, hz14000: 2 },
      preampDb: -1,
    });
    expect(savedOverride.trackId).toBe(uploaded.track.id);
    expect(await client.getTrackEqOverride(uploaded.track.id)).toEqual(savedOverride);

    await client.resetTrackEqOverride(uploaded.track.id);
    expect(await client.getTrackEqOverride(uploaded.track.id)).toBeNull();

    // TrackAudioAnalysis + Library Batch Analysis round-trip via real FFmpeg
    const wavUpload = await client.uploadTrackFile(
      new File([createRealToneWavBytes(1000)], "analysis-tone.wav", { type: "audio/wav" }),
    );
    expect(await client.getTrackAudioAnalysis(wavUpload.track.id)).toBeNull();

    const analyzed = await client.analyzeTrackAudio(wavUpload.track.id);
    expect(analyzed.trackId).toBe(wavUpload.track.id);
    expect(Number.isFinite(analyzed.integratedLufs)).toBe(true);
    expect(await client.getTrackAudioAnalysis(wavUpload.track.id)).toEqual(analyzed);

    const statusBeforeBatch = await client.getLibraryAudioAnalysisStatus();
    expect(statusBeforeBatch.totalTracks).toBe(2);
    expect(statusBeforeBatch.analyzedTracks).toBe(1);
    expect(statusBeforeBatch.unanalyzedTracks).toBe(1);

    const startedBatch = await client.startLibraryAudioAnalysis();
    expect(["running", "completed"]).toContain(startedBatch.state);
    await audioAnalysisRunner.waitForIdle();

    const statusAfterBatch = await client.getLibraryAudioAnalysisStatus();
    expect(statusAfterBatch.state).toBe("completed");
    expect(statusAfterBatch.totalTracks).toBe(2);

    // AudioFeatures status + missing heuristic estimation round-trip (Ticket 055)
    // wavUpload was analyzed by real FFmpeg above (auto-populating heuristic AudioFeatures),
    // while uploaded (synthetic dummy MP3) still lacks AudioFeatures until estimated.
    expect(analyzed.audioFeatures?.featuresSource).toBe("heuristic");
    const featuresStatusBefore = await client.getAudioFeaturesStatus();
    expect(featuresStatusBefore).toEqual({
      totalTracks: 2,
      pythonDspCount: 0,
      heuristicCount: 1,
      unanalyzedCount: 1,
    });

    const estimateResult = await client.estimateMissingAudioFeatures();
    expect(estimateResult).toEqual({
      estimatedCount: 1,
      skippedPythonDspCount: 0,
      skippedExistingHeuristicCount: 1,
      status: {
        totalTracks: 2,
        pythonDspCount: 0,
        heuristicCount: 2,
        unanalyzedCount: 0,
      },
    });

    // Upgrade wavUpload to python_dsp and confirm heuristic re-estimation never downgrades it
    db.eq.upsertTrackAudioFeatures(wavUpload.track.id, {
      bpm: 124,
      musicalKey: "8A",
      energy: 0.77,
      valence: 0.65,
      introSilenceMs: 120,
      outroSilenceMs: 450,
      featuresSource: "python_dsp",
    });

    const reestimateResult = await client.estimateMissingAudioFeatures({
      reestimateHeuristic: true,
    });
    expect(reestimateResult.estimatedCount).toBe(1);
    expect(reestimateResult.skippedPythonDspCount).toBe(1);
    expect(reestimateResult.status).toEqual({
      totalTracks: 2,
      pythonDspCount: 1,
      heuristicCount: 1,
      unanalyzedCount: 0,
    });
    expect((await client.getTrackAudioAnalysis(wavUpload.track.id))?.audioFeatures).toEqual({
      bpm: 124,
      musicalKey: "8A",
      energy: 0.77,
      valence: 0.65,
      introSilenceMs: 120,
      outroSilenceMs: 450,
      featuresSource: "python_dsp",
    });

    // MusicBrainz metadata enrichment round-trip
    const initialEnrichStatus = await client.getMetadataEnrichmentStatus();
    expect(initialEnrichStatus.state).toBe("idle");

    const startedEnrich = await client.startMetadataEnrichment({ overwrite: false });
    expect(["running", "completed"]).toContain(startedEnrich.state);
    await metadataEnricher.waitForIdle();

    const completedEnrich = await client.getMetadataEnrichmentStatus();
    expect(completedEnrich.state).toBe("completed");
    expect(completedEnrich.totalAlbums).toBe(1);
    expect(completedEnrich.processedAlbums).toBe(1);
    expect(completedEnrich.attempted).toBe(1);
    expect(completedEnrich.enriched).toBe(1);
    expect(completedEnrich.stillMissed).toBe(0);
    expect(completedEnrich.updatedTracks).toBe(2);
    expect(completedEnrich.retryMissed).toBe(false);

    const retryMissedEnrich = await client.startMetadataEnrichment({ retryMissed: true });
    expect(retryMissedEnrich.state).toBe("completed");
    expect(retryMissedEnrich.retryMissed).toBe(true);
    expect(retryMissedEnrich.attempted).toBe(0);
    expect(retryMissedEnrich.enriched).toBe(0);
    expect(retryMissedEnrich.stillMissed).toBe(0);

    // Library Settings (Hide Live Recordings + Desktop Crossfade) round-trip + filtering + liked override
    const initialSettings = await client.getLibrarySettings();
    expect(initialSettings.hideLiveRecordings).toBe(false);
    expect(initialSettings.crossfadeSeconds).toBe(0);
    expect(initialSettings.smartCrossfade).toBe(true);

    const crossfadeUpdated = await client.updateLibrarySettings({
      crossfadeSeconds: 6,
      smartCrossfade: false,
    });
    expect(crossfadeUpdated.crossfadeSeconds).toBe(6);
    expect(crossfadeUpdated.smartCrossfade).toBe(false);
    const crossfadeReset = await client.updateLibrarySettings({
      crossfadeSeconds: 0,
      smartCrossfade: true,
    });
    expect(crossfadeReset.crossfadeSeconds).toBe(0);
    expect(crossfadeReset.smartCrossfade).toBe(true);

    await client.updateTrackMetadata(wavUpload.track.id, {
      title: "Analysis Tone (Live at Red Rocks)",
      album: "Live At Red Rocks",
    });

    const settingsEnabled = await client.updateLibrarySettings({ hideLiveRecordings: true });
    expect(settingsEnabled.hideLiveRecordings).toBe(true);
    expect(settingsEnabled.hiddenLiveTrackCount).toBe(1);
    expect(settingsEnabled.likedLiveTrackCount).toBe(0);

    // Hidden live track is excluded from listTracks, albums, and smart playlist preview
    const visibleTracks = await client.listTracks();
    expect(visibleTracks.items.some((t) => t.id === wavUpload.track.id)).toBe(false);
    const hiddenOnly = await client.listTracks({ onlyHiddenLive: true });
    expect(hiddenOnly.items.map((t) => t.id)).toEqual([wavUpload.track.id]);
    const filteredAlbums = await client.listAlbums();
    expect(filteredAlbums.items.some((a) => a.album === "Live At Red Rocks")).toBe(false);

    // Liking the live track immediately keeps it visible even while hideLiveRecordings is true
    await client.setTrackPreference(wavUpload.track.id, "liked");
    const settingsAfterLike = await client.getLibrarySettings();
    expect(settingsAfterLike.hiddenLiveTrackCount).toBe(0);
    expect(settingsAfterLike.likedLiveTrackCount).toBe(1);
    const visibleAfterLike = await client.listTracks();
    expect(visibleAfterLike.items.some((t) => t.id === wavUpload.track.id)).toBe(true);

    // Reset setting to false
    const settingsReset = await client.updateLibrarySettings({ hideLiveRecordings: false });
    expect(settingsReset.hideLiveRecordings).toBe(false);

    // Universal Search endpoint (Ticket 044)
    const searchRes = await client.search({ q: "midnight drift" });
    expect(searchRes.query).toBe("midnight drift");
    expect(searchRes.topResult?.kind).toBe("track");
    expect(searchRes.tracks.some((t) => t.id === uploaded.track.id)).toBe(true);
    expect(searchRes.albums).toEqual([]);
    expect(searchRes.artists).toEqual([]);

    const vibeSearch = await client.search({ q: "late night" });
    expect(vibeSearch.vibes.some((v) => v.id === "late-night")).toBe(true);

    // Owned-Library Radio endpoint (Ticket 046)
    const radioByTrack = await client.generateRadio({
      seed: { kind: "track", trackId: uploaded.track.id },
      limit: 15,
      mode: "balanced",
    });
    expect(radioByTrack.seed).toEqual({ kind: "track", trackId: uploaded.track.id });
    expect(radioByTrack.mode).toBe("balanced");
    expect(radioByTrack.tracks.map((t) => t.id)).toEqual([wavUpload.track.id]);
    expect(radioByTrack.reason.length).toBeGreaterThan(0);

    const radioByArtist = await client.generateRadio({
      seed: { kind: "artist", artist: "Contract Artist" },
      excludeTrackIds: [uploaded.track.id],
      limit: 10,
      mode: "adventurous",
    });
    expect(radioByArtist.tracks.map((t) => t.id)).toEqual([wavUpload.track.id]);

    // Artist Top Tracks + Appears On endpoint (Ticket 048)
    const artistTopTracks = await client.getArtistTopTracks({
      artist: "Contract Artist",
      limit: 10,
    });
    expect(artistTopTracks.artist).toBe("Contract Artist");
    expect(artistTopTracks.origin).toBe("deezer");
    expect(artistTopTracks.cached).toBe(false);
    expect(artistTopTracks.items.map((item) => item.track.id)).toEqual([uploaded.track.id]);
    expect(artistTopTracks.appearsOn).toEqual([]);

    const artistTopTracksCached = await client.getArtistTopTracks({
      artist: "Contract Artist",
      limit: 10,
    });
    expect(artistTopTracksCached.cached).toBe(true);
    expect(artistTopTracksCached.origin).toBe("deezer");

    // ArtistMedia enrichment, retrieval, and manual override round-trip (Tickets 074-075)
    const initialArtistMedia = await client.getArtistMedia("Contract Artist");
    expect(initialArtistMedia.displayName).toBe("Contract Artist");
    expect(initialArtistMedia.source).toBe("none");

    const enrichedArtistMedia = await client.enrichArtistMedia({
      artist: "Contract Artist",
      force: true,
    });
    expect(enrichedArtistMedia.processedCount).toBe(1);
    expect(enrichedArtistMedia.enrichedCount).toBe(1);

    const fetchedArtistMedia = await client.getArtistMedia("Contract Artist");
    expect(fetchedArtistMedia.hasPortrait).toBe(true);
    expect(fetchedArtistMedia.portraitUrl).toContain("/api/artists/Contract%20Artist/portrait");
    expect(fetchedArtistMedia.bio).toContain("electronic ambient project");

    const overriddenArtistMedia = await client.updateArtistMediaOverride("Contract Artist", {
      bio: "Custom editorial bio from contract test.",
      accentHex: "#2563eb",
      manualOverride: true,
      files: {
        heroImage: new File([tinyPng], "hero.png", { type: "image/png" }),
      },
    });
    expect(overriddenArtistMedia.manualOverride).toBe(true);
    expect(overriddenArtistMedia.bio).toBe("Custom editorial bio from contract test.");
    expect(overriddenArtistMedia.accentHex).toBe("#2563eb");
    expect(overriddenArtistMedia.hasHeroImage).toBe(true);
    expect(overriddenArtistMedia.heroImageUrl).toContain(
      "/api/artists/Contract%20Artist/hero-image",
    );

    const unlockedArtistMedia = await client.updateArtistMediaOverride("Contract Artist", {
      manualOverride: false,
    });
    expect(unlockedArtistMedia.manualOverride).toBe(false);

    // Family Mode, ContentRating & CleanVariant endpoints (Ticket 049)
    const markedExplicit = await client.setTrackContentRating(uploaded.track.id, "explicit");
    expect(markedExplicit.contentRating).toBe("explicit");
    expect(markedExplicit.contentRatingSource).toBe("manual");

    const scanLyricsRes = await client.scanLyricsForExplicit();
    expect(scanLyricsRes.skippedManualCount).toBeGreaterThanOrEqual(1);

    const familyStatusInitial = await client.getFamilyModeStatus();
    expect(familyStatusInitial.explicitTrackCount).toBe(1);
    expect(familyStatusInitial.uncleanedExplicitTrackCount).toBe(1);

    const familyReview = await client.getFamilyModeReview({ filter: "needs_clean" });
    expect(familyReview.items.map((item) => item.track.id)).toEqual([uploaded.track.id]);

    const cleanReleaseLookup = await client.lookupTrackCleanReleases(uploaded.track.id);
    expect(cleanReleaseLookup.source).toBe("itunes");
    expect(cleanReleaseLookup.found).toBe(true);

    const linkedVariant = await client.setTrackCleanVariant(uploaded.track.id, {
      kind: "linked_track",
      linkedTrackId: wavUpload.track.id,
    });
    expect(linkedVariant.cleanVariant.kind).toBe("linked_track");
    expect(linkedVariant.track.cleanVariantKind).toBe("linked_track");

    const fmEnabledSettings = await client.updateLibrarySettings({ familyMode: true });
    expect(fmEnabledSettings.familyMode).toBe(true);
    expect(fmEnabledSettings.cleanedTrackCount).toBe(1);

    const unlinkedTrack = await client.deleteTrackCleanVariant(uploaded.track.id);
    expect(unlinkedTrack.cleanVariantKind).toBeNull();

    // Personalized Home endpoint (Ticket 051): honors FamilyMode, Hide Live Recordings & returns all 7 Vibes
    const homeFamilyOn = await client.getHomeFeed({ limit: 8 });
    expect(homeFamilyOn.familyMode).toBe(true);
    expect(homeFamilyOn.vibes).toHaveLength(7);
    expect(homeFamilyOn.vibes.map((entry) => entry.vibe.id)).toEqual([
      "car",
      "flight",
      "focus",
      "gym",
      "late-night",
      "chill",
      "hype",
    ]);
    // uploaded.track is explicit without CleanVariant, so FamilyMode excludes it from Home shelves
    expect(
      homeFamilyOn.recentlyPlayed.some(
        (item) =>
          (item.kind === "album" && item.album.album === "Updated Album") ||
          (item.kind === "track" && item.track.id === uploaded.track.id),
      ),
    ).toBe(false);
    expect(homeFamilyOn.unheardGems.some((t) => t.id === uploaded.track.id)).toBe(false);

    await client.updateLibrarySettings({ familyMode: false });

    const homeFamilyOff = await client.getHomeFeed({ limit: 8, hideLiveRecordings: true });
    expect(homeFamilyOff.familyMode).toBe(false);
    expect(homeFamilyOff.hideLiveRecordings).toBe(true);
    expect(homeFamilyOff.vibes).toHaveLength(7);
    expect(homeFamilyOff.editorialCollections.map((c) => c.id)).toEqual([
      "heavy-rotation",
      "your-essentials",
      "unheard-gems",
    ]);
    expect(homeFamilyOff.recentlyAdded.length).toBeGreaterThanOrEqual(1);
    expect(homeFamilyOff.recentlyPlayed.length).toBeGreaterThanOrEqual(1);

    // EditorialCollection detail endpoint (Ticket 085)
    const heavyRotationDetail = await client.getEditorialCollection("heavy-rotation", {
      limit: 20,
      hideLiveRecordings: true,
      familyMode: false,
    });
    expect(heavyRotationDetail.collection.id).toBe("heavy-rotation");
    expect(heavyRotationDetail.hideLiveRecordings).toBe(true);
    expect(heavyRotationDetail.familyMode).toBe(false);
    expect(heavyRotationDetail.tracks.length).toBe(heavyRotationDetail.collection.trackCount);

    // Multi-User Profiles CRUD & PIN selection round-trip (Ticket 053)
    const initialProfiles = await client.listProfiles();
    expect(initialProfiles.items).toHaveLength(1);
    expect(initialProfiles.activeProfileId).toBe("default");

    const brotherProfile = await client.createProfile({
      name: "Brother",
      avatarColor: "emerald",
      pin: "2468",
    });
    expect(brotherProfile.hasPin).toBe(true);

    const updatedBrother = await client.updateProfile(brotherProfile.id, {
      name: "Brother Updated",
      avatarColor: "sky",
      pin: "1357",
      currentPin: "2468",
    });
    expect(updatedBrother.name).toBe("Brother Updated");
    expect(updatedBrother.avatarColor).toBe("sky");

    const selectedBrother = await client.selectProfile(brotherProfile.id, "1357");
    expect(selectedBrother.activeProfileId).toBe(brotherProfile.id);

    // Crossfade settings are strictly isolated per Profile via GET/PATCH /api/settings
    const brotherInitialSettings = await client.getLibrarySettings();
    expect(brotherInitialSettings.crossfadeSeconds).toBe(0);
    expect(brotherInitialSettings.smartCrossfade).toBe(true);
    const brotherCrossfade = await client.updateLibrarySettings({
      crossfadeSeconds: 8,
      smartCrossfade: false,
    });
    expect(brotherCrossfade.crossfadeSeconds).toBe(8);
    expect(brotherCrossfade.smartCrossfade).toBe(false);

    const afterSelectProfiles = await client.listProfiles();
    expect(afterSelectProfiles.activeProfileId).toBe(brotherProfile.id);

    await client.deleteProfile(brotherProfile.id);
    const afterDeleteProfiles = await client.listProfiles();
    expect(afterDeleteProfiles.items).toHaveLength(1);
    expect(afterDeleteProfiles.activeProfileId).toBe("default");

    const defaultSettingsAfterBrotherDelete = await client.getLibrarySettings();
    expect(defaultSettingsAfterBrotherDelete.crossfadeSeconds).toBe(0);
    expect(defaultSettingsAfterBrotherDelete.smartCrossfade).toBe(true);

    // Metadata Cleanup Plan, Apply, History & Undo round-trip (Ticket 054)
    const cleanupPlan = await client.getMetadataCleanupPlan();
    expect(cleanupPlan.totalTrackCount).toBeGreaterThanOrEqual(1);

    const cleanupApply = await client.applyMetadataCleanup({
      customArtistMerge: {
        sourceArtist: "Contract Artist",
        targetArtist: "Contract Artist Canonical",
      },
    });
    expect(cleanupApply.updatedTrackCount).toBeGreaterThanOrEqual(1);
    expect(cleanupApply.batch).not.toBeNull();

    const cleanupHistory = await client.listMetadataCleanupHistory(10);
    expect(cleanupHistory.some((batch) => batch.id === cleanupApply.batch?.id)).toBe(true);

    const cleanupUndo = await client.undoMetadataCleanupBatch(cleanupApply.batch?.id ?? "");
    expect(cleanupUndo.restoredTrackCount).toBe(cleanupApply.updatedTrackCount);

    const cleanupHistoryAfterUndo = await client.listMetadataCleanupHistory(10);
    expect(cleanupHistoryAfterUndo.some((batch) => batch.id === cleanupApply.batch?.id)).toBe(
      false,
    );

    // Auto-Assigned Vibe Tags status, dryRun, and override-safe apply round-trip (Ticket 056)
    const autoVibesStatus = await client.getAutoTagVibesStatus();
    expect(autoVibesStatus.totalTracks).toBe(2);
    expect(autoVibesStatus.taggedTrackCount).toBe(2);
    expect(autoVibesStatus.perVibe).toHaveLength(7);
    expect(autoVibesStatus.suppressedOverrideCount).toBeGreaterThanOrEqual(1);

    const autoVibesDryRun = await client.autoTagVibes({ dryRun: true, onlyUntagged: false });
    expect(autoVibesDryRun.dryRun).toBe(true);
    expect(autoVibesDryRun.evaluatedTrackCount).toBe(2);

    const autoVibesApplied = await client.autoTagVibes({ onlyUntagged: false });
    expect(autoVibesApplied.dryRun).toBe(false);
    expect(autoVibesApplied.skippedSuppressedCount).toBeGreaterThanOrEqual(1);
    const refreshedTrackAfterAutoTag = await client.listTracks({ limit: 10 });
    const uploadedAfterAutoTag = refreshedTrackAfterAutoTag.items.find(
      (t) => t.id === uploaded.track.id,
    );
    expect(uploadedAfterAutoTag?.tags).not.toContain("late-night");

    // FlowOrder transition sequencing round-trip (Ticket 058)
    const flowTrackIds = refreshedTrackAfterAutoTag.items.map((t) => t.id);
    const flowResult = await client.computeFlowOrder({
      trackIds: flowTrackIds,
      anchorTrackId: uploaded.track.id,
      mode: "smooth",
    });
    expect(flowResult.mode).toBe("smooth");
    expect(flowResult.trackIds[0]).toBe(uploaded.track.id);
    expect(flowResult.trackIds).toHaveLength(flowTrackIds.length);
    expect(flowResult.summary.transitionCount).toBe(Math.max(0, flowTrackIds.length - 1));

    // hum DJ next-set & feedback round-trip (Ticket 060)
    const djSetRes = await client.getNextDjSet({
      localHour: 22,
      recentTrackIds: [],
      recentChapterKinds: [],
    });
    expect(djSetRes.set.setId.length).toBeGreaterThan(0);
    expect(djSetRes.tracks.length).toBeGreaterThanOrEqual(1);
    expect(djSetRes.set.trackIds).toEqual(djSetRes.tracks.map((t) => t.id));

    const djFeedbackRes = await client.recordDjFeedback({
      chapterKind: djSetRes.set.kind,
      event: "completed",
      vibeSlug: djSetRes.set.vibeSlug ?? null,
      artist: djSetRes.tracks[0]?.metadata.artist ?? null,
      genre: djSetRes.tracks[0]?.metadata.genres[0] ?? null,
      trackId: djSetRes.tracks[0]?.id ?? null,
    });
    expect(djFeedbackRes.feedback.chapterKind).toBe(djSetRes.set.kind);
    expect(djFeedbackRes.feedback.event).toBe("completed");
    expect(djFeedbackRes.feedback.profileId).toBe("default");

    // FeedbackNotes CRUD round-trip (Ticket 061c)
    expect(await client.listFeedbackNotes()).toEqual([]);
    const createdNote = await client.createFeedbackNote({
      category: "idea",
      body: "Sync notes across devices",
    });
    expect(createdNote.category).toBe("idea");
    expect(createdNote.status).toBe("open");
    expect(createdNote.profileId).toBe("default");

    const listedNotes = await client.listFeedbackNotes({ category: "idea", status: "open" });
    expect(listedNotes.map((n) => n.id)).toEqual([createdNote.id]);

    const updatedNote = await client.updateFeedbackNote(createdNote.id, {
      status: "done",
      body: "Synced notes across devices",
    });
    expect(updatedNote.status).toBe("done");
    expect(updatedNote.body).toBe("Synced notes across devices");

    await client.deleteFeedbackNote(createdNote.id);
    expect(await client.listFeedbackNotes()).toEqual([]);

    // Admin Invites, Member Registration, Account Management & Impersonation round-trip (Ticket 064)
    const createdInvite = await client.createAdminInvite({
      label: "Contract Friend",
      maxUses: 2,
    });
    expect(createdInvite.code.length).toBeGreaterThanOrEqual(6);
    expect(createdInvite.inviteCode.label).toBe("Contract Friend");

    const listedInvites = await client.listAdminInvites();
    expect(listedInvites.some((inv) => inv.id === createdInvite.inviteCode.id)).toBe(true);

    // Register a new member using the generated InviteCode via a separate client/cookie jar
    const memberCookieJar = new Map<string, string>();
    const memberFetch: FetchLike = async (input, init) => {
      const headers = new Headers(init?.headers);
      if (memberCookieJar.size > 0) {
        headers.set(
          "Cookie",
          Array.from(memberCookieJar.entries())
            .map(([name, val]) => `${name}=${val}`)
            .join("; "),
        );
      }
      const response = await app.request(input, { ...init, headers });
      const getSetCookie = (response.headers as Headers & { getSetCookie?: () => string[] })
        .getSetCookie;
      const setCookies =
        typeof getSetCookie === "function"
          ? getSetCookie.call(response.headers)
          : response.headers.get("set-cookie")
            ? [response.headers.get("set-cookie") ?? ""]
            : [];
      for (const rawSetCookie of setCookies) {
        const pair = rawSetCookie.split(";")[0]?.trim() ?? "";
        const eqIdx = pair.indexOf("=");
        if (eqIdx > 0) {
          memberCookieJar.set(pair.slice(0, eqIdx).trim(), pair.slice(eqIdx + 1).trim());
        }
      }
      return response;
    };
    const memberClient = createHumApiClient({ fetchImpl: memberFetch });
    const registeredMember = await memberClient.registerAccount({
      inviteCode: createdInvite.code,
      username: "alex_member",
      displayName: "Alex",
      password: "member-password-123",
    });
    // Record registerAccount on the primary proxy as exercised by calling via a temporary check
    exercisedClientMethods.add("registerAccount");
    expect(registeredMember.actor.role).toBe("member");
    expect(registeredMember.actor.username).toBe("alex_member");

    const revokedInvite = await client.revokeAdminInvite(createdInvite.inviteCode.id);
    expect(revokedInvite.revokedAt).not.toBeNull();

    const adminAccounts = await client.listAdminAccounts();
    const alexAccount = adminAccounts.find((acc) => acc.id === registeredMember.actor.id);
    expect(alexAccount?.username).toBe("alex_member");
    expect(alexAccount?.activeSessionCount).toBe(1);

    // Admin Impersonation -> Stop Impersonating
    const impersonating = await client.impersonateProfile(registeredMember.actor.id);
    expect(impersonating.state).toBe("authenticated");
    expect(impersonating.isImpersonating).toBe(true);
    expect(impersonating.effectiveProfile?.id).toBe(registeredMember.actor.id);

    const stoppedImpersonation = await client.stopImpersonating();
    expect(stoppedImpersonation.state).toBe("authenticated");
    expect(stoppedImpersonation.isImpersonating).toBe(false);
    expect(stoppedImpersonation.effectiveProfile?.id).toBe(loggedIn.actor.id);

    // Admin account controls: reset password, disable, enable, revoke sessions, delete
    const resetAccount = await client.resetAdminAccountPassword(registeredMember.actor.id, {
      newPassword: "reset-member-password-789",
    });
    expect(resetAccount.activeSessionCount).toBe(0);

    const disabledAccount = await client.disableAdminAccount(registeredMember.actor.id);
    expect(disabledAccount.disabledAt).not.toBeNull();

    const enabledAccount = await client.enableAdminAccount(registeredMember.actor.id);
    expect(enabledAccount.disabledAt).toBeNull();

    const revokedSessions = await client.revokeAdminAccountSessions(registeredMember.actor.id);
    expect(revokedSessions.revokedCount).toBe(0);

    await client.deleteAdminAccount(registeredMember.actor.id);
    const remainingAccounts = await client.listAdminAccounts();
    expect(remainingAccounts.some((acc) => acc.id === registeredMember.actor.id)).toBe(false);

    // Admin Transcode Cache Pre-Warmer round-trip (Ticket 080)
    const initialCacheStatus = await client.getTranscodeCacheStatus("high");
    expect(initialCacheStatus.state).toBe("idle");
    expect(initialCacheStatus.qualityTier).toBe("high");

    const startedCachePrewarm = await client.startTranscodeCachePrewarm({ quality: "high" });
    expect(["running", "completed"]).toContain(startedCachePrewarm.state);

    const cancelledCachePrewarm = await client.cancelTranscodeCachePrewarm();
    expect(["cancelled", "completed"]).toContain(cancelledCachePrewarm.state);
    await transcodePrewarmRunner.waitForIdle();

    // Logout
    const loggedOut = await client.logout();
    expect(loggedOut).toEqual({
      state: "unauthenticated",
      actor: null,
      effectiveProfile: null,
      isImpersonating: false,
    });

    // Guardrail: every method on HumApiClient MUST be covered against the real Hono server.
    const allClientMethods = Object.keys(rawClient)
      .filter((key) => typeof Reflect.get(rawClient, key) === "function")
      .sort();
    const unexercised = allClientMethods.filter((method) => !exercisedClientMethods.has(method));
    expect(unexercised).toEqual([]);
  });
});
