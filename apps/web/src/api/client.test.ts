import type { Track } from "@hum/domain";
import { describe, expect, it } from "vitest";
import {
  type FetchLike,
  HumApiError,
  buildListTracksQueryString,
  createHumApiClient,
} from "./client.js";

const SAMPLE_TRACK: Track = {
  id: "trk-1",
  libraryRootId: "root-1",
  relativePath: "ambient/midnight.flac",
  contentHash: "abc123",
  artworkHash: null,
  codec: "flac",
  bitrateKbps: 920,
  durationSeconds: 245,
  sizeBytes: 28_000_000,
  mtimeMs: 1_700_000_000_000,
  metadata: {
    title: "Midnight Drift",
    artist: "Kaito",
    album: "Nocturne",
    albumArtist: "Kaito",
    trackNumber: 1,
    year: 2025,
    genres: ["ambient"],
  },
  preference: "neutral",
  tags: ["late-night"],
  playCount: 4,
  addedAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  missing: false,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("HumApiClient", () => {
  it("builds paginated track query strings cleanly", () => {
    expect(buildListTracksQueryString()).toBe("");
    expect(
      buildListTracksQueryString({
        q: "  midnight ",
        limit: 50,
        cursor: "cur_123",
        sortBy: "title",
        sortDirection: "asc",
        preference: "liked",
        tag: "late-night",
      }),
    ).toBe(
      "?q=midnight&limit=50&cursor=cur_123&sortBy=title&sortDirection=asc&preference=liked&tag=late-night",
    );
  });

  it("parses valid TrackPage responses and rejects malformed payloads at the boundary", async () => {
    const validFetch: FetchLike = async () =>
      jsonResponse({
        items: [SAMPLE_TRACK],
        nextCursor: null,
        totalCount: 1,
      });

    const client = createHumApiClient({ fetchImpl: validFetch });
    const page = await client.listTracks({ limit: 50 });
    expect(page.totalCount).toBe(1);
    expect(page.items[0]?.metadata.title).toBe("Midnight Drift");

    const invalidFetch: FetchLike = async () =>
      jsonResponse({
        items: [{ id: "bad-track" }],
        nextCursor: null,
        totalCount: 1,
      });
    const strictClient = createHumApiClient({ fetchImpl: invalidFetch });
    await expect(strictClient.listTracks()).rejects.toMatchObject({
      name: "HumApiError",
      code: "INVALID_RESPONSE",
    });
  });

  it("surfaces structured API errors from HTTP error responses", async () => {
    const errorFetch: FetchLike = async () =>
      jsonResponse(
        {
          error: {
            code: "INVALID_CREDENTIALS",
            message: "Invalid username or password",
          },
        },
        401,
      );

    const client = createHumApiClient({ fetchImpl: errorFetch });
    await expect(client.login({ username: "gavin", password: "wrong" })).rejects.toEqual(
      new HumApiError(401, "INVALID_CREDENTIALS", "Invalid username or password"),
    );
  });

  it("builds encoded stream URLs with optional StreamProfile query parameters", () => {
    const client = createHumApiClient({ baseUrl: "http://127.0.0.1:4173/" });
    expect(client.getTrackStreamUrl("trk/1")).toBe(
      "http://127.0.0.1:4173/api/tracks/trk%2F1/stream",
    );
    expect(
      client.getTrackStreamUrl("trk-1", {
        profile: "transcoded",
        maxBitrateKbps: 192,
        format: "aac",
      }),
    ).toBe(
      "http://127.0.0.1:4173/api/tracks/trk-1/stream?profile=transcoded&maxBitrateKbps=192&format=aac",
    );
  });

  it("validates LibraryRoot and ScanRun responses at the API boundary", async () => {
    const calls: Array<{ url: string; method: string; body: string | null }> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push({
        url: input,
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : null,
      });

      if (input.endsWith("/api/library-roots") && init?.method === "POST") {
        return jsonResponse(
          {
            libraryRoot: {
              id: "root-2",
              name: "Desktop Music",
              path: "C:\\Users\\gavin\\Music",
              kind: "watched",
              createdAt: "2026-01-01T00:00:00.000Z",
            },
          },
          201,
        );
      }
      if (input.includes("/api/scans") && init?.method === "POST") {
        return jsonResponse({
          scanRuns: [
            {
              id: "scan-1",
              libraryRootIds: ["root-2"],
              status: "completed",
              startedAt: "2026-01-01T00:00:00.000Z",
              finishedAt: "2026-01-01T00:00:02.000Z",
              addedCount: 3,
              updatedCount: 1,
              missingCount: 0,
              errorCount: 0,
              errorMessage: null,
            },
          ],
        });
      }
      if (input.includes("/api/scans") && init?.method === "GET") {
        return jsonResponse({ items: [] });
      }
      if (input.endsWith("/api/library-roots/root-2") && init?.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      return jsonResponse({ error: { code: "NOT_FOUND", message: "Not found" } }, 404);
    };

    const client = createHumApiClient({ fetchImpl });
    const created = await client.createLibraryRoot({
      name: "Desktop Music",
      path: "C:\\Users\\gavin\\Music",
      kind: "watched",
    });
    expect(created.id).toBe("root-2");

    const scanRuns = await client.triggerScan("root-2");
    expect(scanRuns).toHaveLength(1);
    expect(scanRuns[0]?.addedCount).toBe(3);

    const recent = await client.listScanRuns(10);
    expect(recent).toEqual([]);

    await client.deleteLibraryRoot("root-2");

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST /api/library-roots",
      "POST /api/scans",
      "GET /api/scans?limit=10",
      "DELETE /api/library-roots/root-2",
    ]);
  });

  it("posts prewarm requests with optional StreamProfile query params and validates discriminated responses", async () => {
    const requests: Array<{ url: string; method: string }> = [];
    let callIndex = 0;
    const fetchImpl: FetchLike = async (input, init) => {
      requests.push({ url: input, method: init?.method ?? "GET" });
      callIndex += 1;
      if (callIndex === 1) {
        return jsonResponse(
          {
            status: "warming",
            profile: "transcoded",
            transcodeFormat: "aac",
            targetBitrateKbps: 128,
          },
          202,
        );
      }
      if (callIndex === 2) {
        return jsonResponse(
          {
            status: "not_needed",
            profile: "direct",
            transcodeFormat: null,
            targetBitrateKbps: null,
          },
          200,
        );
      }
      return jsonResponse(
        { status: "warming", profile: "direct", transcodeFormat: null, targetBitrateKbps: null },
        200,
      );
    };

    const client = createHumApiClient({ fetchImpl });
    const warming = await client.prewarmTrack("trk/1", {
      profile: "transcoded",
      maxBitrateKbps: 128,
      format: "aac",
    });
    expect(warming).toEqual({
      status: "warming",
      profile: "transcoded",
      transcodeFormat: "aac",
      targetBitrateKbps: 128,
    });

    const direct = await client.prewarmTrack("trk-2");
    expect(direct).toEqual({
      status: "not_needed",
      profile: "direct",
      transcodeFormat: null,
      targetBitrateKbps: null,
    });

    await expect(client.prewarmTrack("trk-bad")).rejects.toMatchObject({
      name: "HumApiError",
      code: "INVALID_RESPONSE",
    });

    expect(requests).toEqual([
      {
        url: "/api/tracks/trk%2F1/prewarm?profile=transcoded&maxBitrateKbps=128&format=aac",
        method: "POST",
      },
      {
        url: "/api/tracks/trk-2/prewarm",
        method: "POST",
      },
      {
        url: "/api/tracks/trk-bad/prewarm",
        method: "POST",
      },
    ]);
  });

  it("validates manual Playlist endpoints, FormData cover upload, and 400/404 error responses", async () => {
    const coverHash = "c".repeat(64);
    const samplePlaylist = {
      id: "pl/1",
      name: "Late Night",
      description: "Ambient cuts",
      coverStyle: "mosaic" as const,
      coverPreset: null,
      coverImageHash: null,
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
      trackCount: 1,
      totalDurationSeconds: 245,
      mosaicArtworkHashes: [],
    };
    const calls: Array<{ url: string; method: string }> = [];

    const fetchImpl: FetchLike = async (input, init) => {
      const method = init?.method ?? "GET";
      calls.push({ url: input, method });

      if (input === "/api/playlists" && method === "GET") {
        return jsonResponse({ items: [samplePlaylist] });
      }
      if (input === "/api/playlists" && method === "POST") {
        return jsonResponse({ playlist: samplePlaylist }, 201);
      }
      if (input === "/api/playlists/pl%2F1" && method === "GET") {
        return jsonResponse({ playlist: samplePlaylist, items: [SAMPLE_TRACK], totalCount: 1 });
      }
      if (input === "/api/playlists/pl%2F1" && method === "PATCH") {
        return jsonResponse({ playlist: { ...samplePlaylist, name: "Renamed" } });
      }
      if (input === "/api/playlists/pl%2F1/tracks" && method === "POST") {
        return jsonResponse({
          addedCount: 1,
          skippedDuplicateIds: ["trk-0"],
          playlist: samplePlaylist,
        });
      }
      if (input === "/api/playlists/pl%2F1/tracks/trk%2F1" && method === "DELETE") {
        return jsonResponse({ playlist: { ...samplePlaylist, trackCount: 0 } });
      }
      if (input === "/api/playlists/pl%2F1/tracks/order" && method === "PUT") {
        return jsonResponse({ playlist: samplePlaylist, items: [SAMPLE_TRACK], totalCount: 1 });
      }
      if (input === "/api/playlists/pl%2F1/cover" && method === "POST") {
        expect(init?.body).toBeInstanceOf(FormData);
        return jsonResponse({
          playlist: { ...samplePlaylist, coverStyle: "custom", coverImageHash: coverHash },
        });
      }
      if (input === "/api/playlists/pl%2F1" && method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      if (input === "/api/playlists/missing" && method === "GET") {
        return jsonResponse(
          { error: { code: "NOT_FOUND", message: 'Playlist "missing" not found' } },
          404,
        );
      }
      if (input === "/api/playlists/invalid" && method === "PATCH") {
        return jsonResponse(
          { error: { code: "VALIDATION_ERROR", message: "Invalid request body" } },
          400,
        );
      }
      return jsonResponse({ playlist: { id: "malformed" } });
    };

    const client = createHumApiClient({ fetchImpl });

    expect(await client.listPlaylists()).toEqual([samplePlaylist]);
    expect(await client.createPlaylist({ name: "Late Night" })).toEqual(samplePlaylist);
    expect((await client.getPlaylist("pl/1")).totalCount).toBe(1);
    expect((await client.updatePlaylist("pl/1", { name: "Renamed" })).name).toBe("Renamed");
    expect(await client.addPlaylistTracks("pl/1", ["trk-1", "trk-0"])).toMatchObject({
      addedCount: 1,
      skippedDuplicateIds: ["trk-0"],
    });
    expect((await client.removePlaylistTrack("pl/1", "trk/1")).trackCount).toBe(0);
    expect((await client.reorderPlaylistTracks("pl/1", ["trk-1"])).items).toHaveLength(1);
    const covered = await client.uploadPlaylistCover(
      "pl/1",
      new File([new Uint8Array([1, 2, 3])], "cover.png", { type: "image/png" }),
    );
    expect(covered.coverStyle).toBe("custom");
    expect(covered.coverImageHash).toBe(coverHash);
    await client.deletePlaylist("pl/1");

    await expect(client.getPlaylist("missing")).rejects.toEqual(
      new HumApiError(404, "NOT_FOUND", 'Playlist "missing" not found'),
    );
    await expect(client.updatePlaylist("invalid", {})).rejects.toEqual(
      new HumApiError(400, "VALIDATION_ERROR", "Invalid request body"),
    );
    await expect(client.getPlaylist("bad-payload")).rejects.toMatchObject({
      name: "HumApiError",
      code: "INVALID_RESPONSE",
    });

    expect(calls.slice(0, 9)).toEqual([
      { url: "/api/playlists", method: "GET" },
      { url: "/api/playlists", method: "POST" },
      { url: "/api/playlists/pl%2F1", method: "GET" },
      { url: "/api/playlists/pl%2F1", method: "PATCH" },
      { url: "/api/playlists/pl%2F1/tracks", method: "POST" },
      { url: "/api/playlists/pl%2F1/tracks/trk%2F1", method: "DELETE" },
      { url: "/api/playlists/pl%2F1/tracks/order", method: "PUT" },
      { url: "/api/playlists/pl%2F1/cover", method: "POST" },
      { url: "/api/playlists/pl%2F1", method: "DELETE" },
    ]);
  });
});
