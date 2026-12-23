import type { Track } from "@hum/domain";
import { describe, expect, it, vi } from "vitest";
import { HumApiError } from "../api/client.js";
import {
  type FlushedPlayEvent,
  createListeningTracker,
  dispatchPlayEvent,
} from "./listening-tracker.js";

function makeTrack(id: string): Track {
  return {
    id,
    libraryRootId: "root-1",
    relativePath: `${id}.mp3`,
    contentHash: `hash-${id}`,
    artworkHash: null,
    codec: "mp3",
    bitrateKbps: 320,
    durationSeconds: 180,
    sizeBytes: 5_000_000,
    mtimeMs: 1_700_000_000_000,
    metadata: {
      title: `Track ${id}`,
      artist: "Artist",
      album: "Album",
      albumArtist: "Artist",
      trackNumber: 1,
      year: 2025,
      genres: [],
    },
    preference: "neutral",
    tags: [],
    playCount: 1,
    addedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    missing: false,
  };
}

describe("ListeningTracker", () => {
  it("excludes paused and buffering intervals and flushes cleanly on track switch", () => {
    let clockMs = Date.parse("2026-06-15T12:00:00.000Z");
    const tracker = createListeningTracker({ now: () => clockMs });

    expect(tracker.selectTrack("track-a")).toBeNull();

    // Play for 25s
    tracker.onPlay();
    clockMs += 25_000;

    // Pause for 40s (must NOT be counted)
    tracker.onPause();
    clockMs += 40_000;
    expect(tracker.getAccumulatedSeconds()).toBe(25);

    // Resume for 10s, then buffer for 12s (must NOT be counted)
    tracker.onPlay();
    clockMs += 10_000;
    tracker.onWaiting();
    clockMs += 12_000;
    expect(tracker.getAccumulatedSeconds()).toBe(35);

    // Resume from buffering for 15s
    tracker.onPlaying();
    clockMs += 15_000;

    // Switching to track-b flushes exactly 25 + 10 + 15 = 50s (completed: false)
    const flushed = tracker.selectTrack("track-b");
    expect(flushed).toEqual({
      trackId: "track-a",
      listenedSeconds: 50,
      completed: false,
      playedAt: new Date(clockMs).toISOString(),
    });
    expect(tracker.getActiveTrackId()).toBe("track-b");
    expect(tracker.getAccumulatedSeconds()).toBe(0);
  });

  it("flushes completed track plays and resets cleanly for repeat-one loops", () => {
    let clockMs = Date.parse("2026-06-15T13:00:00.000Z");
    const tracker = createListeningTracker({ now: () => clockMs });

    tracker.selectTrack("track-loop");
    tracker.onPlay();
    clockMs += 180_000;

    const firstLoop = tracker.flush({ completed: true });
    expect(firstLoop?.listenedSeconds).toBe(180);
    expect(firstLoop?.completed).toBe(true);
    expect(tracker.getActiveTrackId()).toBe("track-loop");

    // Second loop starts fresh
    tracker.onPlay();
    clockMs += 45_000;
    const secondLoop = tracker.flush({ completed: false, resetTrack: true });
    expect(secondLoop?.listenedSeconds).toBe(45);
    expect(secondLoop?.completed).toBe(false);
    expect(tracker.getActiveTrackId()).toBeNull();
  });

  it("ignores sub-1s accidental blips when not completed, and avoids double-flushing", () => {
    let clockMs = Date.parse("2026-06-15T14:00:00.000Z");
    const tracker = createListeningTracker({ now: () => clockMs });

    tracker.selectTrack("track-blip");
    tracker.onPlay();
    clockMs += 400; // 0.4s
    expect(tracker.selectTrack("track-real")).toBeNull();

    tracker.onPlay();
    clockMs += 35_000;
    const first = tracker.flush({ completed: false });
    expect(first?.listenedSeconds).toBe(35);
    // Calling flush again immediately does not emit a duplicate PlayEvent
    expect(tracker.flush({ completed: false })).toBeNull();
  });

  it("dispatches PlayEvents online and falls back to offline queue when offline or on transient failure", async () => {
    const sampleEvent: FlushedPlayEvent = {
      trackId: "track-1",
      listenedSeconds: 92.5,
      completed: true,
      playedAt: "2026-06-15T15:00:00.000Z",
    };

    const updatedTrack = makeTrack("track-1");
    const onTrackUpdated = vi.fn();
    const onQueueOffline = vi.fn();
    const recordTrackPlayEvent = vi.fn().mockResolvedValue({
      playEvent: { id: "pe-1", ...sampleEvent },
      track: updatedTrack,
      countedAsPlay: true,
    });

    // Online happy path
    const sentStatus = await dispatchPlayEvent(sampleEvent, {
      recordTrackPlayEvent,
      isOnline: () => true,
      onTrackUpdated,
      onQueueOffline,
    });
    expect(sentStatus).toBe("sent");
    expect(onTrackUpdated).toHaveBeenCalledWith(updatedTrack);
    expect(onQueueOffline).not.toHaveBeenCalled();

    // Offline path queues immediately without network call
    recordTrackPlayEvent.mockClear();
    const offlineStatus = await dispatchPlayEvent(sampleEvent, {
      recordTrackPlayEvent,
      isOnline: () => false,
      onQueueOffline,
    });
    expect(offlineStatus).toBe("queued");
    expect(recordTrackPlayEvent).not.toHaveBeenCalled();
    expect(onQueueOffline).toHaveBeenCalledWith(sampleEvent);

    // Network error queues for retry
    onQueueOffline.mockClear();
    const networkFailStatus = await dispatchPlayEvent(sampleEvent, {
      recordTrackPlayEvent: vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
      isOnline: () => true,
      onQueueOffline,
    });
    expect(networkFailStatus).toBe("queued");
    expect(onQueueOffline).toHaveBeenCalledWith(sampleEvent);

    // Permanent 404 drops instead of infinite retry
    onQueueOffline.mockClear();
    const permanentFailStatus = await dispatchPlayEvent(sampleEvent, {
      recordTrackPlayEvent: vi.fn().mockRejectedValue(new HumApiError(404, "NOT_FOUND", "Gone")),
      isOnline: () => true,
      onQueueOffline,
    });
    expect(permanentFailStatus).toBe("dropped");
    expect(onQueueOffline).not.toHaveBeenCalled();
  });

  it("ignores background sleep/paused wall-clock jumps and seeks while counting real background playback accurately", () => {
    let clockMs = Date.parse("2026-06-15T16:00:00.000Z");
    const tracker = createListeningTracker({ now: () => clockMs });

    tracker.selectTrack("track-sleep", 210);
    tracker.onPlaying(0);

    // Normal 20s of playback
    clockMs += 20_000;
    tracker.onTimeUpdate(20, false, 1);
    expect(tracker.getAccumulatedSeconds()).toBe(20);

    // Simulate OS/laptop sleep or background tab freeze for 6 hours while media position stays at 20s
    clockMs += 6 * 3_600_000;
    tracker.onTimeUpdate(20, false, 1);
    expect(tracker.getAccumulatedSeconds()).toBe(20);

    // Simulate user seeking forward from 20s -> 170s in 0.5s wall time (must only add 0.5s, NOT 150s)
    clockMs += 500;
    tracker.onTimeUpdate(170, false, 1);
    expect(tracker.getAccumulatedSeconds()).toBe(20.5);

    // Simulate background iOS playback where timeupdate was throttled for 40s until ended at 210s
    clockMs += 40_000;
    const flushed = tracker.flush({ completed: true, mediaCurrentTimeSeconds: 210 });
    expect(flushed).not.toBeNull();
    expect(flushed?.listenedSeconds).toBe(60.5);
    expect(flushed?.completed).toBe(true);
  });

  it("clamps single-play flushed listenedSeconds against track duration bounds", () => {
    let clockMs = Date.parse("2026-06-15T17:00:00.000Z");
    const tracker = createListeningTracker({ now: () => clockMs });

    tracker.selectTrack("track-short", 100);
    tracker.onPlay();
    // Simulate runaway 10-hour wall-clock timer without media updates
    clockMs += 10 * 3_600_000;

    const flushed = tracker.flush({ completed: false });
    expect(flushed?.listenedSeconds).toBe(200); // 100s * 2 client repeat ceiling
  });

  it("records 0 listened seconds while muted or at volume = 0 and resumes accurately when unmuted", () => {
    let clockMs = Date.parse("2026-06-15T18:00:00.000Z");
    const tracker = createListeningTracker({ now: () => clockMs });

    tracker.selectTrack("track-muted", 200);
    tracker.onVolumeChange(true, 0.8, 0);
    tracker.onPlay(0);
    tracker.onPlaying(0);

    // Play 60s while muted -> must accumulate 0s
    clockMs += 60_000;
    tracker.onTimeUpdate(60, false, 1);
    expect(tracker.getAccumulatedSeconds()).toBe(0);

    // Unmute at 60s with volume = 0 -> still silenced, must accumulate 0s
    tracker.onVolumeChange(false, 0, 60);
    clockMs += 30_000;
    tracker.onTimeUpdate(90, false, 1);
    expect(tracker.getAccumulatedSeconds()).toBe(0);

    // Raise volume to 0.7 at 90s -> resumes accurate tracking
    tracker.onVolumeChange(false, 0.7, 90);
    clockMs += 25_000;
    tracker.onTimeUpdate(115, false, 1);
    expect(tracker.getAccumulatedSeconds()).toBe(25);

    // Mute again at 115s -> credits exact 25s, pauses accumulation for remaining 85s
    tracker.onVolumeChange(true, 0.7, 115);
    clockMs += 85_000;
    tracker.onTimeUpdate(200, false, 1);
    expect(tracker.getAccumulatedSeconds()).toBe(25);

    const flushed = tracker.flush({ completed: true, mediaCurrentTimeSeconds: 200 });
    expect(flushed?.listenedSeconds).toBe(25);
    expect(flushed?.completed).toBe(true);

    // Muted state persists across selectTrack so the next track played muted records 0s and does not flush
    tracker.selectTrack("track-next-muted", 180);
    tracker.onPlay(0);
    tracker.onPlaying(0);
    clockMs += 180_000;
    tracker.onTimeUpdate(180, false, 1);
    expect(tracker.getAccumulatedSeconds()).toBe(0);
    expect(tracker.flush({ completed: true, mediaCurrentTimeSeconds: 180 })).toBeNull();
  });
});
