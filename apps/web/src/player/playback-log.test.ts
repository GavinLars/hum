import { describe, expect, it, vi } from "vitest";
import {
  PLAYBACK_LOG_CAPACITY,
  createPlaybackDebugLog,
  formatPlaybackDebugLog,
} from "./playback-log.js";

describe("PlaybackDebugLog ring buffer", () => {
  it("caps stored entries at 40 (PLAYBACK_LOG_CAPACITY) using FIFO eviction", () => {
    let seq = 0;
    const log = createPlaybackDebugLog({
      now: () => {
        seq += 1;
        return `2026-12-20T00:00:${String(seq).padStart(2, "0")}.000Z`;
      },
    });

    for (let i = 1; i <= 55; i += 1) {
      log.record({
        event: i % 2 === 0 ? "playing" : "ended",
        trackId: `trk-${i}`,
        source: "sw-or-network",
        currentTime: i * 1.25,
        readyState: 4,
        networkState: 1,
        visibilityState: "visible",
      });
    }

    const entries = log.getEntries();
    expect(entries).toHaveLength(PLAYBACK_LOG_CAPACITY);
    expect(entries[0]?.trackId).toBe("trk-16");
    expect(entries[entries.length - 1]?.trackId).toBe("trk-55");
  });

  it("formats entries cleanly for clipboard export and handles empty state", () => {
    expect(formatPlaybackDebugLog([])).toBe("(no playback events recorded)");

    const log = createPlaybackDebugLog({
      now: () => "2026-12-20T06:15:00.000Z",
    });

    log.record({
      event: "watchdog-recover",
      trackId: "trk-7",
      source: "sw-or-network",
      currentTime: 42.5,
      readyState: 2,
      networkState: 2,
      visibilityState: "hidden",
      detail: "seek=42.50s",
    });
    log.record({
      event: "offline-skip",
      trackId: "trk-8",
      source: "blob",
      currentTime: Number.NaN,
      readyState: 0,
      networkState: 3,
      visibilityState: "visible",
      detail: "skip=1/5 next=trk-9",
    });

    const formatted = log.formatForCopy();
    expect(formatted).toBe(
      [
        "2026-12-20T06:15:00.000Z | watchdog-recover | track=trk-7 | src=sw-or-network | t=42.50s | rs=2 | ns=2 | vis=hidden | seek=42.50s",
        "2026-12-20T06:15:00.000Z | offline-skip | track=trk-8 | src=blob | t=0.00s | rs=0 | ns=3 | vis=visible | skip=1/5 next=trk-9",
      ].join("\n"),
    );
  });

  it("notifies subscribers on record and clear and stops after unsubscribe", () => {
    const log = createPlaybackDebugLog({ now: () => "2026-12-20T06:15:00.000Z" });
    const listener = vi.fn();
    const unsubscribe = log.subscribe(listener);

    log.record({
      event: "play",
      trackId: "trk-1",
      source: "sw-or-network",
      currentTime: 0,
      readyState: 4,
      networkState: 1,
      visibilityState: "visible",
    });
    expect(listener).toHaveBeenCalledTimes(1);

    log.clear();
    expect(log.getEntries()).toHaveLength(0);
    expect(listener).toHaveBeenCalledTimes(2);

    // Clearing an already-empty log is a no-op.
    log.clear();
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    log.record({
      event: "pause",
      trackId: "trk-1",
      source: "sw-or-network",
      currentTime: 5,
      readyState: 4,
      networkState: 1,
      visibilityState: "visible",
    });
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
