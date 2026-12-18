import type { Track } from "@hum/domain";
import { describe, expect, it } from "vitest";
import { buildMediaSessionArtwork } from "./media-session.js";

function makeTrack(artworkHash: string | null): Track {
  return {
    id: "trk-1",
    libraryRootId: "root-1",
    relativePath: "music/track.flac",
    contentHash: "content-hash-1",
    artworkHash,
    codec: "flac",
    bitrateKbps: 920,
    durationSeconds: 210,
    sizeBytes: 18_000_000,
    mtimeMs: 1_700_000_000_000,
    metadata: {
      title: "Midnight Drift",
      artist: "Studio Hum",
      album: "Nocturne",
      albumArtist: "Studio Hum",
      trackNumber: 1,
      year: 2026,
      genres: ["ambient"],
    },
    preference: "neutral",
    tags: [],
    playCount: 0,
    addedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    missing: false,
  };
}

describe("buildMediaSessionArtwork", () => {
  it("returns an absolute /api/artwork/:hash URL when artworkHash is present", () => {
    const hash = "a".repeat(64);
    const artwork = buildMediaSessionArtwork(makeTrack(hash), "https://hum.tailnet.ts.net");
    expect(artwork).toEqual([
      {
        src: `https://hum.tailnet.ts.net/api/artwork/${hash}`,
      },
    ]);
  });

  it("falls back to app icons when artworkHash is null", () => {
    const artwork = buildMediaSessionArtwork(makeTrack(null), "https://hum.tailnet.ts.net");
    expect(artwork).toEqual([
      {
        src: "https://hum.tailnet.ts.net/icons/icon-192.png",
        sizes: "192x192",
        type: "image/png",
      },
      {
        src: "https://hum.tailnet.ts.net/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
      },
    ]);
  });
});
