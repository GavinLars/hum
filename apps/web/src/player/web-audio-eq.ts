import {
  EQ_BAND_DEFINITIONS,
  type EqBandKey,
  type EqSettings,
  FLAT_EQ_SETTINGS,
  clampEqDb,
  dbToLinearGain,
} from "@hum/domain";

export interface AudioParamLike {
  value: number;
  setValueAtTime?(value: number, startTime: number): void;
  setTargetAtTime?(target: number, startTime: number, timeConstant: number): void;
  setValueCurveAtTime?(values: Float32Array | number[], startTime: number, duration: number): void;
  cancelScheduledValues?(cancelTime: number): void;
}

export interface AudioNodeLike {
  connect(destination: AudioNodeLike): void;
  disconnect(): void;
}

export interface GainNodeLike extends AudioNodeLike {
  readonly gain: AudioParamLike;
}

export interface BiquadFilterNodeLike extends AudioNodeLike {
  type: BiquadFilterType;
  readonly frequency: AudioParamLike;
  readonly Q: AudioParamLike;
  readonly gain: AudioParamLike;
}

export interface AudioContextLike {
  readonly state: AudioContextState;
  readonly currentTime: number;
  readonly destination: AudioNodeLike;
  createMediaElementSource(mediaElement: HTMLMediaElement): AudioNodeLike;
  createGain(): GainNodeLike;
  createBiquadFilter(): BiquadFilterNodeLike;
  resume(): Promise<void>;
  close(): Promise<void>;
}

export interface NavigatorLike {
  readonly userAgent?: string | undefined;
  readonly platform?: string | undefined;
  readonly maxTouchPoints?: number | undefined;
}

/**
 * Returns true on iOS / iPadOS WebKit where attaching `AudioContext` /
 * `createMediaElementSource` to `<audio>` causes background/lock-screen audio
 * to be suspended and go silent.
 */
export function isIosWebKit(nav?: NavigatorLike | null): boolean {
  const target: NavigatorLike | undefined =
    nav === undefined
      ? typeof navigator !== "undefined"
        ? navigator
        : undefined
      : (nav ?? undefined);
  if (!target) {
    return false;
  }
  const ua = target.userAgent ?? "";
  if (/\b(iPhone|iPad|iPod)\b/i.test(ua)) {
    return true;
  }
  return target.platform === "MacIntel" && (target.maxTouchPoints ?? 0) > 1;
}

export const EQUAL_POWER_CURVE_STEPS = 64;
const MIN_GAIN_SCALE = 0.05;
const MAX_GAIN_SCALE = 4;

/**
 * Computes equal-power crossfade gains `(fadeOut, fadeIn)` at normalized progress `p` in `[0, 1]`:
 * `fadeOut = cos(p * pi/2)`, `fadeIn = sin(p * pi/2)`, preserving `fadeOut^2 + fadeIn^2 = 1`.
 */
export function computeEqualPowerGains(progress: number): {
  readonly fadeOut: number;
  readonly fadeIn: number;
} {
  const clamped = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
  const angle = clamped * (Math.PI / 2);
  const rawOut = Math.cos(angle);
  const rawIn = Math.sin(angle);
  return {
    fadeOut: rawOut < 1e-7 ? 0 : rawOut,
    fadeIn: rawIn < 1e-7 ? 0 : rawIn,
  };
}

function sanitizeLinearScale(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) {
    return 1;
  }
  return Math.max(MIN_GAIN_SCALE, Math.min(MAX_GAIN_SCALE, scale));
}

export function buildEqualPowerFadeOutCurve(
  steps = EQUAL_POWER_CURVE_STEPS,
  scale = 1,
): Float32Array {
  const count = Math.max(2, Math.floor(steps));
  const safeScale = sanitizeLinearScale(scale);
  const curve = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const progress = i / (count - 1);
    curve[i] = computeEqualPowerGains(progress).fadeOut * safeScale;
  }
  curve[0] = safeScale;
  curve[count - 1] = 0;
  return curve;
}

