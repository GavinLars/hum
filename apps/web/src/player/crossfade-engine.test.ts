import {
  type ContentRating,
  FLAT_EQ_BANDS,
  type RepeatMode,
  type StreamAudioVariant,
  type Track,
  type TrackAudioAnalysis,
} from "@hum/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachAudioElementListeners } from "./audio-events.js";
import {
  type CrossfadeAudioElement,
  type CrossfadeDeckPromotion,
  type CrossfadeWebAudioBridge,
  MAX_CROSSFADE_TRACK_RATIO,
  computeCrossfadePlan,
  computeIncomingLoudnessScale,
  createDesktopCrossfadeEngine,
  createSwappableAudioAdapter,
  resolveCrossfadeNextCandidate,
} from "./crossfade-engine.js";
import { type FlushedPlayEvent, createListeningTracker } from "./listening-tracker.js";
import { type PlaybackAudioSource, createPlaybackDebugLog } from "./playback-log.js";
import { type PlaybackQueueState, createPlaybackQueueStateFromParts } from "./playback-queue.js";
import type { QueuePrewarmScheduler } from "./prewarm-scheduler.js";
import type { SleepTimerMode } from "./use-sleep-timer.js";

function makeTrack(
  id: string,
  overrides?: {
    readonly durationSeconds?: number;
    readonly contentRating?: ContentRating;
    readonly cleanVariantKind?: "linked_track" | "generated_audio" | null;
  },
): Track {
  return {
    id,
    libraryRootId: "root-1",
    relativePath: `music/${id}.opus`,
    contentHash: `hash-${id}`,
    artworkHash: null,
    codec: "opus",
    bitrateKbps: 128,
    durationSeconds: overrides?.durationSeconds ?? 180,
    sizeBytes: 3_000_000,
    mtimeMs: 1_700_000_000_000,
    metadata: {
      title: `Track ${id}`,
      artist: "Studio Hum",
      album: "Crossfade Suite",
      albumArtist: "Studio Hum",
      trackNumber: 1,
      year: 2026,
      genres: ["electronic"],
    },
    preference: "neutral",
    tags: [],
    playCount: 0,
    contentRating: overrides?.contentRating ?? "clean",
    cleanVariantKind: overrides?.cleanVariantKind ?? null,
    addedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    missing: false,
  };
}

interface FakeDeckController {
  readonly label: string;
  readonly audio: CrossfadeAudioElement;
  readonly calls: string[];
  setCurrentTime(seconds: number): void;
  setDuration(seconds: number): void;
  setReadyState(readyState: number): void;
  setPaused(paused: boolean): void;
  setEnded(ended: boolean): void;
  setPlayFailure(err: Error | null): void;
  dispatch(type: string): void;
  listenerCount(type?: string): number;
}

