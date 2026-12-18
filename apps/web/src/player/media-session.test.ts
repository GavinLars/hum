import type { Track } from "@hum/domain";
import { describe, expect, it, vi } from "vitest";
import { buildMediaSessionArtwork, registerMediaSessionActionHandlers } from "./media-session.js";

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
  it("returns an absolute /api/artwork/:hash?square=1 512x512 JPEG entry when artworkHash is present", () => {
    const hash = "a".repeat(64);
    const artwork = buildMediaSessionArtwork(makeTrack(hash), "https://hum.tailnet.ts.net");
    expect(artwork).toEqual([
      {
        src: `https://hum.tailnet.ts.net/api/artwork/${hash}?square=1`,
        sizes: "512x512",
        type: "image/jpeg",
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

describe("registerMediaSessionActionHandlers", () => {
  it("registers play, pause, nexttrack, previoustrack, and seekto without seekbackward or seekforward", () => {
    const registered = new Map<MediaSessionAction, MediaSessionActionHandler | null>();
    const mediaSession: Pick<MediaSession, "setActionHandler"> = {
      setActionHandler(action, handler) {
        registered.set(action, handler);
      },
    };

    const play = vi.fn();
    const pause = vi.fn();
    const nexttrack = vi.fn();
    const previoustrack = vi.fn();
    const seekto = vi.fn();

    const cleanup = registerMediaSessionActionHandlers(mediaSession, {
      play,
      pause,
      nexttrack,
      previoustrack,
      seekto,
    });

    expect(Array.from(registered.keys()).sort()).toEqual([
      "nexttrack",
      "pause",
      "play",
      "previoustrack",
      "seekto",
    ]);
    expect(registered.has("seekbackward")).toBe(false);
    expect(registered.has("seekforward")).toBe(false);

    registered.get("play")?.({ action: "play" });
    registered.get("pause")?.({ action: "pause" });
    registered.get("nexttrack")?.({ action: "nexttrack" });
    registered.get("previoustrack")?.({ action: "previoustrack" });
    registered.get("seekto")?.({ action: "seekto", seekTime: 42.5 });
    registered.get("seekto")?.({ action: "seekto" });

    expect(play).toHaveBeenCalledTimes(1);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(nexttrack).toHaveBeenCalledTimes(1);
    expect(previoustrack).toHaveBeenCalledTimes(1);
    expect(seekto).toHaveBeenCalledTimes(1);
    expect(seekto).toHaveBeenCalledWith(42.5);

    cleanup();
    expect(registered.get("play")).toBeNull();
    expect(registered.get("pause")).toBeNull();
    expect(registered.get("nexttrack")).toBeNull();
    expect(registered.get("previoustrack")).toBeNull();
    expect(registered.get("seekto")).toBeNull();
    expect(registered.has("seekbackward")).toBe(false);
    expect(registered.has("seekforward")).toBe(false);
  });
});
