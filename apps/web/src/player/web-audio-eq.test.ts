import { dbToLinearGain } from "@hum/domain";
import { describe, expect, it, vi } from "vitest";
import {
  type AudioContextLike,
  type AudioNodeLike,
  type AudioParamLike,
  type BiquadFilterNodeLike,
  type GainNodeLike,
  createWebAudioEqEngine,
  isIosWebKit,
} from "./web-audio-eq.js";

interface MockNode extends AudioNodeLike {
  readonly label: string;
  readonly connections: AudioNodeLike[];
}

function createMockParam(initial = 0): AudioParamLike & { lastTarget: number } {
  const param = {
    value: initial,
    lastTarget: initial,
    setTargetAtTime(target: number): void {
      param.value = target;
      param.lastTarget = target;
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
  const source = createMockNode("source");
  const preampGain = createMockParam(1);
  const preamp: GainNodeLike & MockNode = {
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
  const createSourceSpy = vi.fn(() => source);

  const context: AudioContextLike = {
    get state() {
      return state;
    },
    currentTime: 10,
    destination,
    createMediaElementSource: createSourceSpy,
    createGain: () => preamp,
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
    preamp,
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
});
