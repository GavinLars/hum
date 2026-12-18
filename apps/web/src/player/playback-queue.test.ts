import { PlaybackQueueSchema } from "@hum/domain";
import { describe, expect, it } from "vitest";
import {
  advancePlaybackQueue,
  appendTrackToQueue,
  createEmptyPlaybackQueueState,
  cycleRepeatMode,
  getCurrentTrackId,
  getUpcomingQueueTrackIds,
  jumpToQueueIndex,
  removeTrackFromQueue,
  retreatPlaybackQueue,
  startPlaybackQueue,
  togglePlaybackRepeat,
  togglePlaybackShuffle,
} from "./playback-queue.js";

describe("PlaybackQueue transitions", () => {
  it("starts a valid queue from a track list and preserves domain schema invariants", () => {
    const initial = createEmptyPlaybackQueueState();
    expect(PlaybackQueueSchema.parse(initial.queue)).toEqual(initial.queue);
    expect(getCurrentTrackId(initial.queue)).toBeNull();

    const started = startPlaybackQueue(["t1", "t2", "t3"], "t2", initial);
    expect(PlaybackQueueSchema.parse(started.queue)).toEqual(started.queue);
    expect(started.queue.trackIds).toEqual(["t1", "t2", "t3"]);
    expect(started.queue.currentIndex).toBe(1);
    expect(getCurrentTrackId(started.queue)).toBe("t2");
  });

  it("advances and retreats respecting repeatMode off, all, and one", () => {
    const started = startPlaybackQueue(["t1", "t2"], "t2", createEmptyPlaybackQueueState());

    // repeatMode = off: stays on last track when advancing
    const atEndOff = advancePlaybackQueue(started, "ended");
    expect(atEndOff.queue.currentIndex).toBe(1);

    // repeatMode = all: wraps to 0 on advance, and wraps to last on retreat from 0
    const repeatAll = togglePlaybackRepeat(started);
    expect(repeatAll.queue.repeatMode).toBe("all");
    const wrappedNext = advancePlaybackQueue(repeatAll, "ended");
    expect(wrappedNext.queue.currentIndex).toBe(0);
    const wrappedPrev = retreatPlaybackQueue(wrappedNext);
    expect(wrappedPrev.queue.currentIndex).toBe(1);

    // repeatMode = one: stays on current on ended, advances on manual
    const repeatOne = togglePlaybackRepeat(wrappedNext);
    expect(repeatOne.queue.repeatMode).toBe("one");
    expect(advancePlaybackQueue(repeatOne, "ended").queue.currentIndex).toBe(0);
    expect(advancePlaybackQueue(repeatOne, "manual").queue.currentIndex).toBe(1);

    expect(cycleRepeatMode("one")).toBe("off");
  });

  it("shuffles keeping the active track at index 0 and restores original order when unshuffled", () => {
    const started = startPlaybackQueue(
      ["t1", "t2", "t3", "t4"],
      "t3",
      createEmptyPlaybackQueueState(),
    );
    const deterministicRandom = (): number => 0;

    const shuffled = togglePlaybackShuffle(started, deterministicRandom);
    expect(shuffled.queue.shuffled).toBe(true);
    expect(shuffled.queue.currentIndex).toBe(0);
    expect(getCurrentTrackId(shuffled.queue)).toBe("t3");
    expect(new Set(shuffled.queue.trackIds)).toEqual(new Set(["t1", "t2", "t3", "t4"]));
    expect(PlaybackQueueSchema.parse(shuffled.queue)).toEqual(shuffled.queue);

    const unshuffled = togglePlaybackShuffle(shuffled);
    expect(unshuffled.queue.shuffled).toBe(false);
    expect(unshuffled.queue.trackIds).toEqual(["t1", "t2", "t3", "t4"]);
    expect(unshuffled.queue.currentIndex).toBe(2);
    expect(getCurrentTrackId(unshuffled.queue)).toBe("t3");
  });

  it("supports appending, jumping, and removing tracks without violating currentIndex invariants", () => {
    let state = createEmptyPlaybackQueueState();
    state = appendTrackToQueue(state, "t1");
    state = appendTrackToQueue(state, "t2");
    state = appendTrackToQueue(state, "t3");
    state = appendTrackToQueue(state, "t2"); // duplicate ignored
    expect(state.queue.trackIds).toEqual(["t1", "t2", "t3"]);
    expect(state.queue.currentIndex).toBe(0);

    state = jumpToQueueIndex(state, 2);
    expect(getCurrentTrackId(state.queue)).toBe("t3");

    // Removing an earlier item shifts currentIndex down to keep pointing at t3
    state = removeTrackFromQueue(state, 0);
    expect(state.queue.trackIds).toEqual(["t2", "t3"]);
    expect(state.queue.currentIndex).toBe(1);
    expect(getCurrentTrackId(state.queue)).toBe("t3");

    // Removing the last remaining items resets to empty (-1)
    state = removeTrackFromQueue(state, 1);
    state = removeTrackFromQueue(state, 0);
    expect(state.queue.trackIds).toEqual([]);
    expect(state.queue.currentIndex).toBe(-1);
    expect(PlaybackQueueSchema.parse(state.queue)).toEqual(state.queue);
  });

  it("returns the next 1-2 upcoming track IDs across repeatMode off, all, one, and end-of-queue boundaries", () => {
    const empty = createEmptyPlaybackQueueState();
    expect(getUpcomingQueueTrackIds(empty.queue, 2)).toEqual([]);

    const start = startPlaybackQueue(["t1", "t2", "t3", "t4"], "t1", empty);
    expect(getUpcomingQueueTrackIds(start.queue, 2)).toEqual(["t2", "t3"]);

    const nearEnd = jumpToQueueIndex(start, 2);
    expect(getUpcomingQueueTrackIds(nearEnd.queue, 2)).toEqual(["t4"]);

    const atEndOff = jumpToQueueIndex(start, 3);
    expect(getUpcomingQueueTrackIds(atEndOff.queue, 2)).toEqual([]);

    const atEndRepeatAll = togglePlaybackRepeat(atEndOff);
    expect(atEndRepeatAll.queue.repeatMode).toBe("all");
    expect(getUpcomingQueueTrackIds(atEndRepeatAll.queue, 2)).toEqual(["t1", "t2"]);

    const twoTrackRepeatAll = togglePlaybackRepeat(
      startPlaybackQueue(["t1", "t2"], "t2", createEmptyPlaybackQueueState()),
    );
    expect(getUpcomingQueueTrackIds(twoTrackRepeatAll.queue, 2)).toEqual(["t1"]);

    const singleTrackRepeatAll = togglePlaybackRepeat(
      startPlaybackQueue(["t1"], "t1", createEmptyPlaybackQueueState()),
    );
    expect(getUpcomingQueueTrackIds(singleTrackRepeatAll.queue, 2)).toEqual([]);
  });
});
