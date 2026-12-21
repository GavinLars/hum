import { describe, expect, it } from "vitest";
import {
  MAX_QUEUE_HISTORY_ITEMS,
  PlaybackContextSourceSchema,
  PlaybackQueueSchema,
  advancePlaybackQueue,
  appendContextTracksToQueue,
  appendTrackToQueue,
  clearManualPlaybackQueue,
  clearPlaybackQueue,
  computePlaybackQueueMetrics,
  createEmptyPlaybackQueueState,
  createPlaybackQueueUndoSnapshot,
  cycleRepeatMode,
  getCurrentTrackId,
  getUpcomingQueueTrackIds,
  isDestructiveQueueReplacement,
  jumpToQueueIndex,
  playTrackNext,
  removeTrackFromQueue,
  reorderQueueTrack,
  restorePlaybackQueueSnapshot,
  retreatPlaybackQueue,
  startPlaybackQueue,
  startShuffledPlaybackQueue,
  togglePlaybackRepeat,
  togglePlaybackShuffle,
} from "./index.js";

describe("@hum/domain PlaybackQueue structured state machine", () => {
  it("supports Play-in-Context without putting unplayed earlier tracks into History", () => {
    const empty = createEmptyPlaybackQueueState();
    expect(PlaybackQueueSchema.parse(empty.queue)).toEqual(empty.queue);
    expect(getCurrentTrackId(empty.queue)).toBeNull();

    const albumContext = PlaybackContextSourceSchema.parse({
      kind: "album",
      label: "Random Access Memories",
    });

    const started = startPlaybackQueue(["a1", "a2", "a3", "a4"], "a2", empty, {
      contextSource: albumContext,
    });

    expect(PlaybackQueueSchema.parse(started.queue)).toEqual(started.queue);
    expect(started.historyTrackIds).toEqual([]);
    expect(getCurrentTrackId(started.queue)).toBe("a2");
    expect(started.manualTrackIds).toEqual([]);
    expect(started.contextTrackIds).toEqual(["a3", "a4"]);
    expect(started.originalContextTrackIds).toEqual(["a1", "a2", "a3", "a4"]);
    expect(started.contextSource).toEqual(albumContext);
    expect(started.queue.trackIds).toEqual(["a2", "a3", "a4"]);
    expect(started.queue.currentIndex).toBe(0);
  });

  it("inserts Play Next at front of Next in Queue, Add to Queue at end of Next in Queue, and preserves manual items across context switches", () => {
    const albumA = { kind: "album", label: "Album A" } as const;
    const albumB = { kind: "album", label: "Album B" } as const;

    let state = startPlaybackQueue(["a1", "a2", "a3"], "a1", createEmptyPlaybackQueueState(), {
      contextSource: albumA,
    });

    // Add to Queue places track in Next in Queue BEFORE Continue Playing From Album A
    state = appendTrackToQueue(state, "m1");
    state = appendTrackToQueue(state, "m2");
    expect(state.manualTrackIds).toEqual(["m1", "m2"]);
    expect(state.contextTrackIds).toEqual(["a2", "a3"]);
    expect(state.queue.trackIds).toEqual(["a1", "m1", "m2", "a2", "a3"]);

    // Duplicate Add to Queue is a no-op
    expect(appendTrackToQueue(state, "m1")).toBe(state);

    // Play Next inserts at front of Next in Queue
    state = playTrackNext(state, "p1");
    expect(state.manualTrackIds).toEqual(["p1", "m1", "m2"]);
    expect(state.queue.trackIds).toEqual(["a1", "p1", "m1", "m2", "a2", "a3"]);

    // Playing a new context preserves explicit Next in Queue items by default
    const switched = startPlaybackQueue(["b1", "b2", "b3"], "b1", state, {
      contextSource: albumB,
    });
    expect(PlaybackQueueSchema.parse(switched.queue)).toEqual(switched.queue);
    expect(switched.historyTrackIds).toEqual(["a1"]);
    expect(getCurrentTrackId(switched.queue)).toBe("b1");
    expect(switched.manualTrackIds).toEqual(["p1", "m1", "m2"]);
    expect(switched.contextTrackIds).toEqual(["b2", "b3"]);
    expect(switched.contextSource).toEqual(albumB);
    expect(isDestructiveQueueReplacement(state, switched)).toBe(true);

    // Advancing moves through Next in Queue first, then seamlessly into Continue Playing From Album B
    const step1 = advancePlaybackQueue(switched, "ended");
    expect(getCurrentTrackId(step1.queue)).toBe("p1");
    expect(step1.historyTrackIds).toEqual(["a1", "b1"]);
    expect(step1.manualTrackIds).toEqual(["m1", "m2"]);
    expect(step1.contextTrackIds).toEqual(["b2", "b3"]);

    const step2 = advancePlaybackQueue(step1, "ended");
    expect(getCurrentTrackId(step2.queue)).toBe("m1");
    const step3 = advancePlaybackQueue(step2, "ended");
    expect(getCurrentTrackId(step3.queue)).toBe("m2");
    const step4 = advancePlaybackQueue(step3, "ended");
    expect(getCurrentTrackId(step4.queue)).toBe("b2");
    expect(step4.manualTrackIds).toEqual([]);
    expect(step4.contextTrackIds).toEqual(["b3"]);
    expect(step4.historyTrackIds).toEqual(["a1", "b1", "p1", "m1", "m2"]);

    // Explicit destructive replacement can opt out of preserving manual queue
    const replaced = startPlaybackQueue(["c1", "c2"], "c1", switched, {
      contextSource: { kind: "playlist", label: "Gym" },
      preserveManualQueue: false,
    });
    expect(replaced.manualTrackIds).toEqual([]);
    expect(replaced.contextTrackIds).toEqual(["c2"]);
  });

  it("computes accurate Up Next counts and durations excluding History and Now Playing", () => {
    const durations: Readonly<Record<string, number>> = {
      t1: 200,
      t2: 180,
      t3: 240,
      m1: 150,
    };
    const getDuration = (id: string): number => durations[id] ?? 0;

    let state = startPlaybackQueue(["t1", "t2", "t3"], "t1", createEmptyPlaybackQueueState(), {
      contextSource: { kind: "playlist", label: "Road Trip" },
    });
    state = playTrackNext(state, "m1");

    expect(computePlaybackQueueMetrics(state, getDuration)).toEqual({
      historyCount: 0,
      hasCurrentTrack: true,
      manualUpNextCount: 1,
      contextUpNextCount: 2,
      upNextCount: 3,
      upNextDurationSeconds: 150 + 180 + 240,
    });

    // Advance twice (t1 -> m1 -> t2): History grows, Up Next shrinks, duration never counts History
    state = advancePlaybackQueue(state, "ended");
    state = advancePlaybackQueue(state, "ended");
    expect(state.historyTrackIds).toEqual(["t1", "m1"]);
    expect(getCurrentTrackId(state.queue)).toBe("t2");
    expect(computePlaybackQueueMetrics(state, getDuration)).toEqual({
      historyCount: 2,
      hasCurrentTrack: true,
      manualUpNextCount: 0,
      contextUpNextCount: 1,
      upNextCount: 1,
      upNextDurationSeconds: 240,
    });
  });

  it("keeps Shuffle state consistent when starting shuffled playback and restores remaining context order cleanly", () => {
    const deterministicRandom = (): number => 0;
    const vibeContext = { kind: "vibe", label: "Late Night Vibe" } as const;

    // Starting shuffled playback activates queue.shuffled = true
    let state = startShuffledPlaybackQueue(
      ["t1", "t2", "t3", "t4"],
      createEmptyPlaybackQueueState(),
      { contextSource: vibeContext, random: deterministicRandom },
    );
    expect(PlaybackQueueSchema.parse(state.queue)).toEqual(state.queue);
    expect(state.queue.shuffled).toBe(true);
    expect(state.originalContextTrackIds).toEqual(["t1", "t2", "t3", "t4"]);
    expect(state.contextSource).toEqual(vibeContext);
    expect(new Set(state.queue.trackIds)).toEqual(new Set(["t1", "t2", "t3", "t4"]));

    // Queue a manual track; toggling Shuffle off must preserve manual order & restore remaining context
    state = playTrackNext(state, "m1");
    const activeId = getCurrentTrackId(state.queue);
    expect(activeId).not.toBeNull();

    const unshuffled = togglePlaybackShuffle(state);
    expect(PlaybackQueueSchema.parse(unshuffled.queue)).toEqual(unshuffled.queue);
    expect(unshuffled.queue.shuffled).toBe(false);
    expect(getCurrentTrackId(unshuffled.queue)).toBe(activeId);
    expect(unshuffled.manualTrackIds).toEqual(["m1"]);

    // Verify canonical continuation order after activeId
    const activeOrigIdx = unshuffled.originalContextTrackIds.indexOf(activeId ?? "");
    const expectedOrder = [
      ...unshuffled.originalContextTrackIds.slice(activeOrigIdx + 1),
      ...unshuffled.originalContextTrackIds.slice(0, activeOrigIdx),
    ];
    expect(unshuffled.contextTrackIds).toEqual(expectedOrder);

    // Starting in order, advancing once, shuffling, then unshuffling restores ONLY unplayed context tracks
    let ordered = startPlaybackQueue(
      ["k1", "k2", "k3", "k4", "k5"],
      "k1",
      createEmptyPlaybackQueueState(),
    );
    ordered = advancePlaybackQueue(ordered, "ended"); // history: [k1], current: k2, context: [k3, k4, k5]
    const reshuffled = togglePlaybackShuffle(ordered, deterministicRandom);
    expect(reshuffled.queue.shuffled).toBe(true);
    expect(reshuffled.historyTrackIds).toEqual(["k1"]);
    expect(getCurrentTrackId(reshuffled.queue)).toBe("k2");

    const restored = togglePlaybackShuffle(reshuffled);
    expect(restored.queue.shuffled).toBe(false);
    expect(restored.historyTrackIds).toEqual(["k1"]);
    expect(getCurrentTrackId(restored.queue)).toBe("k2");
    expect(restored.contextTrackIds).toEqual(["k3", "k4", "k5"]);
  });

  it("caps History length while continuing to advance cleanly", () => {
    const ids = Array.from({ length: MAX_QUEUE_HISTORY_ITEMS + 5 }, (_, i) => `trk-${i + 1}`);
    let state = startPlaybackQueue(ids, ids[0] ?? "trk-1", createEmptyPlaybackQueueState());

    for (let i = 0; i < MAX_QUEUE_HISTORY_ITEMS + 3; i += 1) {
      const prevId = getCurrentTrackId(state.queue);
      state = advancePlaybackQueue(state, "ended");
      expect(getCurrentTrackId(state.queue)).not.toBe(prevId);
    }

    expect(state.historyTrackIds.length).toBe(MAX_QUEUE_HISTORY_ITEMS);
    expect(state.queue.currentIndex).toBe(MAX_QUEUE_HISTORY_ITEMS);
    expect(getCurrentTrackId(state.queue)).toBe(`trk-${MAX_QUEUE_HISTORY_ITEMS + 4}`);
  });

  it("supports advancing, retreating, jumping in History/Up Next, and repeat modes", () => {
    let state = startPlaybackQueue(["t1", "t2", "t3"], "t1", createEmptyPlaybackQueueState());
    state = playTrackNext(state, "m1");
    // [t1*, m1, t2, t3]
    state = advancePlaybackQueue(state, "ended"); // history [t1], current m1, context [t2, t3]
    state = advancePlaybackQueue(state, "ended"); // history [t1, m1], current t2, context [t3]

    // Clicking a History item replays it without dumping History into Up Next
    const replayed = jumpToQueueIndex(state, 0);
    expect(getCurrentTrackId(replayed.queue)).toBe("t1");
    expect(replayed.historyTrackIds).toEqual(["m1", "t2"]);
    expect(replayed.contextTrackIds).toEqual(["t3"]);

    // Retreating returns to previous History track and places current back at front of Up Next
    const retreated = retreatPlaybackQueue(state);
    expect(getCurrentTrackId(retreated.queue)).toBe("m1");
    expect(retreated.contextTrackIds).toEqual(["t2", "t3"]);

    // Repeat mode transitions
    const atEnd = advancePlaybackQueue(state, "ended"); // current = t3, history = [t1, m1, t2]
    expect(advancePlaybackQueue(atEnd, "ended")).toBe(atEnd);

    const repeatAll = togglePlaybackRepeat(atEnd);
    expect(repeatAll.queue.repeatMode).toBe("all");
    const wrapped = advancePlaybackQueue(repeatAll, "ended");
    expect(getCurrentTrackId(wrapped.queue)).toBe("t1");
    expect(wrapped.queue.currentIndex).toBe(0);
    expect(getUpcomingQueueTrackIds(wrapped.queue, 2)).toEqual(["m1", "t2"]);

    const wrappedBack = retreatPlaybackQueue(wrapped);
    expect(getCurrentTrackId(wrappedBack.queue)).toBe("t3");

    const repeatOne = togglePlaybackRepeat(wrapped);
    expect(repeatOne.queue.repeatMode).toBe("one");
    expect(advancePlaybackQueue(repeatOne, "ended")).toBe(repeatOne);
    expect(getCurrentTrackId(advancePlaybackQueue(repeatOne, "manual").queue)).toBe("m1");
    expect(cycleRepeatMode("one")).toBe("off");
  });

  it("reorders and removes tracks across Next in Queue and Continue Playing From boundaries", () => {
    let state = startPlaybackQueue(["c1", "c2", "c3"], "c1", createEmptyPlaybackQueueState());
    state = appendTrackToQueue(state, "m1");
    state = appendTrackToQueue(state, "m2");
    // [c1*, m1, m2, c2, c3]

    // Drag context item c2 (index 3) into Next in Queue at index 1 -> promoted to manual
    const promoted = reorderQueueTrack(state, 3, 1);
    expect(promoted.manualTrackIds).toEqual(["c2", "m1", "m2"]);
    expect(promoted.contextTrackIds).toEqual(["c3"]);

    // Drag manual item c2 (index 1) down into context at index 4 -> demoted to context
    const demoted = reorderQueueTrack(promoted, 1, 4);
    expect(demoted.manualTrackIds).toEqual(["m1", "m2"]);
    expect(demoted.contextTrackIds).toEqual(["c3", "c2"]);

    // Removing manual track only removes from manualTrackIds
    const removedManual = removeTrackFromQueue(demoted, 1);
    expect(removedManual.manualTrackIds).toEqual(["m2"]);
    expect(removedManual.contextTrackIds).toEqual(["c3", "c2"]);

    // Removing current track promotes first manual track
    const removedCurrent = removeTrackFromQueue(removedManual, 0);
    expect(getCurrentTrackId(removedCurrent.queue)).toBe("m2");
    expect(removedCurrent.manualTrackIds).toEqual([]);
    expect(removedCurrent.contextTrackIds).toEqual(["c3", "c2"]);
  });

  it("supports Clear Queue, Clear Manual Queue, and exact Undo snapshot restore", () => {
    let state = startPlaybackQueue(
      ["a1", "a2", "a3", "a4"],
      "a1",
      createEmptyPlaybackQueueState(),
      {
        contextSource: { kind: "album", label: "Discovery" },
      },
    );
    state = advancePlaybackQueue(state, "ended"); // history: [a1], current: a2
    state = playTrackNext(state, "m1");
    state = appendTrackToQueue(state, "m2");
    state = togglePlaybackRepeat(state); // repeat all

    // Clear manual queue only
    const manualSnapshot = createPlaybackQueueUndoSnapshot(
      state,
      "clear-manual",
      "Cleared 2 tracks from Next in Queue",
    );
    const clearedManual = clearManualPlaybackQueue(state);
    expect(clearedManual.manualTrackIds).toEqual([]);
    expect(clearedManual.contextTrackIds).toEqual(["a3", "a4"]);
    expect(clearedManual.historyTrackIds).toEqual(["a1"]);
    expect(restorePlaybackQueueSnapshot(manualSnapshot)).toEqual(state);

    // Clear entire queue (keeping current track at index 0)
    const clearSnapshot = createPlaybackQueueUndoSnapshot(
      state,
      "clear-queue",
      "Cleared 5 tracks from queue",
    );
    const cleared = clearPlaybackQueue(state);
    expect(PlaybackQueueSchema.parse(cleared.queue)).toEqual(cleared.queue);
    expect(cleared.queue.trackIds).toEqual(["a2"]);
    expect(cleared.queue.currentIndex).toBe(0);
    expect(cleared.historyTrackIds).toEqual([]);
    expect(cleared.manualTrackIds).toEqual([]);
    expect(cleared.contextTrackIds).toEqual([]);
    expect(cleared.contextSource).toBeNull();
    expect(cleared.queue.repeatMode).toBe("all");

    // Undo restores the exact prior queue, sections, context, repeatMode, and currentIndex
    const restored = restorePlaybackQueueSnapshot(clearSnapshot);
    expect(restored).toEqual(state);
    expect(restored.queue.currentIndex).toBe(1);
    expect(getCurrentTrackId(restored.queue)).toBe("a2");
    expect(restored.contextSource).toEqual({ kind: "album", label: "Discovery" });
  });

  it("appends Autoplay context tracks ahead of track end so ended handoff advances synchronously", () => {
    const base = startPlaybackQueue(["t1"], "t1", createEmptyPlaybackQueueState(), {
      contextSource: { kind: "album", label: "Single" },
    });
    expect(base.contextTrackIds).toEqual([]);

    const withAutoplay = appendContextTracksToQueue(base, ["t1", "auto-1", "auto-2", "auto-1"], {
      kind: "radio",
      label: "Autoplay",
    });
    expect(withAutoplay.contextTrackIds).toEqual(["auto-1", "auto-2"]);
    expect(withAutoplay.contextSource).toEqual({ kind: "radio", label: "Autoplay" });
    expect(withAutoplay.queue.trackIds).toEqual(["t1", "auto-1", "auto-2"]);

    const afterEnded = advancePlaybackQueue(withAutoplay, "ended");
    expect(getCurrentTrackId(afterEnded.queue)).toBe("auto-1");
    expect(afterEnded.historyTrackIds).toEqual(["t1"]);
    expect(afterEnded.contextTrackIds).toEqual(["auto-2"]);
  });
});
