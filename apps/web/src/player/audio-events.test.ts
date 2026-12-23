import type { RepeatMode, Track } from "@hum/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AudioElementLike,
  MAX_CONSECUTIVE_OFFLINE_SKIPS,
  attachAudioElementListeners,
} from "./audio-events.js";
import { createListeningTracker } from "./listening-tracker.js";
import { type PlaybackAudioSource, createPlaybackDebugLog } from "./playback-log.js";
import {
  MAX_QUEUE_HISTORY_ITEMS,
  type PlaybackQueueState,
  createPlaybackQueueStateFromParts,
} from "./playback-queue.js";
import type { QueuePrewarmScheduler } from "./prewarm-scheduler.js";

function makeTrack(id: string, title = `Track ${id}`): Track {
  return {
    id,
    libraryRootId: "root-1",
    relativePath: `music/${id}.opus`,
    contentHash: `hash-${id}`,
    artworkHash: null,
    codec: "opus",
    bitrateKbps: 128,
    durationSeconds: 180,
    sizeBytes: 3_000_000,
    mtimeMs: 1_700_000_000_000,
    metadata: {
      title,
      artist: "Studio Hum",
      album: "Offline Suite",
      albumArtist: "Studio Hum",
      trackNumber: 1,
      year: 2026,
      genres: ["electronic"],
    },
    preference: "neutral",
    tags: [],
    playCount: 0,
    addedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    missing: false,
  };
}

interface FakeAudioController {
  readonly audio: AudioElementLike;
  readonly callOrder: string[];
  setPaused(paused: boolean): void;
  setEnded(ended: boolean): void;
  setMuted(muted: boolean): void;
  setVolume(volume: number): void;
  setDuration(duration: number): void;
  setReadyState(readyState: number): void;
  setError(code: number | null): void;
  dispatch(type: string): void;
}

function createFakeAudio(callOrder: string[]): FakeAudioController {
  const listeners = new Map<string, Set<{ fn: () => void; once: boolean }>>();
  let src = "";
  let currentTime = 0;
  let duration = 180;
  let paused = false;
  let ended = false;
  let muted = false;
  let volume = 1;
  let readyState = 4;
  let networkState = 1;
  let error: { readonly code: number } | null = null;

  const audio: AudioElementLike = {
    get src() {
      return src;
    },
    set src(value: string) {
      src = value;
      callOrder.push(`audio.src=${value}`);
    },
    get currentTime() {
      return currentTime;
    },
    set currentTime(value: number) {
      currentTime = value;
    },
    get duration() {
      return duration;
    },
    get paused() {
      return paused;
    },
    get ended() {
      return ended;
    },
    get muted() {
      return muted;
    },
    get volume() {
      return volume;
    },
    playbackRate: 1,
    get readyState() {
      return readyState;
    },
    get networkState() {
      return networkState;
    },
    get error() {
      return error;
    },
    load() {
      callOrder.push("audio.load");
    },
    pause() {
      paused = true;
      callOrder.push("audio.pause");
    },
    play() {
      paused = false;
      ended = false;
      callOrder.push("audio.play");
      return Promise.resolve();
    },
    addEventListener(type, listener, options) {
      let bucket = listeners.get(type);
      if (!bucket) {
        bucket = new Set();
        listeners.set(type, bucket);
      }
      bucket.add({ fn: listener, once: Boolean(options?.once) });
    },
    removeEventListener(type, listener) {
      const bucket = listeners.get(type);
      if (!bucket) {
        return;
      }
      for (const entry of bucket) {
        if (entry.fn === listener) {
          bucket.delete(entry);
        }
      }
    },
  };

  return {
    audio,
    callOrder,
    setPaused(next) {
      paused = next;
    },
    setEnded(next) {
      ended = next;
    },
    setMuted(next) {
      muted = next;
    },
    setVolume(next) {
      volume = next;
    },
    setDuration(next) {
      duration = next;
    },
    setReadyState(next) {
      readyState = next;
    },
    setError(code) {
      error = code === null ? null : { code };
      networkState = code === null ? 1 : 3;
    },
    dispatch(type) {
      const bucket = listeners.get(type);
      if (!bucket) {
        return;
      }
      for (const entry of Array.from(bucket)) {
        if (entry.once) {
          bucket.delete(entry);
        }
        entry.fn();
      }
    },
  };
}

