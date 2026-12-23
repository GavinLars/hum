import type { DjSet, Track } from "@hum/domain";
import { describe, expect, it, vi } from "vitest";
import { type AudioElementLike, attachAudioElementListeners } from "./audio-events.js";
import { createListeningTracker } from "./listening-tracker.js";
import { type PlaybackAudioSource, createPlaybackDebugLog } from "./playback-log.js";
import {
  type PlaybackQueueState,
  appendContextTracksToQueue,
  createPlaybackQueueStateFromParts,
  getCurrentTrackId,
} from "./playback-queue.js";
import type { QueuePrewarmScheduler } from "./prewarm-scheduler.js";
import {
  addSetTracksToMap,
  collectRecentDjTrackIds,
  filterPlayableDjTracks,
  isEarlyDjSkip,
  shouldPrefetchNextDjSet,
} from "./use-dj-session.js";

function makeTrack(id: string): Track {
  return {
    id,
    libraryRootId: "root-1",
    relativePath: `${id}.opus`,
    contentHash: `hash-${id}`,
    artworkHash: null,
    codec: "opus",
    bitrateKbps: 160,
    durationSeconds: 180,
    sizeBytes: 3_500_000,
    mtimeMs: 1_700_000_000_000,
    metadata: {
      title: `Track ${id}`,
      artist: "DJ Artist",
      album: "DJ Album",
      albumArtist: "DJ Artist",
      trackNumber: 1,
      year: 2026,
      genres: ["electronic"],
    },
    preference: "neutral",
    tags: ["late-night"],
    playCount: 0,
    addedAt: "2026-12-22T00:00:00.000Z",
    updatedAt: "2026-12-22T00:00:00.000Z",
    missing: false,
    contentRating: "clean",
    contentRatingSource: "manual",
    cleanVariantKind: null,
  };
}

function createFakeAudio(): AudioElementLike & {
  dispatch(type: string): void;
  readonly playCalls: number;
  readonly assignedSrcs: string[];
} {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  let currentSrc = "";
  let playCalls = 0;
  const assignedSrcs: string[] = [];

  const audio: AudioElementLike & {
    dispatch(type: string): void;
    readonly playCalls: number;
    readonly assignedSrcs: string[];
  } = {
    get src() {
      return currentSrc;
    },
    set src(value: string) {
      currentSrc = value;
      assignedSrcs.push(value);
    },
    currentTime: 180,
    duration: 180,
    paused: false,
    ended: false,
    muted: false,
    volume: 1,
    error: null,
    readyState: 4,
    networkState: 1,
    playbackRate: 1,
    get playCalls() {
      return playCalls;
    },
    get assignedSrcs() {
      return assignedSrcs;
    },
    load: vi.fn(),
    play: vi.fn(() => {
      playCalls += 1;
      return Promise.resolve();
    }),
    pause: vi.fn(),
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type: string) {
      const event = new Event(type);
      for (const listener of listeners.get(type) ?? []) {
        if (typeof listener === "function") {
          listener(event);
        } else {
          listener.handleEvent(event);
        }
      }
    },
  };
  return audio;
}

