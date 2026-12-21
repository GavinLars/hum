import { PlaybackQueueSchema } from "@hum/domain";
import { describe, expect, it } from "vitest";
import {
  advancePlaybackQueue,
  appendTrackToQueue,
  clearPlaybackQueue,
  createEmptyPlaybackQueueState,
  cycleRepeatMode,
  getCurrentTrackId,
  getUpcomingQueueTrackIds,
  jumpToQueueIndex,
  playTrackNext,
  removeTrackFromQueue,
  reorderQueueTrack,
  retreatPlaybackQueue,
  startPlaybackQueue,
  startShuffledPlaybackQueue,
  togglePlaybackRepeat,
  togglePlaybackShuffle,
} from "./playback-queue.js";

describe("web player PlaybackQueue re-exports & integration transitions", () => {
  it("starts a Play-in-Context queue and preserves domain schema invariants", () => {
    const initial = createEmptyPlaybackQueueState();
    expect(PlaybackQueueSchema.parse(initial.queue)).toEqual(initial.queue);
    expect(getCurrentTrackId(initial.queue)).toBeNull();

    const started = startPlaybackQueue(["t1", "t2", "t3"], "t2", initial, {
      contextSource: { kind: "album", label: "Homework" },
    });
    expect(PlaybackQueueSchema.parse(started.queue)).toEqual(started.queue);
    expect(started.queue.trackIds).toEqual(["t2", "t3"]);
    expect(started.queue.currentIndex).toBe(0);
    expect(getCurrentTrackId(started.queue)).toBe("t2");
    expect(started.contextTrackIds).toEqual(["t3"]);
    expect(started.historyTrackIds).toEqual([]);
  });

  it("advances and retreats respecting repeatMode off, all, and one", () => {
    const started = advancePlaybackQueue(
      startPlaybackQueue(["t1", "t2"], "t1", createEmptyPlaybackQueueState()),
      "ended",
    );

    // repeatMode = off: stays on last track when advancing
    const atEndOff = advancePlaybackQueue(started, "ended");
    expect(atEndOff.queue.currentIndex).toBe(1);

    // repeatMode = all: wraps to 0 on advance, and wraps to last on retreat from 0
    const repeatAll = togglePlaybackRepeat(started);
    expect(repeatAll.queue.repeatMode).toBe("all");
    const wrappedNext = advancePlaybackQueue(repeatAll, "ended");
    expect(wrappedNext.queue.currentIndex).toBe(0);
    expect(getCurrentTrackId(wrappedNext.queue)).toBe("t1");
    const wrappedPrev = retreatPlaybackQueue(wrappedNext);
    expect(wrappedPrev.queue.currentIndex).toBe(1);
    expect(getCurrentTrackId(wrappedPrev.queue)).toBe("t2");

    // repeatMode = one: stays on current on ended, advances on manual
    const repeatOne = togglePlaybackRepeat(wrappedNext);
    expect(repeatOne.queue.repeatMode).toBe("one");
    expect(advancePlaybackQueue(repeatOne, "ended").queue.currentIndex).toBe(0);
    expect(advancePlaybackQueue(repeatOne, "manual").queue.currentIndex).toBe(1);

    expect(cycleRepeatMode("one")).toBe("off");
  });

  it("activates shuffle cleanly via startShuffledPlaybackQueue and restores original context order", () => {
    const deterministicRandom = (): number => 0;
    const shuffled = startShuffledPlaybackQueue(
      ["t1", "t2", "t3", "t4"],
      createEmptyPlaybackQueueState(),
      { random: deterministicRandom },
    );
    expect(shuffled.queue.shuffled).toBe(true);
    expect(shuffled.queue.currentIndex).toBe(0);
    expect(new Set(shuffled.queue.trackIds)).toEqual(new Set(["t1", "t2", "t3", "t4"]));
    expect(PlaybackQueueSchema.parse(shuffled.queue)).toEqual(shuffled.queue);

    const activeId = getCurrentTrackId(shuffled.queue);
    const unshuffled = togglePlaybackShuffle(shuffled);
    expect(unshuffled.queue.shuffled).toBe(false);
    expect(getCurrentTrackId(unshuffled.queue)).toBe(activeId);
    expect(new Set(unshuffled.queue.trackIds)).toEqual(new Set(["t1", "t2", "t3", "t4"]));
  });

  it("supports appending, jumping, playTrackNext, reordering, removing, and clearing", () => {
    let state = createEmptyPlaybackQueueState();
    state = appendTrackToQueue(state, "t1");
    state = appendTrackToQueue(state, "t2");
    state = appendTrackToQueue(state, "t3");
    state = appendTrackToQueue(state, "t2"); // duplicate ignored
    expect(state.queue.trackIds).toEqual(["t1", "t2", "t3"]);
    expect(state.queue.currentIndex).toBe(0);
    expect(getUpcomingQueueTrackIds(state.queue, 2)).toEqual(["t2", "t3"]);

    state = playTrackNext(state, "t4");
    expect(state.queue.trackIds).toEqual(["t1", "t4", "t2", "t3"]);

    state = jumpToQueueIndex(state, 2); // t2
    expect(getCurrentTrackId(state.queue)).toBe("t2");

    state = reorderQueueTrack(state, 3, 1);
    expect(PlaybackQueueSchema.parse(state.queue)).toEqual(state.queue);
    expect(getCurrentTrackId(state.queue)).toBe("t2");

    state = removeTrackFromQueue(state, 0);
    expect(PlaybackQueueSchema.parse(state.queue)).toEqual(state.queue);

    const cleared = clearPlaybackQueue(state);
    expect(cleared.queue.trackIds).toEqual([getCurrentTrackId(state.queue)]);
    expect(cleared.queue.currentIndex).toBe(0);
  });
});
