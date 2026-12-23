import {
  type PlaylistSummary,
  type Preference,
  PreferenceSchema,
  type SmartPlaylist,
  type Track,
} from "@hum/domain";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { type FetchLike, createHumApiClient } from "../api/client.js";
import {
  type OfflineBundleDownloadProgress,
  type StoragePersistenceAdapter,
  createMemoryAudioCacheAdapter,
  createOfflineBundleManager,
  getBundleIdForAlbum,
  getBundleIdForPlaylist,
  getCanonicalArtworkCacheKey,
  getCanonicalSquareArtworkCacheKey,
  getCanonicalTrackCacheKey,
  isAlbumBundleId,
  isPlaylistBundleId,
} from "./offline-manager.js";
import { createMemoryOfflineStore } from "./offline-store.js";

function makeTrack(id: string, overrides: Partial<Track> = {}): Track {
  return {
    id,
    libraryRootId: "root-1",
    relativePath: `music/${id}.flac`,
    contentHash: `hash-${id}`,
    artworkHash: null,
    codec: "flac",
    bitrateKbps: 920,
    durationSeconds: 180,
    sizeBytes: 20_000_000,
    mtimeMs: 1_700_000_000_000,
    metadata: {
      title: `Track ${id}`,
      artist: "Ambient Artist",
      album: "Night Sessions",
      albumArtist: "Ambient Artist",
      trackNumber: 1,
      year: 2026,
      genres: ["ambient"],
    },
    preference: "neutral",
    tags: ["late-night"],
    playCount: 2,
    addedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    missing: false,
    ...overrides,
  };
}