describe("useDjSession helpers & synchronous iOS ended chapter handoff", () => {
  it("triggers pre-fetch before the final chapter track ends and classifies early skips (< 30s) accurately", () => {
    expect(
      shouldPrefetchNextDjSet({
        active: true,
        isOnline: true,
        isAuthenticated: true,
        currentTrackId: "t-2",
        activeSetId: "set-1",
        repeatMode: "off",
        remainingContextCount: 1,
      }),
    ).toBe(true);

    expect(
      shouldPrefetchNextDjSet({
        active: true,
        isOnline: true,
        isAuthenticated: true,
        currentTrackId: "t-1",
        activeSetId: "set-1",
        repeatMode: "off",
        remainingContextCount: 2,
      }),
    ).toBe(false);

    expect(
      shouldPrefetchNextDjSet({
        active: true,
        isOnline: true,
        isAuthenticated: true,
        currentTrackId: "t-2",
        activeSetId: "set-1",
        repeatMode: "one",
        remainingContextCount: 0,
      }),
    ).toBe(false);

    expect(isEarlyDjSkip(12, 200)).toBe(true);
    expect(isEarlyDjSkip(29.5, 200)).toBe(true);
    expect(isEarlyDjSkip(30, 200)).toBe(false);
    expect(isEarlyDjSkip(16, 30)).toBe(false); // > 50% of a short 30s interlude
  });

  it("hands off synchronously on <audio> ended from Chapter 1 last track to pre-fetched Chapter 2 first track with zero async gap", () => {
    const set1: DjSet = {
      setId: "set-1",
      kind: "time_of_day_vibe",
      headline: "Late-Night Chill Flow",
      subtitle: "Late Night atmosphere for after-hours listening",
      vibeSlug: "late-night",
      trackIds: ["c1-t1", "c1-t2", "c1-t3"],
    };
    const set2: DjSet = {
      setId: "set-2",
      kind: "energy_lift",
      headline: "Energy Lift",
      subtitle: "Stepping up tempo and punch track by track",
      vibeSlug: "hype",
      trackIds: ["c2-t1", "c2-t2", "c2-t3"],
    };

    const tracksById = new Map<string, Track>([
      ["c1-t1", makeTrack("c1-t1")],
      ["c1-t2", makeTrack("c1-t2")],
      ["c1-t3", makeTrack("c1-t3")],
      ["c2-t1", makeTrack("c2-t1")],
      ["c2-t2", makeTrack("c2-t2")],
      ["c2-t3", makeTrack("c2-t3")],
    ]);

    // Playing final track of Chapter 1 (remainingContextCount = 0 -> triggers pre-fetch)
    let queueState: PlaybackQueueState = createPlaybackQueueStateFromParts({
      historyTrackIds: ["c1-t1", "c1-t2"],
      currentTrackId: "c1-t3",
      manualTrackIds: [],
      contextTrackIds: [],
      originalContextTrackIds: ["c1-t1", "c1-t2", "c1-t3"],
      contextSource: { kind: "dj", label: "hum DJ" },
      shuffled: false,
      repeatMode: "off",
    });

    let chaptersMap = addSetTracksToMap(new Map(), set1, set1.trackIds);

    expect(collectRecentDjTrackIds("c1-t3", queueState)).toEqual(["c1-t3", "c1-t2", "c1-t1"]);

    // Pre-fetch completes while c1-t3 is still playing: appends Chapter 2 into contextTrackIds
    chaptersMap = addSetTracksToMap(chaptersMap, set2, set2.trackIds);
    queueState = appendContextTracksToQueue(queueState, set2.trackIds, {
      kind: "dj",
      label: "hum DJ",
    });

    const audio = createFakeAudio();
    let loadedTrackId: string | null = "c1-t3";
    let loadNonce = 1;
    let activeSource: PlaybackAudioSource = "sw-or-network";
    let lastKnownTime = 180;
    const tracker = createListeningTracker();
    tracker.selectTrack("c1-t3", 180);

    const prewarmScheduler: QueuePrewarmScheduler = {
      schedule: vi.fn(),
      cancel: vi.fn(),
      dispose: vi.fn(),
    };

    const detach = attachAudioElementListeners({
      audio,
      getLoadedTrackId: () => loadedTrackId,
      setLoadedTrackId: (id) => {
        loadedTrackId = id;
      },
      getQueueState: () => queueState,
      getTrackById: (id) => tracksById.get(id) ?? null,
      getTrackStreamUrl: (id) => `/api/tracks/${id}/stream`,
      getLoadNonce: () => loadNonce,
      advanceLoadNonce: () => {
        loadNonce += 1;
        return loadNonce;
      },
      getListeningTracker: () => tracker,
      getOfflineFallbackTriedTrack: () => null,
      setOfflineFallbackTriedTrack: vi.fn(),
      resolveOfflineAudioUrl: () => undefined,
      setActiveBlobUrl: vi.fn(),
      getActiveSource: () => activeSource,
      setActiveSource: (src) => {
        activeSource = src;
      },
      getLastKnownTime: () => lastKnownTime,
      setLastKnownTime: (sec) => {
        lastKnownTime = sec;
      },
      setMediaSessionTrack: vi.fn(),
      commitQueueState: (next) => {
        queueState = next;
      },
      setIsPlaying: vi.fn(),
      setIsBuffering: vi.fn(),
      setCurrentTime: vi.fn(),
      setDuration: vi.fn(),
      setErrorMessage: vi.fn(),
      setStatusNotice: vi.fn(),
      getConsecutiveOfflineSkips: () => 0,
      incrementConsecutiveOfflineSkips: () => 1,
      resetConsecutiveOfflineSkips: vi.fn(),
      emitPlayEvent: vi.fn(),
      revokeActiveBlobUrl: vi.fn(),
      prewarmScheduler,
      startPlayback: (target) => {
        void target.play();
      },
      playbackLog: createPlaybackDebugLog(),
    });

    try {
      // Fire <audio> ended: must transition SYNCHRONOUSLY to c2-t1 with zero awaits!
      audio.dispatch("ended");

      expect(getCurrentTrackId(queueState.queue)).toBe("c2-t1");
      expect(loadedTrackId).toBe("c2-t1");
      expect(audio.assignedSrcs).toEqual(["/api/tracks/c2-t1/stream"]);
      expect(audio.playCalls).toBe(1);
      expect(chaptersMap.get("c2-t1")?.setId).toBe("set-2");
      expect(chaptersMap.get("c2-t1")?.headline).toBe("Energy Lift");
      // Non-DJ manually queued tracks are absent from chaptersMap so they never pollute dj_feedback
      expect(chaptersMap.get("manual-guest-track")).toBeUndefined();
    } finally {
      detach();
    }
  });

  it("filters DJ response tracks fail-closed when FamilyMode is active", () => {
    const cleanTrack = makeTrack("dj-clean");
    const explicitUncleaned: Track = {
      ...makeTrack("dj-explicit-raw"),
      contentRating: "explicit",
      cleanVariantKind: null,
    };
    const explicitCleaned: Track = {
      ...makeTrack("dj-explicit-cleaned"),
      contentRating: "explicit",
      cleanVariantKind: "generated_audio",
    };

    const all = [cleanTrack, explicitUncleaned, explicitCleaned];
    expect(filterPlayableDjTracks(all, false).map((t) => t.id)).toEqual([
      "dj-clean",
      "dj-explicit-raw",
      "dj-explicit-cleaned",
    ]);
    expect(filterPlayableDjTracks(all, true).map((t) => t.id)).toEqual([
      "dj-clean",
      "dj-explicit-cleaned",
    ]);
  });
});