function createFakeDeck(label: string, durationSeconds = 180): FakeDeckController {
  const listeners = new Map<string, Set<{ fn: () => void; once: boolean }>>();
  const calls: string[] = [];
  let src = "";
  let currentTime = 0;
  let duration = durationSeconds;
  let paused = true;
  let ended = false;
  let readyState = 4;
  let volume = 0.9;
  let muted = false;
  let playError: Error | null = null;

  const audio: CrossfadeAudioElement = {
    get src() {
      return src;
    },
    set src(value: string) {
      src = value;
      calls.push(`${label}.src=${value}`);
    },
    get currentTime() {
      return currentTime;
    },
    set currentTime(value: number) {
      currentTime = value;
      calls.push(`${label}.currentTime=${value.toFixed(2)}`);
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
    playbackRate: 1,
    get readyState() {
      return readyState;
    },
    networkState: 1,
    error: null,
    get volume() {
      return volume;
    },
    set volume(value: number) {
      volume = value;
    },
    get muted() {
      return muted;
    },
    set muted(value: boolean) {
      muted = value;
    },
    load() {
      calls.push(`${label}.load`);
    },
    pause() {
      paused = true;
      calls.push(`${label}.pause`);
    },
    play() {
      calls.push(`${label}.play`);
      if (playError) {
        return Promise.reject(playError);
      }
      paused = false;
      ended = false;
      return Promise.resolve();
    },
    removeAttribute(attr: string) {
      if (attr === "src") {
        src = "";
      }
    },
    addEventListener(type, listener, options) {
      let bucket = listeners.get(type);
      if (!bucket) {
        bucket = new Set();
        listeners.set(type, bucket);
      }
      bucket.add({ fn: listener, once: options?.once === true });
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
    label,
    audio,
    calls,
    setCurrentTime(seconds: number) {
      currentTime = seconds;
    },
    setDuration(seconds: number) {
      duration = seconds;
    },
    setReadyState(next: number) {
      readyState = next;
    },
    setPaused(next: boolean) {
      paused = next;
    },
    setEnded(next: boolean) {
      ended = next;
    },
    setPlayFailure(err: Error | null) {
      playError = err;
    },
    dispatch(type: string) {
      const bucket = listeners.get(type);
      if (!bucket) {
        return;
      }
      for (const entry of [...bucket]) {
        if (entry.once) {
          bucket.delete(entry);
        }
        entry.fn();
      }
    },
    listenerCount(type?: string) {
      if (type !== undefined) {
        return listeners.get(type)?.size ?? 0;
      }
      let total = 0;
      for (const bucket of listeners.values()) {
        total += bucket.size;
      }
      return total;
    },
  };
}

function createQueue(
  trackIds: readonly string[],
  currentIndex = 0,
  repeatMode: RepeatMode = "off",
): PlaybackQueueState {
  return createPlaybackQueueStateFromParts({
    historyTrackIds: trackIds.slice(0, currentIndex),
    currentTrackId: trackIds[currentIndex] ?? null,
    manualTrackIds: [],
    contextTrackIds: trackIds.slice(currentIndex + 1),
    originalContextTrackIds: trackIds.slice(currentIndex + 1),
    shuffled: false,
    repeatMode,
    contextSource: null,
  });
}

function createFakeWebAudioBridge() {
  const attachDualDecks = vi.fn<CrossfadeWebAudioBridge<CrossfadeAudioElement>["attachDualDecks"]>(
    () => true,
  );
  const scheduleCrossfade = vi.fn<
    CrossfadeWebAudioBridge<CrossfadeAudioElement>["scheduleCrossfade"]
  >(() => true);
  const completeCrossfade =
    vi.fn<CrossfadeWebAudioBridge<CrossfadeAudioElement>["completeCrossfade"]>();
  const cancelCrossfade =
    vi.fn<CrossfadeWebAudioBridge<CrossfadeAudioElement>["cancelCrossfade"]>();
  const bridge: CrossfadeWebAudioBridge<CrossfadeAudioElement> = {
    attachDualDecks,
    scheduleCrossfade,
    completeCrossfade,
    cancelCrossfade,
  };
  return {
    bridge,
    attachDualDecks,
    scheduleCrossfade,
    completeCrossfade,
    cancelCrossfade,
  };
}

function makeAnalysis(
  trackId: string,
  integratedLufs: number,
  introSilenceMs: number | null,
  outroSilenceMs: number | null,
): TrackAudioAnalysis {
  return {
    trackId,
    integratedLufs,
    recommendedPreampDb: Math.max(-4, Math.min(6, -11 - integratedLufs)),
    autoEqBands: FLAT_EQ_BANDS,
    analyzedAt: "2026-01-01T00:00:00.000Z",
    loudnessAnalyzed: true,
    audioFeatures: {
      bpm: 120,
      musicalKey: "8A",
      energy: 0.7,
      valence: 0.6,
      introSilenceMs,
      outroSilenceMs,
      featuresSource: "python_dsp",
    },
  };
}

describe("computeCrossfadePlan (smart silence-cue & 35% short-track clamping)", () => {
  it("disables crossfade when requestedCrossfadeSeconds is 0 or durations are missing", () => {
    expect(
      computeCrossfadePlan({
        requestedCrossfadeSeconds: 0,
        smartCrossfade: true,
        outgoingDurationSeconds: 200,
        incomingDurationSeconds: 180,
      }),
    ).toEqual({ enabled: false, reason: "disabled" });

    expect(
      computeCrossfadePlan({
        requestedCrossfadeSeconds: 5,
        smartCrossfade: true,
        outgoingDurationSeconds: 0,
        incomingDurationSeconds: 180,
      }),
    ).toEqual({ enabled: false, reason: "unknown-duration" });

    expect(
      computeCrossfadePlan({
        requestedCrossfadeSeconds: 5,
        smartCrossfade: true,
        outgoingDurationSeconds: 1,
        incomingDurationSeconds: 180,
      }),
    ).toEqual({ enabled: false, reason: "track-too-short" });
  });

  it("applies smart outroSilenceMs and introSilenceMs cueing on full-length tracks", () => {
    const plan = computeCrossfadePlan({
      requestedCrossfadeSeconds: 6,
      smartCrossfade: true,
      outgoingDurationSeconds: 200,
      incomingDurationSeconds: 180,
      outgoingOutroSilenceMs: 4000,
      incomingIntroSilenceMs: 2500,
    });
    expect(plan.enabled).toBe(true);
    if (!plan.enabled) {
      return;
    }
    expect(plan.effectiveCrossfadeSeconds).toBe(6);
    expect(plan.outroTrimSeconds).toBe(4);
    expect(plan.incomingCueSeconds).toBe(2.5);
    expect(plan.fadeStartTimeSeconds).toBe(190);
    expect(plan.preStageTimeSeconds).toBe(178);
  });

  it("ignores silence boundaries when smartCrossfade is false", () => {
    const plan = computeCrossfadePlan({
      requestedCrossfadeSeconds: 6,
      smartCrossfade: false,
      outgoingDurationSeconds: 200,
      incomingDurationSeconds: 180,
      outgoingOutroSilenceMs: 4000,
      incomingIntroSilenceMs: 2500,
    });
    expect(plan.enabled).toBe(true);
    if (!plan.enabled) {
      return;
    }
    expect(plan.effectiveCrossfadeSeconds).toBe(6);
    expect(plan.outroTrimSeconds).toBe(0);
    expect(plan.incomingCueSeconds).toBe(0);
    expect(plan.fadeStartTimeSeconds).toBe(194);
  });

  it("strictly clamps overlap and silence cueing so short tracks never exceed 35% duration", () => {
    const plan = computeCrossfadePlan({
      requestedCrossfadeSeconds: 8,
      smartCrossfade: true,
      outgoingDurationSeconds: 12,
      incomingDurationSeconds: 10,
      outgoingOutroSilenceMs: 4000,
      incomingIntroSilenceMs: 3000,
    });
    expect(plan.enabled).toBe(true);
    if (!plan.enabled) {
      return;
    }
    // Incoming track is 10s -> 35% cap = 3.5s
    expect(plan.effectiveCrossfadeSeconds).toBeCloseTo(10 * MAX_CROSSFADE_TRACK_RATIO, 6);
    expect(plan.effectiveCrossfadeSeconds + plan.outroTrimSeconds).toBeLessThanOrEqual(
      12 * MAX_CROSSFADE_TRACK_RATIO + 1e-6,
    );
    expect(plan.effectiveCrossfadeSeconds + plan.incomingCueSeconds).toBeLessThanOrEqual(
      10 * MAX_CROSSFADE_TRACK_RATIO + 1e-6,
    );
    // Outgoing fade never starts earlier than 65% into the track
    expect(plan.fadeStartTimeSeconds).toBeGreaterThanOrEqual(12 * 0.65 - 1e-6);
  });

  it("computes loudness-matching linear trim scale when EQ + Loudness Normalization are enabled", () => {
    const loudTrack = makeAnalysis("t1", -8, null, null); // preamp -3 dB
    const quietTrack = makeAnalysis("t2", -16, null, null); // preamp +5 dB -> +8 dB louder relative to t1
    const scale = computeIncomingLoudnessScale(loudTrack, quietTrack, true, true);
    expect(scale).toBeCloseTo(10 ** (8 / 20), 4);
    expect(computeIncomingLoudnessScale(loudTrack, quietTrack, false, true)).toBe(1);
    expect(computeIncomingLoudnessScale(loudTrack, quietTrack, true, false)).toBe(1);
  });
});

describe("resolveCrossfadeNextCandidate (FamilyMode fail-closed & Repeat One)", () => {
  it("resolves CleanVariant on Deck B under FamilyMode and blocks un-cleaned explicit tracks", () => {
    const cleanTrack = makeTrack("t1");
    const explicitCleaned = makeTrack("t2", {
      contentRating: "explicit",
      cleanVariantKind: "linked_track",
    });
    const explicitUncleaned = makeTrack("t3", {
      contentRating: "explicit",
      cleanVariantKind: null,
    });
    const tracks = new Map<string, Track>([
      [cleanTrack.id, cleanTrack],
      [explicitCleaned.id, explicitCleaned],
      [explicitUncleaned.id, explicitUncleaned],
    ]);

    // FamilyMode ON + cleaned explicit next -> resolves ?variant=clean
    const cleanedCandidate = resolveCrossfadeNextCandidate(
      createQueue(["t1", "t2"], 0),
      (id) => tracks.get(id) ?? null,
      true,
    );
    expect(cleanedCandidate?.nextTrack.id).toBe("t2");
    expect(cleanedCandidate?.variant).toBe("clean");
    expect(cleanedCandidate?.streamOptions).toEqual({ variant: "clean" });

    // FamilyMode OFF + cleaned explicit next -> resolves explicit ?variant=original
    const originalCandidate = resolveCrossfadeNextCandidate(
      createQueue(["t1", "t2"], 0),
      (id) => tracks.get(id) ?? null,
      false,
    );
    expect(originalCandidate?.variant).toBe("original");
    expect(originalCandidate?.streamOptions).toEqual({ variant: "original" });

    // FamilyMode ON + un-cleaned explicit next -> fail-closed returns null
    expect(
      resolveCrossfadeNextCandidate(
        createQueue(["t1", "t3"], 0),
        (id) => tracks.get(id) ?? null,
        true,
      ),
    ).toBeNull();

    // Repeat One -> never crossfades
    expect(
      resolveCrossfadeNextCandidate(
        createQueue(["t1", "t2"], 0, "one"),
        (id) => tracks.get(id) ?? null,
        false,
      ),
    ).toBeNull();
  });
});

describe("createSwappableAudioAdapter", () => {
  it("transfers registered listeners seamlessly from Deck A to Deck B without firing spurious events", () => {
    const deckA = createFakeDeck("A");
    const deckB = createFakeDeck("B");
    const adapter = createSwappableAudioAdapter(deckA.audio);

    const onPause = vi.fn();
    const onTime = vi.fn();
    adapter.addEventListener("pause", onPause);
    adapter.addEventListener("timeupdate", onTime);

    expect(deckA.listenerCount()).toBe(2);
    expect(deckB.listenerCount()).toBe(0);

    adapter.swapTo(deckB.audio);
    expect(adapter.getActiveAudio()).toBe(deckB.audio);
    expect(deckA.listenerCount()).toBe(0);
    expect(deckB.listenerCount()).toBe(2);

    // Events on old Deck A are ignored after swap; events on Deck B fire through
    deckA.dispatch("pause");
    expect(onPause).not.toHaveBeenCalled();

    deckB.dispatch("timeupdate");
    expect(onTime).toHaveBeenCalledTimes(1);
  });
});

describe("createDesktopCrossfadeEngine", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("100% bypasses dual-deck creation and Web Audio when isIosWebKit() returns true", () => {
    const deckA = createFakeDeck("A", 180);
    deckA.setPaused(false);
    const createStagingSpy = vi.fn(() => createFakeDeck("B", 180).audio);
    const webAudio = createFakeWebAudioBridge();
    const t1 = makeTrack("t1", { durationSeconds: 180 });
    const t2 = makeTrack("t2", { durationSeconds: 180 });
    const tracks = new Map<string, Track>([
      [t1.id, t1],
      [t2.id, t2],
    ]);

    const engine = createDesktopCrossfadeEngine({
      webAudioEngine: webAudio.bridge,
      createStagingAudio: createStagingSpy,
      getActiveAudio: () => deckA.audio,
      getQueueState: () => createQueue(["t1", "t2"], 0),
      getTrackById: (id) => tracks.get(id) ?? null,
      getLoadedTrackId: () => "t1",
      getFamilyMode: () => false,
      getSleepTimerState: () => ({ mode: "off", isFadingOut: false }),
      getConfig: () => ({
        crossfadeSeconds: 6,
        smartCrossfade: true,
        eqEnabled: true,
        loudnessNormalizationEnabled: true,
      }),
      getVolumeAndMuted: () => ({ volume: 0.9, muted: false }),
      getTrackStreamUrl: (id) => `/api/tracks/${id}/stream`,
      onPromoteDeck: vi.fn(),
      isIosWebKit: () => true,
    });

    engine.onTimeUpdate(170, 180);
    engine.onTimeUpdate(175, 180);
    engine.syncVolumeAndMuted(0.5, false);
    expect(engine.completeIfInFlight()).toBe(false);
    expect(engine.getPhase()).toBe("idle");
    expect(engine.getStagingAudio()).toBeNull();
    expect(createStagingSpy).not.toHaveBeenCalled();
    expect(webAudio.attachDualDecks).not.toHaveBeenCalled();
    expect(webAudio.scheduleCrossfade).not.toHaveBeenCalled();
  });

  it("stages Deck B with FamilyMode clean variant, applies smart silence cue, crossfades, and promotes cleanly", async () => {
    vi.useFakeTimers();

    const deckA = createFakeDeck("A", 200);
    deckA.setPaused(false);
    const deckB = createFakeDeck("B", 180);
    const webAudio = createFakeWebAudioBridge();
    const t1 = makeTrack("t1", { durationSeconds: 200 });
    const t2 = makeTrack("t2", {
      durationSeconds: 180,
      contentRating: "explicit",
      cleanVariantKind: "generated_audio",
    });
    const t3 = makeTrack("t3", { durationSeconds: 150 });
    const tracks = new Map<string, Track>([
      [t1.id, t1],
      [t2.id, t2],
      [t3.id, t3],
    ]);

    let queueState = createQueue(["t1", "t2"], 0);
    const promotions: CrossfadeDeckPromotion<CrossfadeAudioElement>[] = [];
    const streamUrls: Array<{ trackId: string; variant: StreamAudioVariant | undefined }> = [];

    const engine = createDesktopCrossfadeEngine({
      webAudioEngine: webAudio.bridge,
      createStagingAudio: () => deckB.audio,
      getActiveAudio: () => deckA.audio,
      getQueueState: () => queueState,
      getTrackById: (id) => tracks.get(id) ?? null,
      getLoadedTrackId: () => "t1",
      getFamilyMode: () => true,
      getSleepTimerState: () => ({ mode: "off", isFadingOut: false }),
      getConfig: () => ({
        crossfadeSeconds: 6,
        smartCrossfade: true,
        eqEnabled: true,
        loudnessNormalizationEnabled: true,
      }),
      getVolumeAndMuted: () => ({ volume: 0.85, muted: false }),
      getTrackStreamUrl: (trackId, streamOptions) => {
        streamUrls.push({ trackId, variant: streamOptions?.variant });
        return `/api/tracks/${trackId}/stream${streamOptions?.variant ? `?variant=${streamOptions.variant}` : ""}`;
      },
      getTrackAudioAnalysis: async (trackId) =>
        trackId === "t1"
          ? makeAnalysis("t1", -9, 0, 3000) // 3s trailing silence
          : makeAnalysis("t2", -15, 2000, 0), // 2s intro silence, +6dB loudness lift vs t1
      onPromoteDeck: (promotion) => {
        promotions.push(promotion);
      },
      isIosWebKit: () => false,
    });

    // Before pre-stage window (200 - 6 - 12 = 182s) -> stays idle
    engine.onTimeUpdate(100, 200);
    expect(engine.getPhase()).toBe("idle");

    // Enter pre-stage window -> stages Deck B with ?variant=clean
    engine.onTimeUpdate(183, 200);
    expect(engine.getPhase()).toBe("staging");
    expect(streamUrls).toEqual([{ trackId: "t2", variant: "clean" }]);
    expect(deckB.audio.src).toBe("/api/tracks/t2/stream?variant=clean");
    expect(webAudio.attachDualDecks).toHaveBeenCalledWith(deckA.audio, deckB.audio);

    // Flush async TrackAudioAnalysis promises
    await Promise.resolve();
    await Promise.resolve();

    // Metadata + canplay ready on Deck B
    deckB.dispatch("loadedmetadata");
    deckB.dispatch("canplay");

    // Smart fade start = 200 - 3 (outro) - 6 (crossfade) = 191s
    engine.onTimeUpdate(191, 200);
    expect(engine.getPhase()).toBe("crossfading");
    expect(deckB.audio.currentTime).toBe(2); // skipped 2s intro silence
    expect(deckB.audio.paused).toBe(false);
    expect(webAudio.scheduleCrossfade).toHaveBeenCalledTimes(1);
    const scheduleCall = webAudio.scheduleCrossfade.mock.calls[0];
    expect(scheduleCall?.[0]).toBe(deckA.audio);
    expect(scheduleCall?.[1]).toBe(deckB.audio);
    expect(scheduleCall?.[2]).toBe(6);

    // User enqueues t3 mid-crossfade -> promotion preserves t3 in latest queue!
    queueState = createPlaybackQueueStateFromParts({
      historyTrackIds: [],
      currentTrackId: "t1",
      manualTrackIds: [],
      contextTrackIds: ["t2", "t3"],
      originalContextTrackIds: ["t2", "t3"],
      shuffled: false,
      repeatMode: "off",
      contextSource: null,
    });

    // Advance timer 6s -> completes crossfade and promotes Deck B
    vi.advanceTimersByTime(6000);
    expect(engine.getPhase()).toBe("idle");
    expect(promotions).toHaveLength(1);
    expect(promotions[0]?.newAudio).toBe(deckB.audio);
    expect(promotions[0]?.oldAudio).toBe(deckA.audio);
    expect(promotions[0]?.nextTrack.id).toBe("t2");
    expect(promotions[0]?.nextVariant).toBe("clean");
    expect(promotions[0]?.nextQueueState.queue.trackIds).toEqual(["t1", "t2", "t3"]);
    expect(promotions[0]?.nextQueueState.queue.currentIndex).toBe(1);
    expect(webAudio.completeCrossfade).toHaveBeenCalledWith(deckB.audio, deckA.audio);
    // Old Deck A is now paused, cleared, and recycled as the idle staging deck
    expect(deckA.audio.paused).toBe(true);
    expect(deckA.audio.src).toBe("");
    expect(engine.getStagingAudio()).toBe(deckA.audio);
  });

  it("cancels immediately on manual skip/pause/seek, Repeat One, or SleepTimer without promoting Deck B", () => {
    vi.useFakeTimers();

    const deckA = createFakeDeck("A", 180);
    deckA.setPaused(false);
    const deckB = createFakeDeck("B", 180);
    const webAudio = createFakeWebAudioBridge();
    const t1 = makeTrack("t1", { durationSeconds: 180 });
    const t2 = makeTrack("t2", { durationSeconds: 180 });
    const tracks = new Map<string, Track>([
      [t1.id, t1],
      [t2.id, t2],
    ]);
    let sleepTimerMode: SleepTimerMode = "off";
    let sleepTimerFading = false;
    let queueState = createQueue(["t1", "t2"], 0);
    const promoteSpy = vi.fn();

    const engine = createDesktopCrossfadeEngine({
      webAudioEngine: webAudio.bridge,
      createStagingAudio: () => deckB.audio,
      getActiveAudio: () => deckA.audio,
      getQueueState: () => queueState,
      getTrackById: (id) => tracks.get(id) ?? null,
      getLoadedTrackId: () => "t1",
      getFamilyMode: () => false,
      getSleepTimerState: () => ({ mode: sleepTimerMode, isFadingOut: sleepTimerFading }),
      getConfig: () => ({
        crossfadeSeconds: 6,
        smartCrossfade: false,
        eqEnabled: false,
        loudnessNormalizationEnabled: false,
      }),
      getVolumeAndMuted: () => ({ volume: 0.9, muted: false }),
      getTrackStreamUrl: (id) => `/api/tracks/${id}/stream`,
      onPromoteDeck: promoteSpy,
      isIosWebKit: () => false,
    });

    // Stage and enter crossfading
    engine.onTimeUpdate(165, 180);
    deckB.dispatch("canplay");
    engine.onTimeUpdate(174, 180);
    expect(engine.getPhase()).toBe("crossfading");

    // 1. Manual cancel (skip/seek/pause) immediately aborts fade and tears down Deck B
    engine.cancel();
    expect(engine.getPhase()).toBe("idle");
    expect(deckB.audio.paused).toBe(true);
    expect(deckB.audio.src).toBe("");
    expect(webAudio.cancelCrossfade).toHaveBeenCalledWith(deckA.audio, deckB.audio);

    vi.advanceTimersByTime(10_000);
    expect(promoteSpy).not.toHaveBeenCalled();

    // 2. SleepTimer end_of_track blocks staging and cancels active crossfade
    sleepTimerMode = "end_of_track";
    engine.onTimeUpdate(170, 180);
    expect(engine.getPhase()).toBe("idle");

    // 3. SleepTimer fade-out cancels in-flight crossfade
    sleepTimerMode = "off";
    engine.onTimeUpdate(165, 180);
    deckB.dispatch("canplay");
    engine.onTimeUpdate(174, 180);
    expect(engine.getPhase()).toBe("crossfading");

    sleepTimerMode = "countdown";
    sleepTimerFading = true;
    engine.onTimeUpdate(175, 180);
    expect(engine.getPhase()).toBe("idle");
    expect(deckB.audio.paused).toBe(true);

    // 4. Repeat One cancels in-flight crossfade
    sleepTimerMode = "off";
    sleepTimerFading = false;
    engine.onTimeUpdate(165, 180);
    deckB.dispatch("canplay");
    engine.onTimeUpdate(174, 180);
    expect(engine.getPhase()).toBe("crossfading");

    queueState = createQueue(["t1", "t2"], 0, "one");
    engine.onTimeUpdate(175, 180);
    expect(engine.getPhase()).toBe("idle");
    expect(deckB.audio.paused).toBe(true);
    expect(promoteSpy).not.toHaveBeenCalled();
  });

  it("finalizes promotion cleanly via completeIfInFlight when Deck A fires ended slightly early", () => {
    vi.useFakeTimers();

    const deckA = createFakeDeck("A", 180);
    deckA.setPaused(false);
    const deckB = createFakeDeck("B", 180);
    const webAudio = createFakeWebAudioBridge();
    const t1 = makeTrack("t1", { durationSeconds: 180 });
    const t2 = makeTrack("t2", { durationSeconds: 180 });
    const tracks = new Map<string, Track>([
      [t1.id, t1],
      [t2.id, t2],
    ]);
    const promoteSpy = vi.fn();

    const engine = createDesktopCrossfadeEngine({
      webAudioEngine: webAudio.bridge,
      createStagingAudio: () => deckB.audio,
      getActiveAudio: () => deckA.audio,
      getQueueState: () => createQueue(["t1", "t2"], 0),
      getTrackById: (id) => tracks.get(id) ?? null,
      getLoadedTrackId: () => "t1",
      getFamilyMode: () => false,
      getSleepTimerState: () => ({ mode: "off", isFadingOut: false }),
      getConfig: () => ({
        crossfadeSeconds: 5,
        smartCrossfade: false,
        eqEnabled: true,
        loudnessNormalizationEnabled: false,
      }),
      getVolumeAndMuted: () => ({ volume: 0.9, muted: false }),
      getTrackStreamUrl: (id) => `/api/tracks/${id}/stream`,
      onPromoteDeck: promoteSpy,
      isIosWebKit: () => false,
    });

    engine.onTimeUpdate(165, 180);
    deckB.dispatch("canplay");
    engine.onTimeUpdate(175, 180);
    expect(engine.getPhase()).toBe("crossfading");

    // Deck A fires ended 1s early -> completeIfInFlight promotes Deck B once
    expect(engine.completeIfInFlight()).toBe(true);
    expect(engine.getPhase()).toBe("idle");
    expect(promoteSpy).toHaveBeenCalledTimes(1);

    // Original timer firing afterwards does not double-promote
    vi.advanceTimersByTime(6000);
    expect(promoteSpy).toHaveBeenCalledTimes(1);
  });

  it("uses OfflineBundle blob fallback on Deck B with fail-closed FamilyMode variant and revokes on cancel", async () => {
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const deckA = createFakeDeck("A", 180);
    deckA.setPaused(false);
    const deckB = createFakeDeck("B", 180);
    const webAudio = createFakeWebAudioBridge();
    const t1 = makeTrack("t1", { durationSeconds: 180 });
    const t2 = makeTrack("t2", {
      durationSeconds: 180,
      contentRating: "explicit",
      cleanVariantKind: "linked_track",
    });
    const tracks = new Map<string, Track>([
      [t1.id, t1],
      [t2.id, t2],
    ]);
    const offlineResolver = vi.fn(async () => "blob:offline-clean-t2");

    const engine = createDesktopCrossfadeEngine({
      webAudioEngine: webAudio.bridge,
      createStagingAudio: () => deckB.audio,
      getActiveAudio: () => deckA.audio,
      getQueueState: () => createQueue(["t1", "t2"], 0),
      getTrackById: (id) => tracks.get(id) ?? null,
      getLoadedTrackId: () => "t1",
      getFamilyMode: () => true,
      getSleepTimerState: () => ({ mode: "off", isFadingOut: false }),
      getConfig: () => ({
        crossfadeSeconds: 5,
        smartCrossfade: false,
        eqEnabled: false,
        loudnessNormalizationEnabled: false,
      }),
      getVolumeAndMuted: () => ({ volume: 0.9, muted: false }),
      getTrackStreamUrl: (id) => `/api/tracks/${id}/stream`,
      resolveOfflineAudioUrl: offlineResolver,
      isOfflineWithoutSwController: () => true,
      onPromoteDeck: vi.fn(),
      isIosWebKit: () => false,
    });

    engine.onTimeUpdate(166, 180);
    await Promise.resolve();
    await Promise.resolve();

    expect(offlineResolver).toHaveBeenCalledWith("t2", "clean");
    expect(deckB.audio.src).toBe("blob:offline-clean-t2");

    engine.cancel();
    expect(revokeSpy).toHaveBeenCalledWith("blob:offline-clean-t2");
  });

  it("clears failed staging latch on manual cancel so seeking back can retry crossfade", () => {
    const deckA = createFakeDeck("A", 180);
    deckA.setPaused(false);
    const deckB = createFakeDeck("B", 180);
    const webAudio = createFakeWebAudioBridge();
    const t1 = makeTrack("t1", { durationSeconds: 180 });
    const t2 = makeTrack("t2", { durationSeconds: 180 });
    const tracks = new Map<string, Track>([
      [t1.id, t1],
      [t2.id, t2],
    ]);

    const engine = createDesktopCrossfadeEngine({
      webAudioEngine: webAudio.bridge,
      createStagingAudio: () => deckB.audio,
      getActiveAudio: () => deckA.audio,
      getQueueState: () => createQueue(["t1", "t2"], 0),
      getTrackById: (id) => tracks.get(id) ?? null,
      getLoadedTrackId: () => "t1",
      getFamilyMode: () => false,
      getSleepTimerState: () => ({ mode: "off", isFadingOut: false }),
      getConfig: () => ({
        crossfadeSeconds: 5,
        smartCrossfade: false,
        eqEnabled: false,
        loudnessNormalizationEnabled: false,
      }),
      getVolumeAndMuted: () => ({ volume: 0.9, muted: false }),
      getTrackStreamUrl: (id) => `/api/tracks/${id}/stream`,
      onPromoteDeck: vi.fn(),
      isIosWebKit: () => false,
    });

    // Staging fails on network error -> stays latched during the current pass
    engine.onTimeUpdate(166, 180);
    expect(engine.getPhase()).toBe("staging");
    deckB.dispatch("error");
    expect(engine.getPhase()).toBe("idle");

    engine.onTimeUpdate(167, 180);
    expect(engine.getPhase()).toBe("idle");

    // Manual seek/cancel clears the latch so a subsequent pass retries staging cleanly
    engine.cancel();
    engine.onTimeUpdate(166, 180);
    expect(engine.getPhase()).toBe("staging");
  });

  it("fails closed in finalizeCrossfade when FamilyMode toggles ON, CleanVariant is removed, or SleepTimer enters end_of_track mid-fade", () => {
    vi.useFakeTimers();

    const deckA = createFakeDeck("A", 180);
    deckA.setPaused(false);
    const deckB = createFakeDeck("B", 180);
    const webAudio = createFakeWebAudioBridge();
    const t1 = makeTrack("t1", { durationSeconds: 180 });
    const t2Cleaned = makeTrack("t2", {
      durationSeconds: 180,
      contentRating: "explicit",
      cleanVariantKind: "generated_audio",
    });
    const tracks = new Map<string, Track>([
      [t1.id, t1],
      [t2Cleaned.id, t2Cleaned],
    ]);
    let familyMode = false;
    let sleepTimerMode: SleepTimerMode = "off";
    const promoteSpy = vi.fn();

    const engine = createDesktopCrossfadeEngine({
      webAudioEngine: webAudio.bridge,
      createStagingAudio: () => deckB.audio,
      getActiveAudio: () => deckA.audio,
      getQueueState: () => createQueue(["t1", "t2"], 0),
      getTrackById: (id) => tracks.get(id) ?? null,
      getLoadedTrackId: () => "t1",
      getFamilyMode: () => familyMode,
      getSleepTimerState: () => ({ mode: sleepTimerMode, isFadingOut: false }),
      getConfig: () => ({
        crossfadeSeconds: 5,
        smartCrossfade: false,
        eqEnabled: false,
        loudnessNormalizationEnabled: false,
      }),
      getVolumeAndMuted: () => ({ volume: 0.9, muted: false }),
      getTrackStreamUrl: (id, opts) =>
        opts?.variant === "clean"
          ? `/api/tracks/${id}/stream?variant=clean`
          : `/api/tracks/${id}/stream`,
      onPromoteDeck: promoteSpy,
      isIosWebKit: () => false,
    });

    // 1. Stage & begin fading t2 as "original" while FamilyMode is OFF
    engine.onTimeUpdate(165, 180);
    deckB.dispatch("canplay");
    engine.onTimeUpdate(175, 180);
    expect(engine.getPhase()).toBe("crossfading");

    // FamilyMode flips ON before completion -> finalizeCrossfade MUST fail closed (variant mismatch!)
    familyMode = true;
    expect(engine.completeIfInFlight()).toBe(false);
    expect(promoteSpy).not.toHaveBeenCalled();
    expect(engine.getPhase()).toBe("idle");
    expect(deckB.audio.paused).toBe(true);

    // 2. Stage & begin fading t2 as "clean" under FamilyMode ON, then unlink CleanVariant mid-fade
    engine.onTimeUpdate(165, 180);
    expect(deckB.audio.src).toBe("/api/tracks/t2/stream?variant=clean");
    deckB.dispatch("canplay");
    engine.onTimeUpdate(175, 180);
    expect(engine.getPhase()).toBe("crossfading");

    tracks.set(
      "t2",
      makeTrack("t2", {
        durationSeconds: 180,
        contentRating: "explicit",
        cleanVariantKind: null,
      }),
    );
    expect(engine.completeIfInFlight()).toBe(false);
    expect(promoteSpy).not.toHaveBeenCalled();
    expect(engine.getPhase()).toBe("idle");

    // 3. SleepTimer switches to end_of_track mid-fade -> completeIfInFlight aborts without promoting
    tracks.set("t2", t2Cleaned);
    engine.onTimeUpdate(165, 180);
    deckB.dispatch("canplay");
    engine.onTimeUpdate(175, 180);
    expect(engine.getPhase()).toBe("crossfading");

    sleepTimerMode = "end_of_track";
    expect(engine.completeIfInFlight()).toBe(false);
    expect(promoteSpy).not.toHaveBeenCalled();
    expect(engine.getPhase()).toBe("idle");
  });

  it("emits exactly one completed PlayEvent for the outgoing track across swappable-adapter crossfade promotion and ended race", () => {
    vi.useFakeTimers();
    let clockMs = Date.parse("2026-12-22T22:00:00.000Z");

    const deckA = createFakeDeck("A", 180);
    deckA.setPaused(false);
    const deckB = createFakeDeck("B", 180);
    const webAudio = createFakeWebAudioBridge();
    const t1 = makeTrack("t1", { durationSeconds: 180 });
    const t2 = makeTrack("t2", { durationSeconds: 180 });
    const tracks = new Map<string, Track>([
      [t1.id, t1],
      [t2.id, t2],
    ]);

    const adapter = createSwappableAudioAdapter(deckA.audio);
    let activeAudio = deckA.audio;
    let loadedTrackId: string | null = "t1";
    let loadNonce = 1;
    let activeSource: PlaybackAudioSource = "sw-or-network";
    let lastKnownTime = 0;
    let queueState = createQueue(["t1", "t2"], 0);
    const emitted: FlushedPlayEvent[] = [];

    const tracker = createListeningTracker({ now: () => clockMs });
    tracker.selectTrack("t1", 180);
    tracker.onPlaying(0);
    clockMs += 175_000;
    tracker.onTimeUpdate(175, false, 1);

    const prewarmScheduler: QueuePrewarmScheduler = {
      schedule: vi.fn(),
      cancel: vi.fn(),
      dispose: vi.fn(),
    };

    const crossfadeEngine = createDesktopCrossfadeEngine({
      webAudioEngine: webAudio.bridge,
      createStagingAudio: () => deckB.audio,
      getActiveAudio: () => activeAudio,
      getQueueState: () => queueState,
      getTrackById: (id) => tracks.get(id) ?? null,
      getLoadedTrackId: () => loadedTrackId,
      getFamilyMode: () => false,
      getSleepTimerState: () => ({ mode: "off", isFadingOut: false }),
      getConfig: () => ({
        crossfadeSeconds: 5,
        smartCrossfade: false,
        eqEnabled: false,
        loudnessNormalizationEnabled: false,
      }),
      getVolumeAndMuted: () => ({ volume: 0.9, muted: false }),
      getTrackStreamUrl: (id) => `/api/tracks/${id}/stream`,
      onPromoteDeck: (promotion) => {
        const flushed = tracker.flush({
          completed: true,
          mediaCurrentTimeSeconds: promotion.outgoingEndedTimeSeconds,
        });
        if (flushed) {
          emitted.push(flushed);
        }
        tracker.selectTrack(promotion.nextTrack.id, promotion.nextTrack.durationSeconds);
        tracker.onPlaying(promotion.newAudio.currentTime);
        loadNonce += 1;
        loadedTrackId = promotion.nextTrack.id;
        activeAudio = promotion.newAudio;
        adapter.swapTo(promotion.newAudio);
        queueState = promotion.nextQueueState;
      },
      isIosWebKit: () => false,
    });

    const detach = attachAudioElementListeners({
      audio: adapter,
      getLoadedTrackId: () => loadedTrackId,
      setLoadedTrackId: (id) => {
        loadedTrackId = id;
      },
      getQueueState: () => queueState,
      getTrackById: (id) => tracks.get(id) ?? null,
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
      emitPlayEvent: (ev) => {
        if (ev) {
          emitted.push(ev);
        }
      },
      revokeActiveBlobUrl: vi.fn(),
      prewarmScheduler,
      startPlayback: vi.fn(),
      onBeforeEnded: () => crossfadeEngine.completeIfInFlight(),
      onTimeProgress: (t, d) => crossfadeEngine.onTimeUpdate(t, d),
      onAudioPaused: () => crossfadeEngine.cancel(),
      playbackLog: createPlaybackDebugLog(),
    });

    try {
      // Stage and begin crossfade at 175s
      deckA.audio.currentTime = 165;
      deckA.dispatch("timeupdate");
      deckB.dispatch("canplay");
      deckA.audio.currentTime = 175;
      deckA.dispatch("timeupdate");
      expect(crossfadeEngine.getPhase()).toBe("crossfading");

      // Deck A fires ended during crossfade -> onBeforeEnded promotes Deck B ONCE
      clockMs += 5_000;
      deckA.audio.currentTime = 180;
      deckA.dispatch("ended");

      // Advancing timers past completionTimer must NOT double-flush or re-promote
      vi.advanceTimersByTime(6_000);

      expect(emitted).toHaveLength(1);
      expect(emitted[0]?.trackId).toBe("t1");
      expect(emitted[0]?.completed).toBe(true);
      expect(loadedTrackId).toBe("t2");
      expect(adapter.getActiveAudio()).toBe(deckB.audio);
    } finally {
      detach();
      crossfadeEngine.dispose();
    }
  });

  it("promotes Deck B at its in-flight currentTime across the real browser pause (ended=true) -> ended sequence without restarting", () => {
    vi.useFakeTimers();
    let clockMs = Date.parse("2026-12-23T01:00:00.000Z");

    const deckA = createFakeDeck("A", 180);
    deckA.setPaused(false);
    const deckB = createFakeDeck("B", 180);
    const webAudio = createFakeWebAudioBridge();
    const t1 = makeTrack("t1", { durationSeconds: 180 });
    const t2 = makeTrack("t2", { durationSeconds: 180 });
    const tracks = new Map<string, Track>([
      [t1.id, t1],
      [t2.id, t2],
    ]);

    const adapter = createSwappableAudioAdapter(deckA.audio);
    let activeAudio = deckA.audio;
    let loadedTrackId: string | null = "t1";
    let loadNonce = 1;
    let activeSource: PlaybackAudioSource = "sw-or-network";
    let lastKnownTime = 0;
    let queueState = createQueue(["t1", "t2"], 0);
    const emitted: FlushedPlayEvent[] = [];

    const tracker = createListeningTracker({ now: () => clockMs });
    tracker.selectTrack("t1", 180);
    tracker.onPlaying(0);
    clockMs += 175_000;
    tracker.onTimeUpdate(175, false, 1);

    const prewarmScheduler: QueuePrewarmScheduler = {
      schedule: vi.fn(),
      cancel: vi.fn(),
      dispose: vi.fn(),
    };

    const crossfadeEngine = createDesktopCrossfadeEngine({
      webAudioEngine: webAudio.bridge,
      createStagingAudio: () => deckB.audio,
      getActiveAudio: () => activeAudio,
      getQueueState: () => queueState,
      getTrackById: (id) => tracks.get(id) ?? null,
      getLoadedTrackId: () => loadedTrackId,
      getFamilyMode: () => false,
      getSleepTimerState: () => ({ mode: "off", isFadingOut: false }),
      getConfig: () => ({
        crossfadeSeconds: 5,
        smartCrossfade: false,
        eqEnabled: false,
        loudnessNormalizationEnabled: false,
      }),
      getVolumeAndMuted: () => ({ volume: 0.9, muted: false }),
      getTrackStreamUrl: (id) => `/api/tracks/${id}/stream`,
      onPromoteDeck: (promotion) => {
        const flushed = tracker.flush({
          completed: true,
          mediaCurrentTimeSeconds: promotion.outgoingEndedTimeSeconds,
        });
        if (flushed) {
          emitted.push(flushed);
        }
        tracker.selectTrack(promotion.nextTrack.id, promotion.nextTrack.durationSeconds);
        tracker.onPlaying(promotion.newAudio.currentTime);
        loadNonce += 1;
        loadedTrackId = promotion.nextTrack.id;
        activeAudio = promotion.newAudio;
        adapter.swapTo(promotion.newAudio);
        queueState = promotion.nextQueueState;
      },
      isIosWebKit: () => false,
    });

    const detach = attachAudioElementListeners({
      audio: adapter,
      getLoadedTrackId: () => loadedTrackId,
      setLoadedTrackId: (id) => {
        loadedTrackId = id;
      },
      getQueueState: () => queueState,
      getTrackById: (id) => tracks.get(id) ?? null,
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
      emitPlayEvent: (ev) => {
        if (ev) {
          emitted.push(ev);
        }
      },
      revokeActiveBlobUrl: vi.fn(),
      prewarmScheduler,
      startPlayback: vi.fn(),
      onBeforeEnded: () => crossfadeEngine.completeIfInFlight(),
      onTimeProgress: (t, d) => crossfadeEngine.onTimeUpdate(t, d),
      onAudioPaused: () => crossfadeEngine.cancel(),
      playbackLog: createPlaybackDebugLog(),
    });

    try {
      // Stage and enter crossfading at 175s
      deckA.setCurrentTime(165);
      deckA.dispatch("timeupdate");
      deckB.dispatch("canplay");
      deckA.setCurrentTime(175);
      deckA.dispatch("timeupdate");
      expect(crossfadeEngine.getPhase()).toBe("crossfading");

      // Deck B has played 4.8s into Track B while Track A reaches EOF
      clockMs += 4_800;
      deckB.setCurrentTime(4.8);
      deckA.setCurrentTime(180);
      deckA.setPaused(true);
      deckA.setEnded(true);

      // HTML5 Media Element spec: browser fires `pause` (with ended === true) BEFORE `ended`
      deckA.dispatch("pause");
      expect(crossfadeEngine.getPhase()).toBe("crossfading");
      expect(webAudio.cancelCrossfade).not.toHaveBeenCalled();
      expect(deckB.audio.paused).toBe(false);
      expect(deckB.audio.src).toBe("/api/tracks/t2/stream");

      // Immediately followed by `ended` -> promotes Deck B cleanly at 4.8s without restarting
      deckA.dispatch("ended");
      expect(crossfadeEngine.getPhase()).toBe("idle");
      expect(loadedTrackId).toBe("t2");
      expect(adapter.getActiveAudio()).toBe(deckB.audio);
      expect(deckB.audio.currentTime).toBe(4.8);
      expect(deckB.audio.paused).toBe(false);
      expect(deckB.audio.src).toBe("/api/tracks/t2/stream");

      // clearAudioElement was called on old Deck A, NOT Deck B
      expect(deckA.audio.paused).toBe(true);
      expect(deckA.audio.src).toBe("");
      expect(crossfadeEngine.getStagingAudio()).toBe(deckA.audio);

      // Advancing timers past completionTimer must remain idempotent
      vi.advanceTimersByTime(6_000);
      expect(emitted).toHaveLength(1);
      expect(emitted[0]?.trackId).toBe("t1");
      expect(emitted[0]?.completed).toBe(true);
    } finally {
      detach();
      crossfadeEngine.dispose();
    }
  });

  it("cancels Deck B immediately on manual pause (ended=false) during crossfade and finalizes if timeupdate sees ended=true", () => {
    vi.useFakeTimers();

    const deckA = createFakeDeck("A", 180);
    deckA.setPaused(false);
    const deckB = createFakeDeck("B", 180);
    const webAudio = createFakeWebAudioBridge();
    const t1 = makeTrack("t1", { durationSeconds: 180 });
    const t2 = makeTrack("t2", { durationSeconds: 180 });
    const tracks = new Map<string, Track>([
      [t1.id, t1],
      [t2.id, t2],
    ]);

    const adapter = createSwappableAudioAdapter(deckA.audio);
    let activeAudio = deckA.audio;
    let loadedTrackId: string | null = "t1";
    let loadNonce = 1;
    let queueState = createQueue(["t1", "t2"], 0);
    const promotions: CrossfadeDeckPromotion<CrossfadeAudioElement>[] = [];

    const prewarmScheduler: QueuePrewarmScheduler = {
      schedule: vi.fn(),
      cancel: vi.fn(),
      dispose: vi.fn(),
    };

    const crossfadeEngine = createDesktopCrossfadeEngine({
      webAudioEngine: webAudio.bridge,
      createStagingAudio: () => deckB.audio,
      getActiveAudio: () => activeAudio,
      getQueueState: () => queueState,
      getTrackById: (id) => tracks.get(id) ?? null,
      getLoadedTrackId: () => loadedTrackId,
      getFamilyMode: () => false,
      getSleepTimerState: () => ({ mode: "off", isFadingOut: false }),
      getConfig: () => ({
        crossfadeSeconds: 5,
        smartCrossfade: false,
        eqEnabled: false,
        loudnessNormalizationEnabled: false,
      }),
      getVolumeAndMuted: () => ({ volume: 0.9, muted: false }),
      getTrackStreamUrl: (id) => `/api/tracks/${id}/stream`,
      onPromoteDeck: (promotion) => {
        promotions.push(promotion);
        loadedTrackId = promotion.nextTrack.id;
        activeAudio = promotion.newAudio;
        adapter.swapTo(promotion.newAudio);
        queueState = promotion.nextQueueState;
      },
      isIosWebKit: () => false,
    });

    const detach = attachAudioElementListeners({
      audio: adapter,
      getLoadedTrackId: () => loadedTrackId,
      setLoadedTrackId: (id) => {
        loadedTrackId = id;
      },
      getQueueState: () => queueState,
      getTrackById: (id) => tracks.get(id) ?? null,
      getTrackStreamUrl: (id) => `/api/tracks/${id}/stream`,
      getLoadNonce: () => loadNonce,
      advanceLoadNonce: () => {
        loadNonce += 1;
        return loadNonce;
      },
      getListeningTracker: () => null,
      getOfflineFallbackTriedTrack: () => null,
      setOfflineFallbackTriedTrack: vi.fn(),
      resolveOfflineAudioUrl: () => undefined,
      setActiveBlobUrl: vi.fn(),
      getActiveSource: () => "sw-or-network",
      setActiveSource: vi.fn(),
      getLastKnownTime: () => 0,
      setLastKnownTime: vi.fn(),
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
      startPlayback: vi.fn(),
      onBeforeEnded: () => crossfadeEngine.completeIfInFlight(),
      onTimeProgress: (t, d) => crossfadeEngine.onTimeUpdate(t, d),
      onAudioPaused: () => crossfadeEngine.cancel(),
      playbackLog: createPlaybackDebugLog(),
    });

    try {
      // 1. Manual pause (ended === false) during crossfade must cancel Deck B immediately
      deckA.setCurrentTime(165);
      deckA.dispatch("timeupdate");
      deckB.dispatch("canplay");
      deckA.setCurrentTime(175);
      deckA.dispatch("timeupdate");
      expect(crossfadeEngine.getPhase()).toBe("crossfading");

      deckA.setPaused(true);
      deckA.setEnded(false);
      deckA.dispatch("pause");
      expect(crossfadeEngine.getPhase()).toBe("idle");
      expect(deckB.audio.paused).toBe(true);
      expect(deckB.audio.src).toBe("");
      expect(webAudio.cancelCrossfade).toHaveBeenCalledWith(deckA.audio, deckB.audio);
      vi.advanceTimersByTime(6_000);
      expect(promotions).toHaveLength(0);

      // 2. Resume, re-enter crossfade, and simulate final timeupdate arriving with ended === true
      deckA.setPaused(false);
      deckA.setCurrentTime(165);
      deckA.dispatch("timeupdate");
      deckB.dispatch("canplay");
      deckA.setCurrentTime(175);
      deckA.dispatch("timeupdate");
      expect(crossfadeEngine.getPhase()).toBe("crossfading");

      deckB.setCurrentTime(4.9);
      deckA.setCurrentTime(180);
      deckA.setPaused(true);
      deckA.setEnded(true);
      deckA.dispatch("timeupdate");

      expect(crossfadeEngine.getPhase()).toBe("idle");
      expect(promotions).toHaveLength(1);
      expect(adapter.getActiveAudio()).toBe(deckB.audio);
      expect(deckB.audio.currentTime).toBe(4.9);
      expect(deckB.audio.paused).toBe(false);
      expect(deckA.audio.src).toBe("");

      // Subsequent ended event and timer expiration stay idempotent
      deckA.dispatch("ended");
      vi.advanceTimersByTime(6_000);
      expect(promotions).toHaveLength(1);
    } finally {
      detach();
      crossfadeEngine.dispose();
    }
  });
});
