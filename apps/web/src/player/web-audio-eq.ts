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
  setTargetAtTime?(target: number, startTime: number, timeConstant: number): void;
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

export interface WebAudioEqEngineOptions {
  /** Optional AudioContext factory override for unit tests. */
  readonly createAudioContext?: (() => AudioContextLike) | undefined;
  /** Optional iOS WebKit detector override for unit tests. Defaults to `isIosWebKit`. */
  readonly isIosWebKit?: (() => boolean) | undefined;
}

export interface WebAudioEqEngine {
  isAttached(): boolean;
  isEnabled(): boolean;
  setEnabled(enabled: boolean, getAudioElement: () => HTMLMediaElement): void;
  applySettings(settings: EqSettings): void;
  dispose(): void;
}

interface AttachedGraph {
  readonly context: AudioContextLike;
  readonly audio: HTMLMediaElement;
  readonly source: AudioNodeLike;
  readonly preamp: GainNodeLike;
  readonly filters: ReadonlyMap<EqBandKey, BiquadFilterNodeLike>;
  readonly orderedFilters: readonly BiquadFilterNodeLike[];
  readonly handleAudioPlay: () => void;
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
 * Lazy Web Audio API 5-band BiquadFilterNode + GainNode equalizer engine.
 *
 * iOS WebKit background playback invariant:
 * - On iOS/iPadOS WebKit (`isIosWebKit() === true`), `AudioContext` and
 *   `createMediaElementSource` are NEVER created—even when EQ is enabled—so
 *   pure native `<audio>` keeps playing seamlessly on app switch and screen lock.
 * - On desktop/other browsers, `AudioContext` is lazily created only once EQ is enabled.
 *   Once attached in the current session, toggling Bypass switches cleanly between
 *   `source -> preamp -> 5-band filters -> destination` and unity `source -> destination`.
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
    try {
      target.source.disconnect();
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
      target.source.connect(target.context.destination);
      target.routedThroughEq = false;
      return;
    }

    let previous: AudioNodeLike = target.source;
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
      routedThroughEq: false,
    };

    return graph;
  }

  return {
    isAttached(): boolean {
      return graph !== null;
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

    dispose(): void {
      const current = graph;
      graph = null;
      enabled = false;
      if (!current) {
        return;
      }
      current.audio.removeEventListener("play", current.handleAudioPlay);
      try {
        current.source.disconnect();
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
