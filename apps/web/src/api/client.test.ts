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
});
