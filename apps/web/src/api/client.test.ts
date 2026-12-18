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
            code: "INVALID_PASSPHRASE",
            message: "Invalid passphrase",
          },
        },
        401,
      );

    const client = createHumApiClient({ fetchImpl: errorFetch });
    await expect(client.login("wrong")).rejects.toEqual(
      new HumApiError(401, "INVALID_PASSPHRASE", "Invalid passphrase"),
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
});
