import type { PlaybackQueue } from "@hum/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createQueuePrewarmScheduler } from "./prewarm-scheduler.js";

function makeQueue(
  trackIds: readonly string[],
  currentIndex: number,
  repeatMode: PlaybackQueue["repeatMode"] = "off",
): PlaybackQueue {
  return {
    trackIds,
    currentIndex,
    shuffled: false,
    repeatMode,
  };
}

describe("createQueuePrewarmScheduler", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces rapid queue changes and pre-warms the next 2 tracks once", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const scheduler = createQueuePrewarmScheduler({
      debounceMs: 150,
      isOnline: () => true,
      prewarmTrack: async (trackId) => {
        calls.push(trackId);
      },
    });

    const tracks = ["t1", "t2", "t3", "t4", "t5"];
    // Rapidly skip from t1 -> t2 -> t3 within the debounce window.
    scheduler.schedule(makeQueue(tracks, 0));
    await vi.advanceTimersByTimeAsync(50);
    scheduler.schedule(makeQueue(tracks, 1));
    await vi.advanceTimersByTimeAsync(50);
    scheduler.schedule(makeQueue(tracks, 2));

    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(150);
    expect(calls).toEqual(["t4", "t5"]);

    // Scheduling the same queue again deduplicates already-warmed tracks.
    scheduler.schedule(makeQueue(tracks, 2));
    await vi.advanceTimersByTimeAsync(200);
    expect(calls).toEqual(["t4", "t5"]);

    scheduler.dispose();
  });

  it("skips pre-warming while offline and retries cleanly when back online or after transient failure", async () => {
    vi.useFakeTimers();
    let online = false;
    let shouldFail = true;
    const attempted: string[] = [];
    let currentMs = 1_000;

    const scheduler = createQueuePrewarmScheduler({
      debounceMs: 100,
      dedupeTtlMs: 60_000,
      isOnline: () => online,
      now: () => currentMs,
      prewarmTrack: async (trackId) => {
        attempted.push(trackId);
        if (shouldFail) {
          throw new Error("Network down");
        }
      },
    });

    const queue = makeQueue(["t1", "t2", "t3"], 0);

    // Offline -> zero network calls, zero errors.
    scheduler.schedule(queue);
    await vi.advanceTimersByTimeAsync(200);
    expect(attempted).toEqual([]);

    // Online but failing -> swallows error and does NOT poison dedupe cache.
    online = true;
    scheduler.schedule(queue);
    await vi.advanceTimersByTimeAsync(100);
    expect(attempted).toEqual(["t2", "t3"]);

    // Recover -> retries t2 and t3 and records them as warmed.
    shouldFail = false;
    scheduler.schedule(queue);
    await vi.advanceTimersByTimeAsync(100);
    expect(attempted).toEqual(["t2", "t3", "t2", "t3"]);

    // Within TTL -> deduplicated.
    currentMs += 10_000;
    scheduler.schedule(queue);
    await vi.advanceTimersByTimeAsync(100);
    expect(attempted).toEqual(["t2", "t3", "t2", "t3"]);

    // After TTL expires -> eligible again.
    currentMs += 60_000;
    scheduler.schedule(queue);
    await vi.advanceTimersByTimeAsync(100);
    expect(attempted).toEqual(["t2", "t3", "t2", "t3", "t2", "t3"]);

    scheduler.dispose();
  });

  it("cancels pending timers and aborts in-flight prewarm requests on cancel/dispose", async () => {
    vi.useFakeTimers();
    const abortedTrackIds: string[] = [];

    const scheduler = createQueuePrewarmScheduler({
      debounceMs: 100,
      isOnline: () => true,
      prewarmTrack: (trackId, signal) =>
        new Promise<void>((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            abortedTrackIds.push(trackId);
            reject(new Error("aborted"));
          });
        }),
    });

    scheduler.schedule(makeQueue(["t1", "t2", "t3"], 0));
    await vi.advanceTimersByTimeAsync(100);

    scheduler.cancel();
    await Promise.resolve();
    expect(abortedTrackIds).toEqual(["t2", "t3"]);

    // Pending debounced call cancelled before firing never invokes prewarmTrack.
    scheduler.schedule(makeQueue(["t1", "t4"], 0));
    scheduler.dispose();
    await vi.advanceTimersByTimeAsync(200);
    expect(abortedTrackIds).toEqual(["t2", "t3"]);
  });
});