export function buildEqualPowerFadeInCurve(
  steps = EQUAL_POWER_CURVE_STEPS,
  scale = 1,
): Float32Array {
  const count = Math.max(2, Math.floor(steps));
  const safeScale = sanitizeLinearScale(scale);
  const curve = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const progress = i / (count - 1);
    curve[i] = computeEqualPowerGains(progress).fadeIn * safeScale;
  }
  curve[0] = 0;
  curve[count - 1] = safeScale;
  return curve;
}

export interface ScheduleCrossfadeOptions {
  /** Optional linear gain scale for the outgoing deck (default 1.0). */
  readonly fromGainScale?: number | undefined;
  /** Optional linear gain scale for the incoming deck (e.g. loudness-match trim, default 1.0). */
  readonly toGainScale?: number | undefined;
}

export interface WebAudioEqEngineOptions {
  /** Optional AudioContext factory override for unit tests. */
  readonly createAudioContext?: (() => AudioContextLike) | undefined;
  /** Optional iOS WebKit detector override for unit tests. Defaults to `isIosWebKit`. */
  readonly isIosWebKit?: (() => boolean) | undefined;
}

export interface WebAudioEqEngine {
  isAttached(): boolean;
  isDualDeckAttached(): boolean;
  isEnabled(): boolean;
  setEnabled(enabled: boolean, getAudioElement: () => HTMLMediaElement): void;
  applySettings(settings: EqSettings): void;
  attachDualDecks(primaryAudio: HTMLMediaElement, secondaryAudio: HTMLMediaElement): boolean;
  scheduleCrossfade(
    fromAudio: HTMLMediaElement,
    toAudio: HTMLMediaElement,
    durationSeconds: number,
    options?: ScheduleCrossfadeOptions,
  ): boolean;
  completeCrossfade(activeAudio: HTMLMediaElement, inactiveAudio: HTMLMediaElement): void;
  cancelCrossfade(activeAudio: HTMLMediaElement, inactiveAudio: HTMLMediaElement): void;
  dispose(): void;
}

interface AttachedDeckNode {
  readonly audio: HTMLMediaElement;
  readonly source: AudioNodeLike;
  readonly gain: GainNodeLike;
  readonly handleAudioPlay: () => void;
}

interface DualDeckState {
  readonly mixBus: GainNodeLike;
  readonly decks: Map<HTMLMediaElement, AttachedDeckNode>;
}

interface AttachedGraph {
  readonly context: AudioContextLike;
  readonly audio: HTMLMediaElement;
  readonly source: AudioNodeLike;
  readonly preamp: GainNodeLike;
  readonly filters: ReadonlyMap<EqBandKey, BiquadFilterNodeLike>;
  readonly orderedFilters: readonly BiquadFilterNodeLike[];
  readonly handleAudioPlay: () => void;
  dualDeck: DualDeckState | null;
  routedThroughEq: boolean;
}

const SMOOTHING_TIME_CONSTANT_SECONDS = 0.015;

function setParamSmoothly(param: AudioParamLike, value: number, currentTime: number): void {
  if (typeof param.setTargetAtTime === "function") {
    param.setTargetAtTime(value, currentTime, SMOOTHING_TIME_CONSTANT_SECONDS);
  } else {
    param.value = value;
  }
}

function setParamImmediate(param: AudioParamLike, value: number, currentTime: number): void {
  param.cancelScheduledValues?.(currentTime);
  if (typeof param.setValueAtTime === "function") {
    param.setValueAtTime(value, currentTime);
  }
  param.value = value;
}

function scheduleGainCurve(
  param: AudioParamLike,
  curve: Float32Array,
  startTime: number,
  durationSeconds: number,
): void {
  param.cancelScheduledValues?.(startTime);
  if (typeof param.setValueCurveAtTime === "function") {
    try {
      param.setValueCurveAtTime(curve, startTime, durationSeconds);
      return;
    } catch {
      // Fall back to direct target assignment if browser rejects overlapping curve.
    }
  }
  const finalValue = curve[curve.length - 1] ?? 0;
  param.value = finalValue;
}

