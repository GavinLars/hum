import type { Track } from "@hum/domain";
import { describe, expect, it, vi } from "vitest";
import {
  type ResumableAudioElement,
  buildMediaSessionArtwork,
  registerMediaSessionActionHandlers,
  resumeAudioFromSuspension,
} from "./media-session.js";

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

describe("resumeAudioFromSuspension", () => {
  it("reloads and restores exact saved position when readyState < 2 after iOS background suspension", () => {
    let loadedMetadataListener: (() => void) | null = null;
    const load = vi.fn();
    const startPlayback = vi.fn();

    const audio: ResumableAudioElement = {
      src: "https://hum.local/api/tracks/t1/stream",
      readyState: 0,
      currentTime: 0,
      duration: 240,
      load,
      addEventListener: (_type, listener) => {
        loadedMetadataListener = listener;
      },
    };

    resumeAudioFromSuspension(audio, 87.5, () => true, startPlayback);

    expect(load).toHaveBeenCalledTimes(1);
    expect(startPlayback).toHaveBeenCalledTimes(1);
    expect(loadedMetadataListener).not.toBeNull();

    if (loadedMetadataListener) {
      (loadedMetadataListener as () => void)();
    }
    expect(audio.currentTime).toBe(87.5);
  });

  it("ignores stale loadedmetadata restore if the loaded track changed", () => {
    let loadedMetadataListener: (() => void) | null = null;
    let isCurrent = true;
    const audio: ResumableAudioElement = {
      src: "https://hum.local/api/tracks/t1/stream",
      readyState: 1,
      currentTime: 0,
      duration: 240,
      load: vi.fn(),
      addEventListener: (_type, listener) => {
        loadedMetadataListener = listener;
      },
    };

    resumeAudioFromSuspension(audio, 64, () => isCurrent, vi.fn());
    isCurrent = false;
    if (loadedMetadataListener) {
      (loadedMetadataListener as () => void)();
    }
    expect(audio.currentTime).toBe(0);
  });

  it("nudges currentTime without reloading when readyState >= 2", () => {
    const load = vi.fn();
    const startPlayback = vi.fn();
    const audio: ResumableAudioElement = {
      src: "https://hum.local/api/tracks/t1/stream",
      readyState: 4,
      currentTime: 42.25,
      duration: 240,
      load,
      addEventListener: vi.fn(),
    };

    resumeAudioFromSuspension(audio, 42.25, () => true, startPlayback);

    expect(load).not.toHaveBeenCalled();
    expect(audio.currentTime).toBe(42.25);
    expect(startPlayback).toHaveBeenCalledTimes(1);
  });
});