function createHarness(options: {
  readonly trackIds: readonly string[];
  readonly manualTrackIds?: readonly string[];
  readonly currentIndex?: number;
  readonly repeatMode?: RepeatMode;
  readonly online?: boolean;
  readonly offlineWithoutSw?: boolean;
  readonly resolveOfflineAudioUrl?: (trackId: string) => Promise<string | null>;
  readonly onAudioPaused?: () => void;
  readonly watchdogIntervalMs?: number;
  readonly watchdogMaxStallTicks?: number;
}) {
  const callOrder: string[] = [];
  const fake = createFakeAudio(callOrder);
  const tracks = new Map<string, Track>();
  for (const id of [...options.trackIds, ...(options.manualTrackIds ?? [])]) {
    tracks.set(id, makeTrack(id));
  }

  const initialIndex = options.currentIndex ?? 0;
  let queueState: PlaybackQueueState = createPlaybackQueueStateFromParts({
    historyTrackIds: options.trackIds.slice(0, initialIndex),
    currentTrackId: options.trackIds[initialIndex] ?? null,
    manualTrackIds: options.manualTrackIds ?? [],
    contextTrackIds: options.trackIds.slice(initialIndex + 1),
    originalContextTrackIds: [...options.trackIds],
    contextSource: { kind: "album", label: "Offline Suite" },
    shuffled: false,
    repeatMode: options.repeatMode ?? "off",
  });

  let loadedTrackId: string | null = options.trackIds[options.currentIndex ?? 0] ?? null;
  let loadNonce = 1;
  let offlineFallbackTriedTrack: string | null = null;
  let activeBlobUrl: string | null = null;
  let activeSource: PlaybackAudioSource = "sw-or-network";
  let lastKnownTime = 0;
  let consecutiveOfflineSkips = 0;
  let clockMs = 10_000;

  const tracker = createListeningTracker({ now: () => clockMs });
  if (loadedTrackId) {
    tracker.selectTrack(loadedTrackId);
    tracker.onPlay();
    tracker.onPlaying();
    clockMs += 15_000;
  }

  const playbackLog = createPlaybackDebugLog({
    now: () => new Date(clockMs).toISOString(),
  });
  const prewarmScheduler: QueuePrewarmScheduler = {
    schedule: vi.fn(),
    cancel: vi.fn(),
    dispose: vi.fn(),
  };

  const setMediaSessionTrack = vi.fn((track: Track | null) => {
    callOrder.push(`mediaSession=${track?.id ?? "null"}`);
  });
  const commitQueueState = vi.fn((next: PlaybackQueueState) => {
    queueState = next;
    callOrder.push(`commitQueueState=${next.queue.currentIndex}`);
  });
  const emitPlayEvent = vi.fn();
  const setIsPlaying = vi.fn();
  const setIsBuffering = vi.fn();
  const setCurrentTime = vi.fn();
  const setDuration = vi.fn();
  const setErrorMessage = vi.fn();
  const setStatusNotice = vi.fn();
  const revokeActiveBlobUrl = vi.fn(() => {
    activeBlobUrl = null;
  });

  const cleanup = attachAudioElementListeners({
    audio: fake.audio,
    getLoadedTrackId: () => loadedTrackId,
    setLoadedTrackId: (id) => {
      loadedTrackId = id;
      callOrder.push(`loadedTrackId=${id ?? "null"}`);
    },
    getQueueState: () => queueState,
    getTrackById: (id) => tracks.get(id) ?? null,
    getTrackStreamUrl: (id) => `/api/tracks/${id}/stream`,
    getLoadNonce: () => loadNonce,
    advanceLoadNonce: () => {
      loadNonce += 1;
      callOrder.push(`loadNonce=${loadNonce}`);
      return loadNonce;
    },
    getListeningTracker: () => tracker,
    getOfflineFallbackTriedTrack: () => offlineFallbackTriedTrack,
    setOfflineFallbackTriedTrack: (id) => {
      offlineFallbackTriedTrack = id;
    },
    resolveOfflineAudioUrl: () => options.resolveOfflineAudioUrl,
    setActiveBlobUrl: (url) => {
      activeBlobUrl = url;
    },
    getActiveSource: () => activeSource,
    setActiveSource: (src) => {
      activeSource = src;
    },
    getLastKnownTime: () => lastKnownTime,
    setLastKnownTime: (sec) => {
      lastKnownTime = sec;
    },
    setMediaSessionTrack,
    commitQueueState,
    setIsPlaying,
    setIsBuffering,
    setCurrentTime,
    setDuration,
    setErrorMessage,
    setStatusNotice,
    getConsecutiveOfflineSkips: () => consecutiveOfflineSkips,
    incrementConsecutiveOfflineSkips: () => {
      consecutiveOfflineSkips += 1;
      return consecutiveOfflineSkips;
    },
    resetConsecutiveOfflineSkips: () => {
      consecutiveOfflineSkips = 0;
    },
    emitPlayEvent,
    revokeActiveBlobUrl,
    prewarmScheduler,
    startPlayback: (el) => {
      void el.play();
    },
    onAudioPaused: options.onAudioPaused,
    isOnline: () => options.online ?? true,
    isOfflineWithoutSwController: () => options.offlineWithoutSw ?? false,
    playbackLog,
    now: () => clockMs,
    watchdogIntervalMs: options.watchdogIntervalMs,
    watchdogMaxStallTicks: options.watchdogMaxStallTicks,
  });

  return {
    fake,
    callOrder,
    playbackLog,
    tracker,
    setMediaSessionTrack,
    commitQueueState,
    emitPlayEvent,
    setIsPlaying,
    setErrorMessage,
    setStatusNotice,
    getLoadedTrackId: () => loadedTrackId,
    getLoadNonce: () => loadNonce,
    getQueueState: () => queueState,
    getActiveBlobUrl: () => activeBlobUrl,
    getActiveSource: () => activeSource,
    getConsecutiveOfflineSkips: () => consecutiveOfflineSkips,
    advanceClock(ms: number) {
      clockMs += ms;
    },
    cleanup,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("audio-events synchronous ended handoff, offline auto-skip & watchdog", () => {
  it("synchronously assigns audio.src, loads, and calls audio.play() BEFORE commitQueueState on ended", () => {
    const h = createHarness({
      trackIds: ["trk-1", "trk-2", "trk-3"],
      online: false,
      offlineWithoutSw: false, // SW controller is active in Airplane Mode
    });

    h.fake.dispatch("ended");

    const srcIdx = h.callOrder.indexOf("audio.src=/api/tracks/trk-2/stream");
    const loadIdx = h.callOrder.indexOf("audio.load");
    const playIdx = h.callOrder.indexOf("audio.play");
    const commitIdx = h.callOrder.indexOf("commitQueueState=1");

    expect(srcIdx).toBeGreaterThan(-1);
    expect(loadIdx).toBeGreaterThan(srcIdx);
    expect(playIdx).toBeGreaterThan(loadIdx);
    expect(commitIdx).toBeGreaterThan(playIdx);

    expect(h.getLoadedTrackId()).toBe("trk-2");
    expect(h.getLoadNonce()).toBe(2);
    expect(h.getActiveSource()).toBe("sw-or-network");
    expect(h.setMediaSessionTrack).toHaveBeenCalledWith(expect.objectContaining({ id: "trk-2" }));
    expect(h.emitPlayEvent).toHaveBeenCalledWith(
      expect.objectContaining({ trackId: "trk-1", completed: true }),
    );
    expect(h.tracker.getActiveTrackId()).toBe("trk-2");

    h.cleanup();
  });

  it("suppresses duplicate and cascading ended events within the debounce window", () => {
    const h = createHarness({
      trackIds: ["trk-1", "trk-2", "trk-3", "trk-4"],
      online: false,
      offlineWithoutSw: false,
    });

    // First ended transitions trk-1 -> trk-2
    h.fake.dispatch("ended");
    expect(h.getLoadedTrackId()).toBe("trk-2");
    expect(h.getQueueState().queue.currentIndex).toBe(1);

    // Immediate cascading ended (50ms later) must be suppressed, NOT jump to trk-3!
    h.advanceClock(50);
    h.fake.dispatch("ended");
    expect(h.getLoadedTrackId()).toBe("trk-2");
    expect(h.getQueueState().queue.currentIndex).toBe(1);
    expect(h.commitQueueState).toHaveBeenCalledTimes(1);

    // Once trk-2 plays past the cascade window, a genuine ended advances cleanly to trk-3.
    h.advanceClock(2000);
    h.fake.dispatch("ended");
    expect(h.getLoadedTrackId()).toBe("trk-3");
    expect(h.getQueueState().queue.currentIndex).toBe(2);

    const suppressed = h.playbackLog
      .getEntries()
      .filter((entry) => entry.event === "ended" && entry.detail?.startsWith("suppressed:"));
    expect(suppressed).toHaveLength(1);

    h.cleanup();
  });

  it("falls back to async Blob URL on ended only when offline without a Service Worker controller", async () => {
    const resolveOfflineAudioUrl = vi.fn(async (trackId: string) =>
      trackId === "trk-2" ? "blob:hum/trk-2" : null,
    );
    const h = createHarness({
      trackIds: ["trk-1", "trk-2"],
      online: false,
      offlineWithoutSw: true,
      resolveOfflineAudioUrl,
    });

    h.fake.dispatch("ended");
    expect(resolveOfflineAudioUrl).toHaveBeenCalledWith("trk-2");
    expect(h.getActiveSource()).toBe("blob");

    await vi.waitFor(() => {
      expect(h.fake.audio.src).toBe("blob:hum/trk-2");
    });
    expect(h.getActiveBlobUrl()).toBe("blob:hum/trk-2");

    h.cleanup();
  });

  it("auto-skips uncached tracks when offline and stops cleanly at the consecutive-skip guard", async () => {
    const h = createHarness({
      trackIds: ["t1", "t2", "t3", "t4", "t5", "t6", "t7"],
      online: false,
      offlineWithoutSw: false,
      resolveOfflineAudioUrl: async () => null,
    });

    // Simulate each uncached track firing error in Airplane Mode.
    for (let i = 0; i < MAX_CONSECUTIVE_OFFLINE_SKIPS; i += 1) {
      h.fake.setError(4);
      h.fake.dispatch("error");
      await Promise.resolve();
      await Promise.resolve();
    }

    expect(h.getConsecutiveOfflineSkips()).toBe(MAX_CONSECUTIVE_OFFLINE_SKIPS);
    expect(h.getLoadedTrackId()).toBe("t6");
    expect(h.setStatusNotice).toHaveBeenCalledWith("Skipped uncached track");

    // 6th consecutive error hits the guard (min(7, 5) === 5) and stops cleanly without infinite loop.
    h.fake.setError(4);
    h.fake.dispatch("error");
    await Promise.resolve();
    await Promise.resolve();

    expect(h.getLoadedTrackId()).toBe("t6");
    expect(h.setErrorMessage).toHaveBeenCalledWith("No cached tracks available offline");
    expect(h.setIsPlaying).toHaveBeenLastCalledWith(false);

    h.cleanup();
  });

  it("caps consecutive offline skips at queueLength when queueLength < 5 with repeat all", async () => {
    const h = createHarness({
      trackIds: ["t1", "t2", "t3"],
      repeatMode: "all",
      online: false,
      offlineWithoutSw: false,
      resolveOfflineAudioUrl: async () => null,
    });

    for (let i = 0; i < 4; i += 1) {
      h.fake.setError(4);
      h.fake.dispatch("error");
      await Promise.resolve();
      await Promise.resolve();
    }

    expect(h.getConsecutiveOfflineSkips()).toBe(3);
    expect(h.setErrorMessage).toHaveBeenCalledWith("No cached tracks available offline");

    h.cleanup();
  });

  it("resets consecutive offline skip counter once a cached track begins playing", async () => {
    const h = createHarness({
      trackIds: ["uncached-1", "cached-2", "uncached-3"],
      online: false,
      offlineWithoutSw: false,
      resolveOfflineAudioUrl: async () => null,
    });

    h.fake.setError(4);
    h.fake.dispatch("error");
    await Promise.resolve();
    await Promise.resolve();

    expect(h.getLoadedTrackId()).toBe("cached-2");
    expect(h.getConsecutiveOfflineSkips()).toBe(1);

    h.fake.setError(null);
    h.fake.dispatch("playing");
    expect(h.getConsecutiveOfflineSkips()).toBe(0);

    h.cleanup();
  });

  it("triggers one bounded watchdog recovery when currentTime freezes while playing", () => {
    vi.useFakeTimers();
    const h = createHarness({
      trackIds: ["trk-1", "trk-2"],
      watchdogIntervalMs: 1000,
      watchdogMaxStallTicks: 2,
    });

    h.fake.audio.src = "/api/tracks/trk-1/stream";
    h.fake.audio.currentTime = 42.5;
    h.fake.setPaused(false);
    h.fake.setEnded(false);

    h.fake.dispatch("timeupdate");
    h.fake.dispatch("playing");

    // First stall tick (currentTime unchanged at 42.5): no recovery yet.
    vi.advanceTimersByTime(1000);
    expect(h.callOrder.filter((item) => item === "audio.load")).toHaveLength(0);

    // Second consecutive stall tick: triggers one clean recovery (load + seek on loadedmetadata + play).
    vi.advanceTimersByTime(1000);
    expect(h.callOrder.filter((item) => item === "audio.load")).toHaveLength(1);
    expect(h.callOrder.filter((item) => item === "audio.play")).toHaveLength(1);

    // Simulate reload resetting currentTime to 0, then loadedmetadata restoring 42.5s.
    h.fake.audio.currentTime = 0;
    h.fake.dispatch("loadedmetadata");
    expect(h.fake.audio.currentTime).toBe(42.5);

    // Further frozen ticks on the SAME loadNonce must NOT loop recovery.
    vi.advanceTimersByTime(5000);
    expect(h.callOrder.filter((item) => item === "audio.load")).toHaveLength(1);

    const recoveryEntries = h.playbackLog
      .getEntries()
      .filter((entry) => entry.event === "watchdog-recover");
    expect(recoveryEntries).toHaveLength(1);
    expect(recoveryEntries[0]?.detail).toBe("seek=42.50s");

    h.cleanup();
  });

  it("does not trigger watchdog recovery when currentTime advances or when paused", () => {
    vi.useFakeTimers();
    const h = createHarness({
      trackIds: ["trk-1"],
      watchdogIntervalMs: 1000,
      watchdogMaxStallTicks: 2,
    });

    h.fake.audio.src = "/api/tracks/trk-1/stream";
    h.fake.audio.currentTime = 1;
    h.fake.dispatch("playing");

    // Advance currentTime each tick -> no recovery.
    h.fake.audio.currentTime = 2;
    vi.advanceTimersByTime(1000);
    h.fake.audio.currentTime = 3;
    vi.advanceTimersByTime(1000);
    h.fake.audio.currentTime = 4;
    vi.advanceTimersByTime(1000);
    expect(h.callOrder.filter((item) => item === "audio.load")).toHaveLength(0);

    // Pause -> watchdog stops and never recovers.
    h.fake.setPaused(true);
    h.fake.dispatch("pause");
    vi.advanceTimersByTime(5000);
    expect(h.callOrder.filter((item) => item === "audio.load")).toHaveLength(0);

    // Diagnostics events stalled, suspend, emptied are recorded in playbackLog.
    h.fake.dispatch("stalled");
    h.fake.dispatch("suspend");
    h.fake.dispatch("emptied");
    const loggedTypes = h.playbackLog.getEntries().map((entry) => entry.event);
    expect(loggedTypes).toContain("stalled");
    expect(loggedTypes).toContain("suspend");
    expect(loggedTypes).toContain("emptied");

    h.cleanup();
  });

  it("synchronously hands off across Next in Queue -> Continue Playing From and at max History cap", () => {
    const historyIds = Array.from({ length: MAX_QUEUE_HISTORY_ITEMS }, (_, i) => `hist-${i + 1}`);
    const h = createHarness({
      trackIds: [...historyIds, "cur-1", "ctx-1"],
      manualTrackIds: ["manual-1"],
      currentIndex: historyIds.length,
      online: true,
      offlineWithoutSw: false,
    });

    // 1. Synchronous ended handoff from cur-1 -> manual-1 (even at MAX_QUEUE_HISTORY_ITEMS cap!)
    h.fake.dispatch("ended");
    expect(h.getLoadedTrackId()).toBe("manual-1");
    expect(h.getQueueState().manualTrackIds).toEqual([]);
    expect(h.getQueueState().contextTrackIds).toEqual(["ctx-1"]);
    const manualSrcIdx = h.callOrder.indexOf("audio.src=/api/tracks/manual-1/stream");
    const manualPlayIdx = h.callOrder.indexOf("audio.play");
    expect(manualSrcIdx).toBeGreaterThan(-1);
    expect(manualPlayIdx).toBeGreaterThan(manualSrcIdx);

    // 2. Synchronous ended handoff from manual-1 (Next in Queue) -> ctx-1 (Continue Playing From)
    h.advanceClock(2000);
    h.fake.dispatch("ended");
    expect(h.getLoadedTrackId()).toBe("ctx-1");
    expect(h.getQueueState().contextTrackIds).toEqual([]);
    const ctxSrcIdx = h.callOrder.indexOf("audio.src=/api/tracks/ctx-1/stream");
    const ctxPlayIdx = h.callOrder.lastIndexOf("audio.play");
    expect(ctxSrcIdx).toBeGreaterThan(manualPlayIdx);
    expect(ctxPlayIdx).toBeGreaterThan(ctxSrcIdx);

    h.cleanup();
  });

  it("calls onAudioPaused on manual pause (ended === false) but ignores natural end-of-track pause (ended === true)", () => {
    const onAudioPaused = vi.fn();
    const h = createHarness({
      trackIds: ["trk-1", "trk-2"],
      onAudioPaused,
    });

    // Manual pause while track is still mid-playback -> cancels active crossfade
    h.fake.audio.currentTime = 45;
    h.fake.setPaused(true);
    h.fake.setEnded(false);
    h.fake.dispatch("pause");
    expect(onAudioPaused).toHaveBeenCalledTimes(1);

    // Browser end-of-track pause fired immediately before `ended` -> must NOT cancel crossfade
    h.fake.audio.currentTime = 180;
    h.fake.setPaused(true);
    h.fake.setEnded(true);
    h.fake.dispatch("pause");
    expect(onAudioPaused).toHaveBeenCalledTimes(1);

    h.cleanup();
  });

  it("pauses ListeningTracker on volumechange when muted or volume = 0 and resumes on unmute", () => {
    const h = createHarness({
      trackIds: ["trk-1", "trk-2"],
    });

    // Reset tracker cleanly on trk-1 starting from 0s
    h.tracker.selectTrack("trk-1", 180);
    h.fake.audio.currentTime = 0;
    h.fake.setMuted(true);
    h.fake.setVolume(0.8);
    h.fake.dispatch("volumechange");
    h.fake.dispatch("play");
    h.fake.dispatch("playing");

    // 40s muted playback -> 0s accumulated
    h.advanceClock(40_000);
    h.fake.audio.currentTime = 40;
    h.fake.dispatch("timeupdate");
    expect(h.tracker.getAccumulatedSeconds()).toBe(0);

    // Unmute with volume = 0 -> still 0s accumulated
    h.fake.setMuted(false);
    h.fake.setVolume(0);
    h.fake.dispatch("volumechange");
    h.advanceClock(20_000);
    h.fake.audio.currentTime = 60;
    h.fake.dispatch("timeupdate");
    expect(h.tracker.getAccumulatedSeconds()).toBe(0);

    // Raise volume > 0 -> resumes tracking accurately for 30s
    h.fake.setVolume(0.9);
    h.fake.dispatch("volumechange");
    h.advanceClock(30_000);
    h.fake.audio.currentTime = 90;
    h.fake.dispatch("timeupdate");
    expect(h.tracker.getAccumulatedSeconds()).toBe(30);

    // Mute again for the remainder of the track -> ended flushes ONLY the 30 audible seconds
    h.fake.setMuted(true);
    h.fake.dispatch("volumechange");
    h.advanceClock(90_000);
    h.fake.audio.currentTime = 180;
    h.fake.dispatch("timeupdate");
    h.fake.dispatch("ended");

    expect(h.emitPlayEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        trackId: "trk-1",
        listenedSeconds: 30,
        completed: true,
      }),
    );

    // Next track (trk-2) plays completely muted -> ended emits null (0 listened seconds)
    h.emitPlayEvent.mockClear();
    h.fake.audio.currentTime = 0;
    h.fake.dispatch("playing");
    h.advanceClock(180_000);
    h.fake.audio.currentTime = 180;
    h.fake.dispatch("timeupdate");
    h.fake.dispatch("ended");
    expect(h.emitPlayEvent).toHaveBeenCalledWith(null);

    h.cleanup();
  });
});