function createBrowserAudioContext(): AudioContextLike | null {
  if (typeof globalThis === "undefined") {
    return null;
  }
  const win = globalThis as {
    readonly AudioContext?: (new () => AudioContextLike) | undefined;
    readonly webkitAudioContext?: (new () => AudioContextLike) | undefined;
  };
  const Ctor = win.AudioContext ?? win.webkitAudioContext;
  if (!Ctor) {
    return null;
  }
  return new Ctor();
}

/**
 * Lazy Web Audio API 5-band BiquadFilterNode + GainNode equalizer & Desktop dual-deck
 * equal-power crossfade engine.
 *
 * iOS WebKit background playback invariant:
 * - On iOS/iPadOS WebKit (`isIosWebKit() === true`), `AudioContext` and
 *   `createMediaElementSource` are NEVER created—even when EQ or Crossfade is enabled—so
 *   pure native `<audio>` keeps playing seamlessly on app switch and screen lock.
 * - On desktop/other browsers, `AudioContext` is lazily created only once EQ is enabled
 *   or dual-deck Crossfade attaches. Once attached in the current session, toggling EQ
 *   Bypass switches cleanly between `preamp -> 5-band filters -> destination` and unity bypass
 *   while preserving both decks' equal-power crossfade `GainNode`s.
 */