function makePlaylist(id: string, name: string): SmartPlaylist {
  return {
    id,
    name,
    ruleGroup: {
      combinator: "and",
      conditions: [{ field: "genre", operator: "contains", value: "ambient" }],
      groups: [],
    },
    sortOrder: { field: "addedAt", direction: "desc" },
    limit: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("OfflineBundleManager", () => {
  it("downloads a SmartPlaylist with progress, persistent storage request, and reference-counted eviction", async () => {
    const trackA = makeTrack("trk-a", { codec: "flac", bitrateKbps: 920 });
    const trackB = makeTrack("trk-b", {
      codec: "mp3",
      bitrateKbps: 192,
      relativePath: "music/trk-b.mp3",
    });
    const playlist1 = makePlaylist("sp-1", "Ambient Night");
    const playlist2 = makePlaylist("sp-2", "Shared Subset");

    const requestedStreamUrls: string[] = [];
    const apiFetch: FetchLike = async (input) => {
      if (input.endsWith("/api/smart-playlists/sp-1/tracks")) {
        return new Response(
          JSON.stringify({ smartPlaylist: playlist1, items: [trackA, trackB], totalCount: 2 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (input.endsWith("/api/smart-playlists/sp-2/tracks")) {
        return new Response(
          JSON.stringify({ smartPlaylist: playlist2, items: [trackB], totalCount: 1 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    const audioFetch: FetchLike = async (input) => {
      requestedStreamUrls.push(input);
      if (input.includes("trk-a")) {
        return new Response(new Uint8Array(4096), {
          status: 200,
          headers: {
            "Content-Type": "audio/mp4",
            "X-Hum-Stream-Profile": "transcoded",
          },
        });
      }
      return new Response(new Uint8Array(2048), {
        status: 200,
        headers: {
          "Content-Type": "audio/mpeg",
          "X-Hum-Stream-Profile": "direct",
        },
      });
    };

    let persistRequests = 0;
    const storagePersistence: StoragePersistenceAdapter = {
      async getInfo() {
        return {
          supported: true,
          persisted: persistRequests > 0,
          usageBytes: 6144,
          quotaBytes: 1_000_000,
        };
      },
      async requestPersist() {
        persistRequests += 1;
        return { supported: true, persisted: true, usageBytes: 6144, quotaBytes: 1_000_000 };
      },
    };

    const store = createMemoryOfflineStore();
    const audioCache = createMemoryAudioCacheAdapter();
    const manager = createOfflineBundleManager({
      apiClient: createHumApiClient({ fetchImpl: apiFetch }),
      store,
      audioCache,
      storagePersistence,
      fetchImpl: audioFetch,
    });

    const progressEvents: OfflineBundleDownloadProgress[] = [];
    const bundle1 = await manager.downloadSmartPlaylist(playlist1, {
      onProgress: (p) => progressEvents.push(p),
    });

    expect(persistRequests).toBe(1);
    expect(bundle1.status).toBe("ready");
    expect(bundle1.streamProfile).toBe("transcoded");
    expect(bundle1.cachedTrackIds).toEqual(["trk-a", "trk-b"]);
    expect(bundle1.totalBytes).toBe(4096 + 2048);
    expect(progressEvents.length).toBeGreaterThanOrEqual(3);
    expect(progressEvents[progressEvents.length - 1]?.completedTracks).toBe(2);

    // FLAC requested transcoded AAC; compact MP3 requested direct
    expect(requestedStreamUrls[0]).toContain("profile=transcoded");
    expect(requestedStreamUrls[0]).toContain("format=aac");
    expect(requestedStreamUrls[1]).toContain("profile=direct");

    // Both cached audio responses are retrievable via canonical key
    expect(await audioCache.match(getCanonicalTrackCacheKey("trk-a"))).toBeDefined();
    expect(await audioCache.match(getCanonicalTrackCacheKey("trk-b"))).toBeDefined();
    expect((await manager.getBundleTracks(bundle1.id)).map((t) => t.id)).toEqual([
      "trk-a",
      "trk-b",
    ]);

    // Download second bundle sharing trk-b, then delete bundle1
    const bundle2 = await manager.downloadSmartPlaylist(playlist2);
    expect(bundle2.status).toBe("ready");
    expect(bundle2.streamProfile).toBe("direct");

    await manager.deleteBundle(bundle1.id);
    expect(await manager.listBundles()).toHaveLength(1);
    // trk-a evicted because no remaining bundle references it; trk-b retained for bundle2
    expect(await audioCache.match(getCanonicalTrackCacheKey("trk-a"))).toBeUndefined();
    expect(await audioCache.match(getCanonicalTrackCacheKey("trk-b"))).toBeDefined();

    await manager.deleteBundle(bundle2.id);
    expect(await audioCache.match(getCanonicalTrackCacheKey("trk-b"))).toBeUndefined();
  });

  it("coalesces offline Preference mutations and syncs them when back online", async () => {
    const track = makeTrack("trk-sync", { preference: "neutral" });
    const playlist = makePlaylist("sp-sync", "Sync Test");
    const serverPreferences: Preference[] = [];

    const setPrefSpy = vi.fn(async (input: string, init?: RequestInit): Promise<Response> => {
      if (input.endsWith("/api/smart-playlists/sp-sync/tracks")) {
        return new Response(
          JSON.stringify({ smartPlaylist: playlist, items: [track], totalCount: 1 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (input.endsWith("/api/tracks/trk-sync/preference") && init?.method === "PUT") {
        const parsed = z
          .strictObject({ preference: PreferenceSchema })
          .parse(JSON.parse(String(init.body)));
        serverPreferences.push(parsed.preference);
        return new Response(
          JSON.stringify({ track: { ...track, preference: parsed.preference } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const manager = createOfflineBundleManager({
      apiClient: createHumApiClient({ fetchImpl: setPrefSpy }),
      store: createMemoryOfflineStore(),
      audioCache: createMemoryAudioCacheAdapter(),
      fetchImpl: async () =>
        new Response(new Uint8Array(1024), {
          status: 200,
          headers: { "Content-Type": "audio/mp4", "X-Hum-Stream-Profile": "transcoded" },
        }),
    });

    const bundle = await manager.downloadSmartPlaylist(playlist);

    // Toggle preference twice offline -> coalesces to latest value ("liked")
    await manager.queuePreference("trk-sync", "disliked");
    const queued = await manager.queuePreference("trk-sync", "liked");
    expect(queued).toHaveLength(1);
    expect(queued[0]?.preference).toBe("liked");

    // Offline cached track snapshot already reflects "liked"
    const offlineTracks = await manager.getBundleTracks(bundle.id);
    expect(offlineTracks[0]?.preference).toBe("liked");

    // Back online -> flush queue once with coalesced value
    const syncResult = await manager.syncPendingPreferences();
    expect(syncResult.remainingCount).toBe(0);
    expect(syncResult.failedTrackIds).toEqual([]);
    expect(syncResult.droppedTrackIds).toEqual([]);
    expect(syncResult.syncedTracks[0]?.preference).toBe("liked");
    expect(serverPreferences).toEqual(["liked"]);
  });

  it("surfaces QuotaExceededError during download and classifies permanent 4xx vs transient 5xx/network sync errors", async () => {
    const track = makeTrack("trk-quota");
    const playlist = makePlaylist("sp-quota", "Quota Test");

    const apiFetch: FetchLike = async (input) => {
      if (input.endsWith("/api/smart-playlists/sp-quota/tracks")) {
        return new Response(
          JSON.stringify({ smartPlaylist: playlist, items: [track], totalCount: 1 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (input.endsWith("/api/tracks/trk-deleted/preference")) {
        return new Response(
          JSON.stringify({ error: { code: "NOT_FOUND", message: "Track deleted" } }),
          { status: 404, headers: { "Content-Type": "application/json" } },
        );
      }
      if (input.endsWith("/api/tracks/trk-transient/preference")) {
        return new Response(
          JSON.stringify({ error: { code: "UNAVAILABLE", message: "Try later" } }),
          { status: 503, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new TypeError("Network offline");
    };

    const quotaCache = {
      async put(): Promise<void> {
        throw new DOMException("Storage quota exceeded", "QuotaExceededError");
      },
      async match(): Promise<Response | undefined> {
        return undefined;
      },
      async delete(): Promise<boolean> {
        return false;
      },
    };

    const store = createMemoryOfflineStore();
    const manager = createOfflineBundleManager({
      apiClient: createHumApiClient({ fetchImpl: apiFetch }),
      store,
      audioCache: quotaCache,
      fetchImpl: async () =>
        new Response(new Uint8Array(512), {
          status: 200,
          headers: { "Content-Type": "audio/mp4", "X-Hum-Stream-Profile": "transcoded" },
        }),
    });

    await expect(manager.downloadSmartPlaylist(playlist)).rejects.toThrow(
      /storage quota exceeded/i,
    );
    const savedBundles = await manager.listBundles();
    expect(savedBundles[0]?.status).toBe("error");

    // Permanent 404 is dropped from IndexedDB; transient 503 and network failure stay queued.
    await manager.queuePreference("trk-deleted", "liked");
    await manager.queuePreference("trk-transient", "disliked");
    await manager.queuePreference("trk-network", "liked");

    const syncResult = await manager.syncPendingPreferences();
    expect(syncResult.droppedTrackIds).toEqual(["trk-deleted"]);
    expect(syncResult.failedTrackIds).toEqual(["trk-transient", "trk-network"]);
    expect(syncResult.remainingCount).toBe(2);
    expect((await manager.listPendingPreferences()).map((p) => p.trackId)).toEqual([
      "trk-transient",
      "trk-network",
    ]);
  });

  it("caches deduplicated artwork URLs inside OfflineBundle downloads and cleans up orphaned artwork on bundle delete", async () => {
    const sharedHash = "a".repeat(64);
    const uniqueHash = "c".repeat(64);

    const track1 = makeTrack("trk-art-1", { artworkHash: sharedHash });
    const track2 = makeTrack("trk-art-2", { artworkHash: sharedHash });
    const track3 = makeTrack("trk-art-3", { artworkHash: uniqueHash });
    const track4 = makeTrack("trk-art-4", { artworkHash: sharedHash });

    const playlist1 = makePlaylist("sp-art-1", "Album Bundle");
    const playlist2 = makePlaylist("sp-art-2", "Shared Cover Bundle");

    const apiFetch: FetchLike = async (input) => {
      if (input.endsWith("/api/smart-playlists/sp-art-1/tracks")) {
        return new Response(
          JSON.stringify({
            smartPlaylist: playlist1,
            items: [track1, track2, track3],
            totalCount: 3,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (input.endsWith("/api/smart-playlists/sp-art-2/tracks")) {
        return new Response(
          JSON.stringify({ smartPlaylist: playlist2, items: [track4], totalCount: 1 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    const fetchedArtworkUrls: string[] = [];
    const mediaFetch: FetchLike = async (input) => {
      if (input.includes("/api/artwork/")) {
        fetchedArtworkUrls.push(input);
        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        });
      }
      return new Response(new Uint8Array(1024), {
        status: 200,
        headers: { "Content-Type": "audio/mp4", "X-Hum-Stream-Profile": "transcoded" },
      });
    };

    const store = createMemoryOfflineStore();
    const audioCache = createMemoryAudioCacheAdapter();
    const artworkCache = createMemoryAudioCacheAdapter();
    const manager = createOfflineBundleManager({
      apiClient: createHumApiClient({ fetchImpl: apiFetch }),
      store,
      audioCache,
      artworkCache,
      fetchImpl: mediaFetch,
    });

    const bundle1 = await manager.downloadSmartPlaylist(playlist1);
    expect(bundle1.status).toBe("ready");

    // track1 and track2 share sharedHash, so only 2 hashes are fetched (original + square each)
    expect(fetchedArtworkUrls).toEqual([
      getCanonicalArtworkCacheKey(sharedHash),
      getCanonicalSquareArtworkCacheKey(sharedHash),
      getCanonicalArtworkCacheKey(uniqueHash),
      getCanonicalSquareArtworkCacheKey(uniqueHash),
    ]);
    expect(await manager.getCachedArtworkResponse(sharedHash)).not.toBeNull();
    expect(await manager.getCachedArtworkResponse(sharedHash, { square: true })).not.toBeNull();
    expect(await manager.getCachedArtworkResponse(uniqueHash)).not.toBeNull();
    expect(await manager.getCachedArtworkResponse(uniqueHash, { square: true })).not.toBeNull();

    // Downloading bundle2 with track4 (sharedHash) reuses cached artwork without re-fetching
    const bundle2 = await manager.downloadSmartPlaylist(playlist2);
    expect(bundle2.status).toBe("ready");
    expect(fetchedArtworkUrls).toHaveLength(4);

    // Deleting bundle1 evicts uniqueHash (original + square), but preserves sharedHash (still used by track4 in bundle2)
    await manager.deleteBundle(bundle1.id);
    expect(await manager.getCachedArtworkResponse(uniqueHash)).toBeNull();
    expect(await manager.getCachedArtworkResponse(uniqueHash, { square: true })).toBeNull();
    expect(await manager.getCachedArtworkResponse(sharedHash)).not.toBeNull();
    expect(await manager.getCachedArtworkResponse(sharedHash, { square: true })).not.toBeNull();

    // Deleting bundle2 evicts sharedHash (original + square) as well
    await manager.deleteBundle(bundle2.id);
    expect(await manager.getCachedArtworkResponse(sharedHash)).toBeNull();
    expect(await manager.getCachedArtworkResponse(sharedHash, { square: true })).toBeNull();
  });

  it("caches Lyrics JSON during OfflineBundle download and evicts unreferenced cached lyrics on bundle delete", async () => {
    const track1 = makeTrack("trk-lyr-1");
    const track2 = makeTrack("trk-lyr-2");
    const playlist1 = makePlaylist("sp-lyr-1", "Lyrics Bundle");
    const playlist2 = makePlaylist("sp-lyr-2", "Shared Lyrics Bundle");

    const apiFetch: FetchLike = async (input) => {
      if (input.endsWith("/api/smart-playlists/sp-lyr-1/tracks")) {
        return new Response(
          JSON.stringify({ smartPlaylist: playlist1, items: [track1, track2], totalCount: 2 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (input.endsWith("/api/smart-playlists/sp-lyr-2/tracks")) {
        return new Response(
          JSON.stringify({ smartPlaylist: playlist2, items: [track2], totalCount: 1 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (input.endsWith("/api/tracks/trk-lyr-1/lyrics")) {
        return new Response(
          JSON.stringify({
            lyrics: {
              trackId: "trk-lyr-1",
              status: "found",
              source: "sidecar",
              plainLyrics: "Line one",
              syncedLrc: "[00:05.00]Line one",
              syncedLines: [{ startTimeMs: 5000, endTimeMs: null, text: "Line one", words: null }],
              hasWordTimings: false,
              fetchedAt: "2026-12-18T00:00:00.000Z",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (input.endsWith("/api/tracks/trk-lyr-2/lyrics")) {
        return new Response(
          JSON.stringify({
            lyrics: {
              trackId: "trk-lyr-2",
              status: "found",
              source: "lrclib",
              plainLyrics: "Shared line",
              syncedLrc: "[00:02.00]Shared line",
              syncedLines: [
                { startTimeMs: 2000, endTimeMs: null, text: "Shared line", words: null },
              ],
              hasWordTimings: false,
              fetchedAt: "2026-12-18T00:00:00.000Z",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    const mediaFetch: FetchLike = async () =>
      new Response(new Uint8Array(512), {
        status: 200,
        headers: { "Content-Type": "audio/mp4", "X-Hum-Stream-Profile": "transcoded" },
      });

    const store = createMemoryOfflineStore();
    const manager = createOfflineBundleManager({
      apiClient: createHumApiClient({ fetchImpl: apiFetch }),
      store,
      audioCache: createMemoryAudioCacheAdapter(),
      artworkCache: createMemoryAudioCacheAdapter(),
      fetchImpl: mediaFetch,
    });

    const bundle1 = await manager.downloadSmartPlaylist(playlist1);
    const bundle2 = await manager.downloadSmartPlaylist(playlist2);
    expect(bundle1.status).toBe("ready");
    expect(bundle2.status).toBe("ready");

    const cached1 = await manager.getCachedLyrics("trk-lyr-1");
    expect(cached1?.status).toBe("found");
    if (cached1?.status === "found") {
      expect(cached1.syncedLines[0]?.text).toBe("Line one");
    }
    expect((await manager.getCachedLyrics("trk-lyr-2"))?.status).toBe("found");

    // Deleting bundle1 evicts trk-lyr-1 lyrics but preserves trk-lyr-2 (referenced by bundle2)
    await manager.deleteBundle(bundle1.id);
    expect(await manager.getCachedLyrics("trk-lyr-1")).toBeNull();
    expect((await manager.getCachedLyrics("trk-lyr-2"))?.status).toBe("found");

    // Deleting bundle2 evicts trk-lyr-2 lyrics as well
    await manager.deleteBundle(bundle2.id);
    expect(await manager.getCachedLyrics("trk-lyr-2")).toBeNull();
  });

  it("queues offline PlayEvents, syncs them on reconnect, drops permanent 4xx poison pills, and retains transient 5xx failures", async () => {
    const syncedTrack = makeTrack("trk-ok", { playCount: 2 });
    const apiFetch: FetchLike = async (input) => {
      if (input.endsWith("/api/tracks/trk-ok/play-events")) {
        return new Response(
          JSON.stringify({
            playEvent: {
              id: "pe-server-1",
              trackId: "trk-ok",
              playedAt: "2026-06-15T10:00:00.000Z",
              listenedSeconds: 120,
              completed: true,
            },
            track: syncedTrack,
            countedAsPlay: true,
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (input.endsWith("/api/tracks/trk-deleted/play-events")) {
        return new Response(
          JSON.stringify({ error: { code: "NOT_FOUND", message: "Track gone" } }),
          { status: 404, headers: { "Content-Type": "application/json" } },
        );
      }
      if (input.endsWith("/api/tracks/trk-retry/play-events")) {
        return new Response(
          JSON.stringify({ error: { code: "INTERNAL_ERROR", message: "DB busy" } }),
          { status: 503, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    const store = createMemoryOfflineStore();
    const manager = createOfflineBundleManager({
      apiClient: createHumApiClient({ fetchImpl: apiFetch }),
      store,
      audioCache: createMemoryAudioCacheAdapter(),
      artworkCache: createMemoryAudioCacheAdapter(),
    });

    await manager.queuePlayEvent({
      trackId: "trk-ok",
      listenedSeconds: 120,
      completed: true,
      playedAt: "2026-06-15T10:00:00.000Z",
    });
    await manager.queuePlayEvent({
      trackId: "trk-deleted",
      listenedSeconds: 60,
      completed: false,
      playedAt: "2026-06-15T10:05:00.000Z",
    });
    await manager.queuePlayEvent({
      trackId: "trk-retry",
      listenedSeconds: 45,
      completed: false,
      playedAt: "2026-06-15T10:10:00.000Z",
    });

    expect(await manager.listPendingPlayEvents()).toHaveLength(3);

    const syncResult = await manager.syncPendingPlayEvents();
    expect(syncResult.syncedTracks.map((t) => t.id)).toEqual(["trk-ok"]);
    expect(syncResult.droppedEventIds).toHaveLength(1);
    expect(syncResult.failedEventIds).toHaveLength(1);
    expect(syncResult.remainingCount).toBe(1);
    expect((await manager.listPendingPlayEvents()).map((e) => e.trackId)).toEqual(["trk-retry"]);
  });

  it("produces deterministic album bundle IDs and distinguishes them from Smart Playlist bundles", () => {
    const id1 = getBundleIdForAlbum("Ambient Artist", "Night Sessions");
    const id2 = getBundleIdForAlbum("  AMBIENT   artist ", "  night sessions  ");
    const unknownArtist1 = getBundleIdForAlbum("", "Solo EP");
    const unknownArtist2 = getBundleIdForAlbum("Unknown Artist", "Solo EP");

    expect(id1).toBe("album:ambient artist::night sessions");
    expect(id2).toBe(id1);
    expect(unknownArtist1).toBe("album:unknown artist::solo ep");
    expect(unknownArtist2).toBe(unknownArtist1);
    expect(isAlbumBundleId(id1)).toBe(true);
    expect(isAlbumBundleId("bundle:sp:sp-1")).toBe(false);
  });

  it("downloads, lists, plays, and deletes an album OfflineBundle without affecting Smart Playlist bundles", async () => {
    const albumArtworkHash = "b".repeat(64);
    const track1 = makeTrack("trk-alb-1", {
      codec: "flac",
      bitrateKbps: 960,
      artworkHash: albumArtworkHash,
      metadata: {
        title: "Opening Horizon",
        artist: "Aurora Drift",
        album: "Skyline Echoes",
        albumArtist: "Aurora Drift",
        trackNumber: 1,
        year: 2026,
        genres: ["ambient"],
      },
    });
    const track2 = makeTrack("trk-alb-2", {
      codec: "mp3",
      bitrateKbps: 192,
      relativePath: "music/trk-alb-2.mp3",
      artworkHash: albumArtworkHash,
      metadata: {
        title: "Final Light",
        artist: "Aurora Drift",
        album: "Skyline Echoes",
        albumArtist: "Aurora Drift",
        trackNumber: 2,
        year: 2026,
        genres: ["ambient"],
      },
    });
    const playlist = makePlaylist("sp-keep", "Favorites Mix");

    const apiFetch: FetchLike = async (input) => {
      if (input.endsWith("/api/smart-playlists/sp-keep/tracks")) {
        return new Response(
          JSON.stringify({ smartPlaylist: playlist, items: [track2], totalCount: 1 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (input.endsWith("/api/tracks/trk-alb-1/lyrics")) {
        return new Response(
          JSON.stringify({
            lyrics: {
              trackId: "trk-alb-1",
              status: "found",
              source: "sidecar",
              plainLyrics: "Opening sky",
              syncedLrc: "[00:01.00]Opening sky",
              syncedLines: [
                { startTimeMs: 1000, endTimeMs: null, text: "Opening sky", words: null },
              ],
              hasWordTimings: false,
              fetchedAt: "2026-12-18T00:00:00.000Z",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    const requestedUrls: string[] = [];
    const mediaFetch: FetchLike = async (input) => {
      requestedUrls.push(input);
      if (input.includes("/api/artwork/")) {
        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        });
      }
      if (input.includes("trk-alb-1")) {
        return new Response(new Uint8Array(3072), {
          status: 200,
          headers: { "Content-Type": "audio/mp4", "X-Hum-Stream-Profile": "transcoded" },
        });
      }
      return new Response(new Uint8Array(1536), {
        status: 200,
        headers: { "Content-Type": "audio/mpeg", "X-Hum-Stream-Profile": "direct" },
      });
    };

    const store = createMemoryOfflineStore();
    const audioCache = createMemoryAudioCacheAdapter();
    const artworkCache = createMemoryAudioCacheAdapter();
    const manager = createOfflineBundleManager({
      apiClient: createHumApiClient({ fetchImpl: apiFetch }),
      store,
      audioCache,
      artworkCache,
      fetchImpl: mediaFetch,
    });

    // Download a Smart Playlist bundle first (contains shared track2)
    const playlistBundle = await manager.downloadSmartPlaylist(playlist);
    expect(playlistBundle.status).toBe("ready");

    // Download the full album bundle (uses mobile-compact default)
    const progressEvents: OfflineBundleDownloadProgress[] = [];
    const albumBundle = await manager.downloadAlbumBundle(
      { album: "Skyline Echoes", artist: "Aurora Drift" },
      [track1, track2],
      { onProgress: (progress) => progressEvents.push(progress) },
    );

    expect(albumBundle.id).toBe(getBundleIdForAlbum("Aurora Drift", "Skyline Echoes"));
    expect(albumBundle.name).toBe("Skyline Echoes — Aurora Drift");
    expect(albumBundle.smartPlaylistId).toBeNull();
    expect(albumBundle.status).toBe("ready");
    expect(albumBundle.streamProfile).toBe("transcoded");
    expect(albumBundle.cachedTrackIds).toEqual(["trk-alb-1", "trk-alb-2"]);
    expect(albumBundle.totalBytes).toBe(3072 + 1536);
    expect(progressEvents.length).toBeGreaterThanOrEqual(3);
    expect(progressEvents[progressEvents.length - 1]?.completedTracks).toBe(2);

    // Both bundles are listed together without collision
    const listedBundles = await manager.listBundles();
    expect(listedBundles.map((b) => b.id).sort()).toEqual(
      [albumBundle.id, playlistBundle.id].sort(),
    );

    // Album tracks, audio, square artwork, and lyrics are all available offline for playback
    const playableTracks = await manager.getBundleTracks(albumBundle.id);
    expect(playableTracks.map((t) => t.id)).toEqual(["trk-alb-1", "trk-alb-2"]);
    expect(await manager.getCachedAudioResponse("trk-alb-1")).not.toBeNull();
    expect(
      await manager.getCachedArtworkResponse(albumArtworkHash, { square: true }),
    ).not.toBeNull();
    expect((await manager.getCachedLyrics("trk-alb-1"))?.status).toBe("found");

    // Deleting the album bundle evicts album-only track1 + its lyrics, while preserving playlistBundle + shared track2 + artwork
    await manager.deleteBundle(albumBundle.id);
    const remainingBundles = await manager.listBundles();
    expect(remainingBundles).toHaveLength(1);
    expect(remainingBundles[0]?.id).toBe(playlistBundle.id);
    expect(await manager.getCachedAudioResponse("trk-alb-1")).toBeNull();
    expect(await manager.getCachedLyrics("trk-alb-1")).toBeNull();
    expect(await manager.getCachedAudioResponse("trk-alb-2")).not.toBeNull();
    expect(
      await manager.getCachedArtworkResponse(albumArtworkHash, { square: true }),
    ).not.toBeNull();
    expect((await manager.getBundleTracks(playlistBundle.id)).map((t) => t.id)).toEqual([
      "trk-alb-2",
    ]);
  });

  it("downloads, lists, and deletes a manual Playlist OfflineBundle using playlist:<id>", async () => {
    const coverHash = "b".repeat(64);
    const track1 = makeTrack("trk-pl-1", {
      codec: "opus",
      bitrateKbps: 160,
      relativePath: "music/trk-pl-1.opus",
    });
    const track2 = makeTrack("trk-pl-2", {
      codec: "mp3",
      bitrateKbps: 192,
      relativePath: "music/trk-pl-2.mp3",
    });

    const manualPlaylist: PlaylistSummary = {
      id: "pl-roadtrip",
      name: "Road Trip",
      description: "Windows down",
      coverStyle: "custom",
      coverPreset: null,
      coverImageHash: coverHash,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      trackCount: 2,
      totalDurationSeconds: 360,
      mosaicArtworkHashes: [],
    };

    expect(getBundleIdForPlaylist(manualPlaylist.id)).toBe("playlist:pl-roadtrip");
    expect(isPlaylistBundleId("playlist:pl-roadtrip")).toBe(true);
    expect(isPlaylistBundleId("album:artist::album")).toBe(false);

    const apiFetch: FetchLike = async (input) => {
      if (input.endsWith("/api/playlists/pl-roadtrip")) {
        return new Response(
          JSON.stringify({
            playlist: manualPlaylist,
            items: [track1, track2],
            totalCount: 2,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    const mediaFetch: FetchLike = async (input) => {
      if (input.includes(`/api/artwork/${coverHash}`)) {
        return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
          status: 200,
          headers: { "Content-Type": "image/jpeg" },
        });
      }
      if (input.includes("trk-pl-1")) {
        return new Response(new Uint8Array(2048), {
          status: 200,
          headers: {
            "Content-Type": "audio/mp4",
            "X-Hum-Stream-Profile": "transcoded",
          },
        });
      }
      return new Response(new Uint8Array(1024), {
        status: 200,
        headers: {
          "Content-Type": "audio/mpeg",
          "X-Hum-Stream-Profile": "direct",
        },
      });
    };

    const store = createMemoryOfflineStore();
    const audioCache = createMemoryAudioCacheAdapter();
    const artworkCache = createMemoryAudioCacheAdapter();
    const manager = createOfflineBundleManager({
      apiClient: createHumApiClient({ fetchImpl: apiFetch }),
      store,
      audioCache,
      artworkCache,
      fetchImpl: mediaFetch,
    });

    const bundle = await manager.downloadPlaylist(manualPlaylist);
    expect(bundle.id).toBe("playlist:pl-roadtrip");
    expect(bundle.name).toBe("Road Trip");
    expect(bundle.smartPlaylistId).toBeNull();
    expect(bundle.status).toBe("ready");
    expect(bundle.streamProfile).toBe("transcoded");
    expect(bundle.cachedTrackIds).toEqual(["trk-pl-1", "trk-pl-2"]);
    expect(bundle.totalBytes).toBe(3072);

    const listed = await manager.listBundles();
    expect(listed.map((b) => b.id)).toEqual(["playlist:pl-roadtrip"]);

    const cachedTracks = await manager.getBundleTracks(bundle.id);
    expect(cachedTracks.map((t) => t.id)).toEqual(["trk-pl-1", "trk-pl-2"]);
    expect(await manager.getCachedAudioResponse("trk-pl-1")).not.toBeNull();
    expect(await manager.getCachedArtworkResponse(coverHash)).not.toBeNull();

    await manager.deleteBundle(bundle.id);
    expect(await manager.listBundles()).toEqual([]);
    expect(await manager.getCachedAudioResponse("trk-pl-1")).toBeNull();
    expect(await manager.getCachedAudioResponse("trk-pl-2")).toBeNull();
  });

  it("awaits app-shell readiness verification before marking an OfflineBundle ready", async () => {
    const track = makeTrack("trk-shell-check", { codec: "mp3", bitrateKbps: 192 });
    const events: string[] = [];

    const store = createMemoryOfflineStore();
    const originalPutBundle = store.putBundle.bind(store);
    store.putBundle = async (bundle) => {
      events.push(`bundle:${bundle.status}`);
      await originalPutBundle(bundle);
    };

    const manager = createOfflineBundleManager({
      apiClient: createHumApiClient({
        fetchImpl: async () => new Response("Not Found", { status: 404 }),
      }),
      store,
      audioCache: createMemoryAudioCacheAdapter(),
      artworkCache: createMemoryAudioCacheAdapter(),
      fetchImpl: async () =>
        new Response(new Uint8Array(1024), {
          status: 200,
          headers: {
            "Content-Type": "audio/mpeg",
            "X-Hum-Stream-Profile": "direct",
          },
        }),
      ensureAppShellReady: async () => {
        events.push("shell:ready");
      },
    });

    const bundle = await manager.downloadAlbumBundle(
      { album: "Shell Album", artist: "Ambient Artist" },
      [track],
    );
    expect(bundle.status).toBe("ready");
    const shellReadyIdx = events.indexOf("shell:ready");
    const bundleReadyIdx = events.lastIndexOf("bundle:ready");
    expect(shellReadyIdx).toBeGreaterThan(-1);
    expect(bundleReadyIdx).toBeGreaterThan(shellReadyIdx);
  });

  it("keys OfflineBundle cached audio by variant (clean vs original), filters un-cleaned explicit tracks in FamilyMode, and prunes both keys on delete", async () => {
    const cleanTrack = makeTrack("trk-fm-clean", {
      codec: "mp3",
      bitrateKbps: 192,
      contentRating: "clean",
    });
    const explicitCleaned = makeTrack("trk-fm-swapped", {
      codec: "mp3",
      bitrateKbps: 192,
      contentRating: "explicit",
      cleanVariantKind: "linked_track",
    });
    const explicitUncleaned = makeTrack("trk-fm-blocked", {
      codec: "mp3",
      bitrateKbps: 192,
      contentRating: "explicit",
      cleanVariantKind: null,
    });

    const requestedUrls: string[] = [];
    const audioCache = createMemoryAudioCacheAdapter();
    const store = createMemoryOfflineStore();

    const manager = createOfflineBundleManager({
      apiClient: createHumApiClient({
        fetchImpl: async () => new Response("Not Found", { status: 404 }),
      }),
      store,
      audioCache,
      artworkCache: createMemoryAudioCacheAdapter(),
      fetchImpl: async (url) => {
        requestedUrls.push(url);
        const isCleanReq = url.includes("variant=clean");
        const bytes = new TextEncoder().encode(isCleanReq ? "CLEAN-BYTES" : "ORIG-BYTES");
        return new Response(bytes, {
          status: 200,
          headers: {
            "Content-Type": "audio/mpeg",
            "X-Hum-Stream-Profile": "direct",
            "X-Hum-Audio-Variant": isCleanReq ? "clean" : "original",
          },
        });
      },
    });

    const bundle = await manager.downloadAlbumBundle(
      { album: "Family Album", artist: "Artist" },
      [cleanTrack, explicitCleaned, explicitUncleaned],
      { familyMode: true },
    );

    expect(bundle.status).toBe("ready");
    expect(bundle.audioVariant).toBe("clean");
    // Un-cleaned explicit track is excluded from FamilyMode OfflineBundle
    expect(bundle.trackIds).toEqual([cleanTrack.id, explicitCleaned.id]);
    expect(
      requestedUrls.some((u) => u.includes("trk-fm-swapped/stream") && u.includes("variant=clean")),
    ).toBe(true);
    expect(requestedUrls.some((u) => u.includes("trk-fm-blocked"))).toBe(false);

    // Swapped track is stored strictly under the `?variant=clean` cache key
    expect(
      await audioCache.match(getCanonicalTrackCacheKey(explicitCleaned.id, "clean")),
    ).toBeDefined();
    expect(
      await audioCache.match(getCanonicalTrackCacheKey(explicitCleaned.id, "original")),
    ).toBeUndefined();
    const cachedCleanRes = await manager.getCachedAudioResponse(explicitCleaned.id, "clean");
    expect(await cachedCleanRes?.text()).toBe("CLEAN-BYTES");
    expect(await manager.getCachedAudioResponse(explicitCleaned.id, "original")).toBeNull();

    // Deleting bundle prunes both original and clean cache keys
    await manager.deleteBundle(bundle.id);
    expect(
      await audioCache.match(getCanonicalTrackCacheKey(explicitCleaned.id, "clean")),
    ).toBeUndefined();
    expect(
      await audioCache.match(getCanonicalTrackCacheKey(cleanTrack.id, "original")),
    ).toBeUndefined();
  });

  it("fails closed when server returns original audio for a ?variant=clean download and requests explicit ?variant=original when familyMode is off", async () => {
    const explicitWithVariant = makeTrack("trk-fm-guard", {
      codec: "mp3",
      bitrateKbps: 192,
      contentRating: "explicit",
      cleanVariantKind: "linked_track",
    });

    const requestedUrls: string[] = [];
    const audioCache = createMemoryAudioCacheAdapter();
    const store = createMemoryOfflineStore();

    const manager = createOfflineBundleManager({
      apiClient: createHumApiClient({
        fetchImpl: async () => new Response("Not Found", { status: 404 }),
      }),
      store,
      audioCache,
      artworkCache: createMemoryAudioCacheAdapter(),
      fetchImpl: async (url) => {
        requestedUrls.push(url);
        return new Response(new TextEncoder().encode("EXPLICIT-ORIG"), {
          status: 200,
          headers: {
            "Content-Type": "audio/mpeg",
            "X-Hum-Stream-Profile": "direct",
            "X-Hum-Audio-Variant": "original",
          },
        });
      },
    });

    // 1. Server returns X-Hum-Audio-Variant: original for a ?variant=clean request -> must NOT cache into clean slot.
    const cleanBundle = await manager.downloadAlbumBundle(
      { album: "Guard Album", artist: "Artist" },
      [explicitWithVariant],
      { familyMode: true },
    );
    expect(cleanBundle.status).toBe("error");
    expect(cleanBundle.cachedTrackIds).toEqual([]);
    expect(
      await audioCache.match(getCanonicalTrackCacheKey(explicitWithVariant.id, "clean")),
    ).toBeUndefined();

    // 2. When familyMode is false for an explicit track with a CleanVariant, request passes explicit variant=original.
    requestedUrls.length = 0;
    const origBundle = await manager.downloadAlbumBundle(
      { album: "Guard Album Orig", artist: "Artist" },
      [explicitWithVariant],
      { familyMode: false },
    );
    expect(origBundle.status).toBe("ready");
    expect(
      requestedUrls.some(
        (u) => u.includes("trk-fm-guard/stream") && u.includes("variant=original"),
      ),
    ).toBe(true);
    expect(
      await audioCache.match(getCanonicalTrackCacheKey(explicitWithVariant.id, "original")),
    ).toBeDefined();
  });

  it("scopes offline pending preferences and play events per Profile so switching profiles never syncs into the wrong account", async () => {
    const trackA = makeTrack("trk-profile-a");
    const trackB = makeTrack("trk-profile-b");
    const syncedPreferenceCalls: Array<{
      readonly trackId: string;
      readonly preference: Preference;
    }> = [];
    const syncedPlayCalls: string[] = [];

    const apiFetch: FetchLike = async (input, init) => {
      if (input.includes("/preference")) {
        const trackId = input.includes("trk-profile-a") ? "trk-profile-a" : "trk-profile-b";
        const body = JSON.parse(String(init?.body ?? "{}")) as { preference: Preference };
        syncedPreferenceCalls.push({ trackId, preference: body.preference });
        return new Response(
          JSON.stringify({
            track: makeTrack(trackId, { preference: body.preference }),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (input.includes("/play-events")) {
        const trackId = input.includes("trk-profile-a") ? "trk-profile-a" : "trk-profile-b";
        syncedPlayCalls.push(trackId);
        return new Response(
          JSON.stringify({
            playEvent: {
              id: "pe-1",
              trackId,
              playedAt: "2026-12-22T12:00:00.000Z",
              listenedSeconds: 90,
              completed: true,
            },
            track: makeTrack(trackId, { playCount: 3 }),
            countedAsPlay: true,
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    const manager = createOfflineBundleManager({
      apiClient: createHumApiClient({ fetchImpl: apiFetch }),
      store: createMemoryOfflineStore(),
      audioCache: createMemoryAudioCacheAdapter(),
      artworkCache: createMemoryAudioCacheAdapter(),
      now: () => "2026-12-22T12:00:00.000Z",
    });

    // Queue mutations offline for both default and brother profiles
    await manager.queuePreference(trackA.id, "liked", "default");
    await manager.queuePreference(trackB.id, "disliked", "brother");
    await manager.queuePlayEvent({
      trackId: trackA.id,
      listenedSeconds: 90,
      completed: true,
      profileId: "default",
    });
    await manager.queuePlayEvent({
      trackId: trackB.id,
      listenedSeconds: 120,
      completed: true,
      profileId: "brother",
    });

    // Syncing as default flushes ONLY default's queue; brother's mutations stay untouched in IndexedDB
    const defaultPrefSync = await manager.syncPendingPreferences("default");
    const defaultPlaySync = await manager.syncPendingPlayEvents("default");
    expect(defaultPrefSync.syncedTracks.map((t) => t.id)).toEqual([trackA.id]);
    expect(defaultPlaySync.syncedTracks.map((t) => t.id)).toEqual([trackA.id]);
    expect(syncedPreferenceCalls).toEqual([{ trackId: trackA.id, preference: "liked" }]);
    expect(syncedPlayCalls).toEqual([trackA.id]);
    expect(await manager.listPendingPreferences("brother")).toHaveLength(1);
    expect(await manager.listPendingPlayEvents("brother")).toHaveLength(1);

    // Switching back to brother flushes brother's queued mutations cleanly
    const brotherPrefSync = await manager.syncPendingPreferences("brother");
    const brotherPlaySync = await manager.syncPendingPlayEvents("brother");
    expect(brotherPrefSync.syncedTracks.map((t) => t.id)).toEqual([trackB.id]);
    expect(brotherPlaySync.syncedTracks.map((t) => t.id)).toEqual([trackB.id]);
    expect(await manager.listPendingPreferences()).toEqual([]);
    expect(await manager.listPendingPlayEvents()).toEqual([]);
  });
});
