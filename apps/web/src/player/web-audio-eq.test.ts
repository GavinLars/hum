import { dbToLinearGain } from "@hum/domain";
import { describe, expect, it, vi } from "vitest";
import {
  type AudioContextLike,
  type AudioNodeLike,
  type AudioParamLike,
  type BiquadFilterNodeLike,
  type GainNodeLike,
  buildEqualPowerFadeInCurve,
  buildEqualPowerFadeOutCurve,
  computeEqualPowerGains,
  createWebAudioEqEngine,
  isIosWebKit,
} from "./web-audio-eq.js";

interface MockNode extends AudioNodeLike {
  readonly label: string;
  readonly connections: AudioNodeLike[];
}

interface MockParam extends AudioParamLike {
  lastTarget: number;
  lastCurve: Float32Array | number[] | null;
  lastCurveDuration: number | null;
  cancelCount: number;
}

function createMockParam(initial = 0): MockParam {
  const param: MockParam = {
    value: initial,
    lastTarget: initial,
    lastCurve: null,
    lastCurveDuration: null,
    cancelCount: 0,
    setValueAtTime(value: number): void {
      param.value = value;
      param.lastTarget = value;
    },
    setTargetAtTime(target: number): void {
      param.value = target;
      param.lastTarget = target;
    },
    setValueCurveAtTime(
      values: Float32Array | number[],
      _startTime: number,
      duration: number,
    ): void {
      param.lastCurve = values;
      param.lastCurveDuration = duration;
      const last = values[values.length - 1];
      if (last !== undefined) {
        param.value = last;
      }
    },
    cancelScheduledValues(): void {
      param.cancelCount += 1;
    },
  };
  return param;
}

function createMockNode(label: string): MockNode {
  const connections: AudioNodeLike[] = [];
  return {
    label,
    connections,
    connect(destination: AudioNodeLike): AudioNodeLike {
      connections.push(destination);
      return destination;
    },
    disconnect(): void {
      connections.length = 0;
    },
  };
}

function createFakeAudioElement(): HTMLMediaElement & {
  emitPlay(): void;
  readonly listenerCount: () => number;
} {
  const playListeners = new Set<() => void>();
  return {
    addEventListener(type: string, listener: () => void): void {
      if (type === "play") {
        playListeners.add(listener);
      }
    },
    removeEventListener(type: string, listener: () => void): void {
      if (type === "play") {
        playListeners.delete(listener);
      }
    },
    emitPlay(): void {
      for (const listener of playListeners) {
        listener();
      }
    },
    listenerCount(): number {
      return playListeners.size;
    },
  } as unknown as HTMLMediaElement & { emitPlay(): void; readonly listenerCount: () => number };
}

function createFakeAudioContext() {
  const destination = createMockNode("destination");
  const sources = new Map<HTMLMediaElement, MockNode>();
  const source: MockNode = createMockNode("source-0");
  const gainNodes: Array<GainNodeLike & MockNode & { readonly gain: MockParam }> = [];
  const preampGain = createMockParam(1);
  const preamp: GainNodeLike & MockNode & { readonly gain: MockParam } = {
    ...createMockNode("preamp"),
    gain: preampGain,
  };
  const filters: Array<BiquadFilterNodeLike & MockNode> = [];
  let state: AudioContextState = "suspended";

  const resumeSpy = vi.fn(async () => {
    state = "running";
  });
  const closeSpy = vi.fn(async () => {
    state = "closed";
  });
  const createSourceSpy = vi.fn((mediaElement: HTMLMediaElement) => {
    const existing = sources.get(mediaElement);
    if (existing) {
      throw new Error("createMediaElementSource called twice on same mediaElement");
    }
    const created = sources.size === 0 ? source : createMockNode(`source-${sources.size}`);
    sources.set(mediaElement, created);
    return created;
  });

  const context: AudioContextLike = {
    get state() {
      return state;
    },
    currentTime: 10,
    destination,
    createMediaElementSource: createSourceSpy,
    createGain: () => {
      if (gainNodes.length === 0) {
        gainNodes.push(preamp);
        return preamp;
      }
      const extra: GainNodeLike & MockNode & { readonly gain: MockParam } = {
        ...createMockNode(`gain-${gainNodes.length}`),
        gain: createMockParam(1),
      };
      gainNodes.push(extra);
      return extra;
    },
    createBiquadFilter: () => {
      const node: BiquadFilterNodeLike & MockNode = {
        ...createMockNode(`filter-${filters.length}`),
        type: "peaking",
        frequency: createMockParam(350),
        Q: createMockParam(1),
        gain: createMockParam(0),
      };
      filters.push(node);
      return node;
    },
    resume: resumeSpy,
    close: closeSpy,
  };

  return {
    context,
    destination,
    source,
    sources,
    preamp,
    gainNodes,
    filters,
    resumeSpy,
    closeSpy,
    createSourceSpy,
    setState(next: AudioContextState): void {
      state = next;
    },
  };
}