export function createWebAudioEqEngine(options: WebAudioEqEngineOptions = {}): WebAudioEqEngine {
  const checkIosWebKit = options.isIosWebKit ?? (() => isIosWebKit());
  let enabled = false;
  let currentSettings: EqSettings = FLAT_EQ_SETTINGS;
  let graph: AttachedGraph | null = null;

  function applySettingsToGraph(target: AttachedGraph, settings: EqSettings): void {
    const now = target.context.currentTime;
    setParamSmoothly(target.preamp.gain, dbToLinearGain(settings.preampDb), now);
    for (const def of EQ_BAND_DEFINITIONS) {
      const filter = target.filters.get(def.key);
      if (filter) {
        setParamSmoothly(filter.gain, clampEqDb(settings.bands[def.key]), now);
      }
    }
  }

  function routeGraph(target: AttachedGraph, active: boolean): void {
    const inputNode: AudioNodeLike = target.dualDeck ? target.dualDeck.mixBus : target.source;
    try {
      inputNode.disconnect();
    } catch {
      // Node may not be connected yet.
    }
    try {
      target.preamp.disconnect();
    } catch {
      // Ignore disconnect errors on initial routing.
    }
    for (const filter of target.orderedFilters) {
      try {
        filter.disconnect();
      } catch {
        // Ignore disconnect errors on initial routing.
      }
    }

    if (!active) {
      inputNode.connect(target.context.destination);
      target.routedThroughEq = false;
      return;
    }

    let previous: AudioNodeLike = inputNode;
    previous.connect(target.preamp);
    previous = target.preamp;
    for (const filter of target.orderedFilters) {
      previous.connect(filter);
      previous = filter;
    }
    previous.connect(target.context.destination);
    target.routedThroughEq = true;
    applySettingsToGraph(target, currentSettings);
  }

  function resumeContextIfSuspended(context: AudioContextLike): void {
    if (context.state === "suspended") {
      void context.resume().catch(() => {
        // Browsers may block resume until the next user gesture; play listener retries.
      });
    }
  }

  function ensureAttached(audio: HTMLMediaElement): AttachedGraph | null {
    if (graph) {
      return graph;
    }

    const context = options.createAudioContext
      ? options.createAudioContext()
      : createBrowserAudioContext();
    if (!context) {
      return null;
    }

    const source = context.createMediaElementSource(audio);
    const preamp = context.createGain();
    const filters = new Map<EqBandKey, BiquadFilterNodeLike>();
    const orderedFilters: BiquadFilterNodeLike[] = [];

    for (const def of EQ_BAND_DEFINITIONS) {
      const filter = context.createBiquadFilter();
      filter.type = def.filterType;
      filter.frequency.value = def.frequencyHz;
      filter.Q.value = def.q;
      filter.gain.value = clampEqDb(currentSettings.bands[def.key]);
      filters.set(def.key, filter);
      orderedFilters.push(filter);
    }
    preamp.gain.value = dbToLinearGain(currentSettings.preampDb);

    const handleAudioPlay = (): void => {
      resumeContextIfSuspended(context);
    };
    audio.addEventListener("play", handleAudioPlay);

    graph = {
      context,
      audio,
      source,
      preamp,
      filters,
      orderedFilters,
      handleAudioPlay,
      dualDeck: null,
      routedThroughEq: false,
    };

    return graph;
  }

  function attachDeckToDualBus(
    target: AttachedGraph,
    dual: DualDeckState,
    audio: HTMLMediaElement,
    initialGain: number,
  ): AttachedDeckNode {
    const existing = dual.decks.get(audio);
    if (existing) {
      return existing;
    }
    const source = target.context.createMediaElementSource(audio);
    const gain = target.context.createGain();
    gain.gain.value = initialGain;
    source.connect(gain);
    gain.connect(dual.mixBus);
    const handleAudioPlay = (): void => {
      resumeContextIfSuspended(target.context);
    };
    audio.addEventListener("play", handleAudioPlay);
    const deck: AttachedDeckNode = { audio, source, gain, handleAudioPlay };
    dual.decks.set(audio, deck);
    return deck;
  }

  function ensureDualDecksAttached(
    primaryAudio: HTMLMediaElement,
    secondaryAudio: HTMLMediaElement,
  ): AttachedGraph | null {
    if (checkIosWebKit()) {
      return null;
    }
    const target = ensureAttached(primaryAudio);
    if (!target) {
      return null;
    }

    if (!target.dualDeck) {
      try {
        target.source.disconnect();
      } catch {
        // Ignore disconnect errors when upgrading from single-deck to dual-deck.
      }
      const mixBus = target.context.createGain();
      mixBus.gain.value = 1;
      const primaryGain = target.context.createGain();
      primaryGain.gain.value = 1;
      target.source.connect(primaryGain);
      primaryGain.connect(mixBus);

      const decks = new Map<HTMLMediaElement, AttachedDeckNode>();
      decks.set(target.audio, {
        audio: target.audio,
        source: target.source,
        gain: primaryGain,
        handleAudioPlay: target.handleAudioPlay,
      });

      target.dualDeck = { mixBus, decks };
      if (primaryAudio !== target.audio) {
        attachDeckToDualBus(target, target.dualDeck, primaryAudio, 1);
      }
      attachDeckToDualBus(target, target.dualDeck, secondaryAudio, 0);
      routeGraph(target, enabled);
      return target;
    }

    attachDeckToDualBus(target, target.dualDeck, primaryAudio, 1);
    attachDeckToDualBus(target, target.dualDeck, secondaryAudio, 0);
    return target;
  }

  return {
    isAttached(): boolean {
      return graph !== null;
    },

    isDualDeckAttached(): boolean {
      return graph?.dualDeck !== null && graph?.dualDeck !== undefined;
    },

    isEnabled(): boolean {
      return enabled;
    },

    setEnabled(nextEnabled: boolean, getAudioElement: () => HTMLMediaElement): void {
      if (checkIosWebKit()) {
        enabled = false;
        return;
      }
      enabled = nextEnabled;
      if (!nextEnabled) {
        if (graph?.routedThroughEq) {
          routeGraph(graph, false);
        }
        return;
      }

      const audio = getAudioElement();
      const attached = ensureAttached(audio);
      if (!attached) {
        return;
      }

      if (!attached.routedThroughEq) {
        routeGraph(attached, true);
      } else {
        applySettingsToGraph(attached, currentSettings);
      }
      resumeContextIfSuspended(attached.context);
    },

    applySettings(settings: EqSettings): void {
      currentSettings = settings;
      if (enabled && graph && graph.routedThroughEq) {
        applySettingsToGraph(graph, settings);
      }
    },

    attachDualDecks(primaryAudio: HTMLMediaElement, secondaryAudio: HTMLMediaElement): boolean {
      if (checkIosWebKit() || primaryAudio === secondaryAudio) {
        return false;
      }
      const attached = ensureDualDecksAttached(primaryAudio, secondaryAudio);
      if (!attached) {
        return false;
      }
      resumeContextIfSuspended(attached.context);
      return true;
    },

    scheduleCrossfade(
      fromAudio: HTMLMediaElement,
      toAudio: HTMLMediaElement,
      durationSeconds: number,
      scheduleOptions?: ScheduleCrossfadeOptions,
    ): boolean {
      if (
        checkIosWebKit() ||
        fromAudio === toAudio ||
        !Number.isFinite(durationSeconds) ||
        durationSeconds <= 0
      ) {
        return false;
      }
      const attached = ensureDualDecksAttached(fromAudio, toAudio);
      const dual = attached?.dualDeck;
      if (!attached || !dual) {
        return false;
      }
      const fromDeck = dual.decks.get(fromAudio);
      const toDeck = dual.decks.get(toAudio);
      if (!fromDeck || !toDeck) {
        return false;
      }
      resumeContextIfSuspended(attached.context);
      const now = attached.context.currentTime;
      const fadeOutCurve = buildEqualPowerFadeOutCurve(
        EQUAL_POWER_CURVE_STEPS,
        scheduleOptions?.fromGainScale ?? 1,
      );
      const fadeInCurve = buildEqualPowerFadeInCurve(
        EQUAL_POWER_CURVE_STEPS,
        scheduleOptions?.toGainScale ?? 1,
      );
      scheduleGainCurve(fromDeck.gain.gain, fadeOutCurve, now, durationSeconds);
      scheduleGainCurve(toDeck.gain.gain, fadeInCurve, now, durationSeconds);
      return true;
    },

    completeCrossfade(activeAudio: HTMLMediaElement, inactiveAudio: HTMLMediaElement): void {
      const dual = graph?.dualDeck;
      if (!graph || !dual) {
        return;
      }
      const now = graph.context.currentTime;
      const activeDeck = dual.decks.get(activeAudio);
      const inactiveDeck = dual.decks.get(inactiveAudio);
      if (inactiveDeck) {
        setParamImmediate(inactiveDeck.gain.gain, 0, now);
      }
      if (activeDeck) {
        activeDeck.gain.gain.cancelScheduledValues?.(now);
        setParamSmoothly(activeDeck.gain.gain, 1, now);
      }
    },

    cancelCrossfade(activeAudio: HTMLMediaElement, inactiveAudio: HTMLMediaElement): void {
      const dual = graph?.dualDeck;
      if (!graph || !dual) {
        return;
      }
      const now = graph.context.currentTime;
      const activeDeck = dual.decks.get(activeAudio);
      const inactiveDeck = dual.decks.get(inactiveAudio);
      if (activeDeck) {
        setParamImmediate(activeDeck.gain.gain, 1, now);
      }
      if (inactiveDeck) {
        setParamImmediate(inactiveDeck.gain.gain, 0, now);
      }
    },

    dispose(): void {
      const current = graph;
      graph = null;
      enabled = false;
      if (!current) {
        return;
      }
      current.audio.removeEventListener("play", current.handleAudioPlay);
      if (current.dualDeck) {
        for (const deck of current.dualDeck.decks.values()) {
          if (deck.audio !== current.audio) {
            deck.audio.removeEventListener("play", deck.handleAudioPlay);
          }
          try {
            deck.source.disconnect();
            deck.gain.disconnect();
          } catch {
            // Ignore teardown disconnect errors.
          }
        }
        try {
          current.dualDeck.mixBus.disconnect();
        } catch {
          // Ignore teardown disconnect errors.
        }
      } else {
        try {
          current.source.disconnect();
        } catch {
          // Ignore teardown disconnect errors.
        }
      }
      try {
        current.preamp.disconnect();
        for (const filter of current.orderedFilters) {
          filter.disconnect();
        }
      } catch {
        // Ignore teardown disconnect errors.
      }
      void current.context.close().catch(() => {
        // Ignore context close errors during teardown.
      });
    },
  };
}
