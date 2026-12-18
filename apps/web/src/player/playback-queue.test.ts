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

  it("supports playTrackNext on empty queues, active queues, duplicates, and shuffled queues", () => {
    // 1. Empty queue -> starts at index 0
    const fromEmpty = playTrackNext(createEmptyPlaybackQueueState(), "t1");
    expect(PlaybackQueueSchema.parse(fromEmpty.queue)).toEqual(fromEmpty.queue);
    expect(fromEmpty.queue.trackIds).toEqual(["t1"]);
    expect(fromEmpty.queue.currentIndex).toBe(0);
    expect(getCurrentTrackId(fromEmpty.queue)).toBe("t1");

    // 2. Active queue -> inserts new track immediately after currentIndex
    const active = startPlaybackQueue(["t1", "t2", "t3"], "t1", createEmptyPlaybackQueueState());
    const inserted = playTrackNext(active, "t4");
    expect(PlaybackQueueSchema.parse(inserted.queue)).toEqual(inserted.queue);
    expect(inserted.queue.trackIds).toEqual(["t1", "t4", "t2", "t3"]);
    expect(inserted.queue.currentIndex).toBe(0);
    expect(getCurrentTrackId(inserted.queue)).toBe("t1");

    // 3. Playing the currently active track next is a no-op
    expect(playTrackNext(inserted, "t1")).toBe(inserted);

    // 4. Duplicate later in queue -> moves to currentIndex + 1 without duplicating
    const movedFromLater = playTrackNext(inserted, "t3");
    expect(movedFromLater.queue.trackIds).toEqual(["t1", "t3", "t4", "t2"]);
    expect(movedFromLater.queue.currentIndex).toBe(0);
    expect(getCurrentTrackId(movedFromLater.queue)).toBe("t1");

    // 5. Duplicate earlier in queue -> moves after current track and adjusts currentIndex
    const midQueue = jumpToQueueIndex(movedFromLater, 2); // current = t4
    expect(getCurrentTrackId(midQueue.queue)).toBe("t4");
    const movedFromEarlier = playTrackNext(midQueue, "t1");
    expect(PlaybackQueueSchema.parse(movedFromEarlier.queue)).toEqual(movedFromEarlier.queue);
    expect(movedFromEarlier.queue.trackIds).toEqual(["t3", "t4", "t1", "t2"]);
    expect(movedFromEarlier.queue.currentIndex).toBe(1);
    expect(getCurrentTrackId(movedFromEarlier.queue)).toBe("t4");

    // 6. Shuffled queue -> inserts next and keeps track when unshuffled
    const shuffled = togglePlaybackShuffle(
      startPlaybackQueue(["t1", "t2", "t3"], "t2", createEmptyPlaybackQueueState()),
      () => 0,
    );
    const shuffledNext = playTrackNext(shuffled, "t9");
    expect(shuffledNext.queue.trackIds[shuffledNext.queue.currentIndex + 1]).toBe("t9");
    const unshuffled = togglePlaybackShuffle(shuffledNext);
    expect(unshuffled.queue.trackIds).toContain("t9");
    expect(getCurrentTrackId(unshuffled.queue)).toBe("t2");
  });

  it("reorders queue tracks before, after, and across currentIndex without losing the active track", () => {
    const base = startPlaybackQueue(
      ["t1", "t2", "t3", "t4", "t5"],
      "t3",
      createEmptyPlaybackQueueState(),
    );
    expect(base.queue.currentIndex).toBe(2);

    // Move track from before currentIndex to after currentIndex -> currentIndex decrements
    const acrossDown = reorderQueueTrack(base, 0, 4);
    expect(PlaybackQueueSchema.parse(acrossDown.queue)).toEqual(acrossDown.queue);
    expect(acrossDown.queue.trackIds).toEqual(["t2", "t3", "t4", "t5", "t1"]);
    expect(acrossDown.queue.currentIndex).toBe(1);
    expect(getCurrentTrackId(acrossDown.queue)).toBe("t3");

    // Move track from after currentIndex to before currentIndex -> currentIndex increments
    const acrossUp = reorderQueueTrack(acrossDown, 3, 0);
    expect(PlaybackQueueSchema.parse(acrossUp.queue)).toEqual(acrossUp.queue);
    expect(acrossUp.queue.trackIds).toEqual(["t5", "t2", "t3", "t4", "t1"]);
    expect(acrossUp.queue.currentIndex).toBe(2);
    expect(getCurrentTrackId(acrossUp.queue)).toBe("t3");

    // Move active track itself -> currentIndex follows the active track
    const moveActive = reorderQueueTrack(acrossUp, 2, 4);
    expect(PlaybackQueueSchema.parse(moveActive.queue)).toEqual(moveActive.queue);
    expect(moveActive.queue.trackIds).toEqual(["t5", "t2", "t4", "t1", "t3"]);
    expect(moveActive.queue.currentIndex).toBe(4);
    expect(getCurrentTrackId(moveActive.queue)).toBe("t3");

    // Move tracks strictly before currentIndex -> currentIndex unchanged
    const beforeOnly = reorderQueueTrack(moveActive, 0, 2);
    expect(beforeOnly.queue.trackIds).toEqual(["t2", "t4", "t5", "t1", "t3"]);
    expect(beforeOnly.queue.currentIndex).toBe(4);
    expect(getCurrentTrackId(beforeOnly.queue)).toBe("t3");

    // Invalid / no-op indices return state unchanged
    expect(reorderQueueTrack(beforeOnly, 1, 1)).toBe(beforeOnly);
    expect(reorderQueueTrack(beforeOnly, -1, 2)).toBe(beforeOnly);
    expect(reorderQueueTrack(beforeOnly, 0, 99)).toBe(beforeOnly);
    expect(reorderQueueTrack(beforeOnly, 0.5, 2)).toBe(beforeOnly);
  });

  it("clearPlaybackQueue removes upcoming and previous tracks while keeping the active track", () => {
    const emptyCleared = clearPlaybackQueue(createEmptyPlaybackQueueState());
    expect(emptyCleared.queue.trackIds).toEqual([]);
    expect(emptyCleared.queue.currentIndex).toBe(-1);

    const active = togglePlaybackRepeat(
      startPlaybackQueue(["t1", "t2", "t3", "t4"], "t3", createEmptyPlaybackQueueState()),
    );
    expect(active.queue.currentIndex).toBe(2);
    expect(active.queue.repeatMode).toBe("all");

    const cleared = clearPlaybackQueue(active);
    expect(PlaybackQueueSchema.parse(cleared.queue)).toEqual(cleared.queue);
    expect(cleared.queue.trackIds).toEqual(["t3"]);
    expect(cleared.queue.currentIndex).toBe(0);
    expect(getCurrentTrackId(cleared.queue)).toBe("t3");
    expect(cleared.queue.repeatMode).toBe("all");
    expect(cleared.originalTrackIds).toEqual(["t3"]);

    // Clearing while shuffled also resets originalTrackIds so unshuffling doesn't resurrect cleared tracks
    const shuffled = togglePlaybackShuffle(
      startPlaybackQueue(["t1", "t2", "t3"], "t2", createEmptyPlaybackQueueState()),
      () => 0,
    );
    const clearedShuffled = clearPlaybackQueue(shuffled);
    expect(clearedShuffled.queue.trackIds).toEqual(["t2"]);
    expect(clearedShuffled.queue.currentIndex).toBe(0);
    expect(clearedShuffled.queue.shuffled).toBe(true);
    const unshuffledAfterClear = togglePlaybackShuffle(clearedShuffled);
    expect(unshuffledAfterClear.queue.trackIds).toEqual(["t2"]);
    expect(unshuffledAfterClear.queue.currentIndex).toBe(0);
  });
});