describe("@hum/web WebAudioEqEngine", () => {
  it("never creates an AudioContext while bypassed so native <audio> remains untouched", () => {
    const factorySpy = vi.fn(() => createFakeAudioContext().context);
    const getAudioSpy = vi.fn(() => createFakeAudioElement());
    const engine = createWebAudioEqEngine({ createAudioContext: factorySpy });

    engine.applySettings({
      bands: { hz60: 4, hz230: -2, hz910: 1, hz3600: 2, hz14000: 3 },
      preampDb: -1,
    });
    engine.setEnabled(false, getAudioSpy);

    expect(engine.isAttached()).toBe(false);
    expect(engine.isEnabled()).toBe(false);
    expect(factorySpy).not.toHaveBeenCalled();
    expect(getAudioSpy).not.toHaveBeenCalled();
  });

  it("lazily attaches 5-band BiquadFilterNode chain + preamp GainNode on enable and routes unity bypass cleanly", () => {
    const fake = createFakeAudioContext();
    const factorySpy = vi.fn(() => fake.context);
    const audio = createFakeAudioElement();
    const engine = createWebAudioEqEngine({ createAudioContext: factorySpy });

    engine.applySettings({
      bands: { hz60: 3.5, hz230: -1.5, hz910: 1, hz3600: 2.5, hz14000: 2 },
      preampDb: -2,
    });

    // Enable EQ -> lazily creates AudioContext and wires filter chain
    engine.setEnabled(true, () => audio);

    expect(factorySpy).toHaveBeenCalledTimes(1);
    expect(fake.createSourceSpy).toHaveBeenCalledTimes(1);
    expect(engine.isAttached()).toBe(true);
    expect(engine.isEnabled()).toBe(true);
    expect(fake.resumeSpy).toHaveBeenCalledTimes(1);

    // Verify 5 filter types & frequencies
    expect(fake.filters).toHaveLength(5);
    expect(fake.filters.map((f) => f.type)).toEqual([
      "lowshelf",
      "peaking",
      "peaking",
      "peaking",
      "highshelf",
    ]);
    expect(fake.filters.map((f) => f.frequency.value)).toEqual([60, 230, 910, 3600, 14000]);
    expect(fake.filters.map((f) => f.gain.value)).toEqual([3.5, -1.5, 1, 2.5, 2]);
    expect(fake.preamp.gain.value).toBeCloseTo(dbToLinearGain(-2), 6);

    // Verify chain wiring: source -> preamp -> f0 -> f1 -> f2 -> f3 -> f4 -> destination
    expect(fake.source.connections).toEqual([fake.preamp]);
    expect(fake.preamp.connections).toEqual([fake.filters[0]]);
    expect(fake.filters[0]?.connections).toEqual([fake.filters[1]]);
    expect(fake.filters[1]?.connections).toEqual([fake.filters[2]]);
    expect(fake.filters[2]?.connections).toEqual([fake.filters[3]]);
    expect(fake.filters[3]?.connections).toEqual([fake.filters[4]]);
    expect(fake.filters[4]?.connections).toEqual([fake.destination]);

    // Live slider update applies clamped values without re-attaching
    engine.applySettings({
      bands: { hz60: 14, hz230: -14, hz910: 0, hz3600: 4, hz14000: -3 },
      preampDb: 6,
    });
    expect(factorySpy).toHaveBeenCalledTimes(1);
    expect(fake.filters.map((f) => f.gain.value)).toEqual([12, -12, 0, 4, -3]);
    expect(fake.preamp.gain.value).toBeCloseTo(dbToLinearGain(6), 6);

    // Toggle Bypass -> routes source directly to destination (unity bypass)
    engine.setEnabled(false, () => audio);
    expect(engine.isEnabled()).toBe(false);
    expect(fake.source.connections).toEqual([fake.destination]);
    expect(fake.preamp.connections).toEqual([]);

    // Re-enable -> reconnects EQ chain and resumes suspended context on audio play
    fake.setState("suspended");
    engine.setEnabled(true, () => audio);
    expect(fake.source.connections).toEqual([fake.preamp]);
    expect(fake.filters[4]?.connections).toEqual([fake.destination]);

    fake.setState("suspended");
    audio.emitPlay();
    expect(fake.resumeSpy).toHaveBeenCalledTimes(3);

    // Dispose cleans up listener and closes AudioContext
    engine.dispose();
    expect(audio.listenerCount()).toBe(0);
    expect(fake.closeSpy).toHaveBeenCalledTimes(1);
    expect(engine.isAttached()).toBe(false);
  });

  it("never creates an AudioContext or calls getAudioElement on iOS WebKit even when enabled", () => {
    const factorySpy = vi.fn(() => createFakeAudioContext().context);
    const getAudioSpy = vi.fn(() => createFakeAudioElement());
    const engine = createWebAudioEqEngine({
      createAudioContext: factorySpy,
      isIosWebKit: () => true,
    });

    engine.applySettings({
      bands: { hz60: 3, hz230: 0, hz910: 0, hz3600: 1, hz14000: 2 },
      preampDb: -1,
    });
    engine.setEnabled(true, getAudioSpy);

    expect(engine.isAttached()).toBe(false);
    expect(engine.isEnabled()).toBe(false);
    expect(factorySpy).not.toHaveBeenCalled();
    expect(getAudioSpy).not.toHaveBeenCalled();
  });

  it("detects iPhone, iPad, iPod, and iPadOS desktop-UA WebKit without false positives on desktop", () => {
    expect(
      isIosWebKit({
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
        platform: "iPhone",
        maxTouchPoints: 5,
      }),
    ).toBe(true);

    expect(
      isIosWebKit({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15",
        platform: "MacIntel",
        maxTouchPoints: 5,
      }),
    ).toBe(true);

    expect(
      isIosWebKit({
        userAgent:
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
        platform: "Win32",
        maxTouchPoints: 0,
      }),
    ).toBe(false);

    expect(
      isIosWebKit({
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 Safari/605.1.15",
        platform: "MacIntel",
        maxTouchPoints: 0,
      }),
    ).toBe(false);

    expect(isIosWebKit(null)).toBe(false);
  });

  it("computes true equal-power cos/sin crossfade curves preserving constant power", () => {
    expect(computeEqualPowerGains(0)).toEqual({ fadeOut: 1, fadeIn: 0 });
    expect(computeEqualPowerGains(1)).toEqual({ fadeOut: 0, fadeIn: 1 });
    const mid = computeEqualPowerGains(0.5);
    expect(mid.fadeOut).toBeCloseTo(Math.SQRT1_2, 6);
    expect(mid.fadeIn).toBeCloseTo(Math.SQRT1_2, 6);

    const outCurve = buildEqualPowerFadeOutCurve(64, 1);
    const inCurve = buildEqualPowerFadeInCurve(64, 1);
    expect(outCurve[0]).toBe(1);
    expect(outCurve[63]).toBe(0);
    expect(inCurve[0]).toBe(0);
    expect(inCurve[63]).toBe(1);

    for (let i = 0; i < 64; i += 1) {
      const power = (outCurve[i] ?? 0) ** 2 + (inCurve[i] ?? 0) ** 2;
      expect(power).toBeCloseTo(1, 5);
    }

    const scaledIn = buildEqualPowerFadeInCurve(16, 1.5);
    expect(scaledIn[0]).toBe(0);
    expect(scaledIn[15]).toBeCloseTo(1.5, 5);
  });

  it("upgrades single-deck EQ graph into dual-deck equal-power crossfade graph without duplicate sources", () => {
    const fake = createFakeAudioContext();
    const factorySpy = vi.fn(() => fake.context);
    const deckA = createFakeAudioElement();
    const deckB = createFakeAudioElement();
    const engine = createWebAudioEqEngine({
      createAudioContext: factorySpy,
      isIosWebKit: () => false,
    });

    // Enable EQ first on Deck A (single-deck mode)
    engine.setEnabled(true, () => deckA);
    expect(engine.isAttached()).toBe(true);
    expect(engine.isDualDeckAttached()).toBe(false);
    expect(fake.createSourceSpy).toHaveBeenCalledTimes(1);

    // Attach dual decks -> reuses AudioContext & Deck A source, adds mixBus + per-deck GainNodes
    expect(engine.attachDualDecks(deckA, deckB)).toBe(true);
    expect(engine.isDualDeckAttached()).toBe(true);
    expect(factorySpy).toHaveBeenCalledTimes(1);
    expect(fake.createSourceSpy).toHaveBeenCalledTimes(2);

    // Re-attaching with swapped order does NOT recreate media sources
    expect(engine.attachDualDecks(deckB, deckA)).toBe(true);
    expect(fake.createSourceSpy).toHaveBeenCalledTimes(2);

    // Verify routing: sourceA -> gainA -> mixBus -> preamp -> filters -> destination
    const mixBus = fake.gainNodes[1];
    const gainA = fake.gainNodes[2];
    const gainB = fake.gainNodes[3];
    expect(mixBus).toBeDefined();
    expect(gainA).toBeDefined();
    expect(gainB).toBeDefined();
    expect(fake.sources.get(deckA)?.connections).toEqual([gainA]);
    expect(fake.sources.get(deckB)?.connections).toEqual([gainB]);
    expect(gainA?.connections).toEqual([mixBus]);
    expect(gainB?.connections).toEqual([mixBus]);
    expect(mixBus?.connections).toEqual([fake.preamp]);
    expect(fake.filters[4]?.connections).toEqual([fake.destination]);

    // Schedule equal-power crossfade with loudness trim scale
    expect(engine.scheduleCrossfade(deckA, deckB, 5, { toGainScale: 1.25 })).toBe(true);
    expect(gainA?.gain.lastCurveDuration).toBe(5);
    expect(gainB?.gain.lastCurveDuration).toBe(5);
    expect(gainA?.gain.lastCurve?.[0]).toBeCloseTo(1, 5);
    expect(gainA?.gain.lastCurve?.[63]).toBe(0);
    expect(gainB?.gain.lastCurve?.[0]).toBe(0);
    expect(gainB?.gain.lastCurve?.[63]).toBeCloseTo(1.25, 5);

    // Cancel crossfade restores Deck A to 1 and silences Deck B to 0
    engine.cancelCrossfade(deckA, deckB);
    expect(gainA?.gain.value).toBe(1);
    expect(gainB?.gain.value).toBe(0);
    expect(gainA?.gain.cancelCount).toBeGreaterThanOrEqual(2);
    expect(gainB?.gain.cancelCount).toBeGreaterThanOrEqual(2);

    // Toggle EQ off while dual-deck is attached -> mixBus routes directly to destination
    engine.setEnabled(false, () => deckA);
    expect(mixBus?.connections).toEqual([fake.destination]);
    expect(gainA?.connections).toEqual([mixBus]);
    expect(gainB?.connections).toEqual([mixBus]);

    // Complete crossfade swaps unity gain to Deck B and silences Deck A
    expect(engine.scheduleCrossfade(deckA, deckB, 4)).toBe(true);
    engine.completeCrossfade(deckB, deckA);
    expect(gainB?.gain.value).toBe(1);
    expect(gainA?.gain.value).toBe(0);

    // Dispose detaches both decks' play listeners and closes context
    engine.dispose();
    expect(deckA.listenerCount()).toBe(0);
    expect(deckB.listenerCount()).toBe(0);
    expect(fake.closeSpy).toHaveBeenCalledTimes(1);
  });

  it("completely bypasses dual-deck attachment and crossfade scheduling on iOS WebKit", () => {
    const factorySpy = vi.fn(() => createFakeAudioContext().context);
    const deckA = createFakeAudioElement();
    const deckB = createFakeAudioElement();
    const engine = createWebAudioEqEngine({
      createAudioContext: factorySpy,
      isIosWebKit: () => true,
    });

    expect(engine.attachDualDecks(deckA, deckB)).toBe(false);
    expect(engine.scheduleCrossfade(deckA, deckB, 6)).toBe(false);
    expect(engine.isAttached()).toBe(false);
    expect(engine.isDualDeckAttached()).toBe(false);
    expect(factorySpy).not.toHaveBeenCalled();
  });
});
