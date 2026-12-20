export const PLAYBACK_LOG_CAPACITY = 40;

export type PlaybackLogEventType =
  | "ended"
  | "play"
  | "playing"
  | "pause"
  | "stalled"
  | "waiting"
  | "suspend"
  | "emptied"
  | "error"
  | "visibilitychange"
  | "watchdog-recover"
  | "offline-skip";

export type PlaybackAudioSource = "sw-or-network" | "blob";

export interface PlaybackLogEntry {
  readonly timestamp: string;
  readonly event: PlaybackLogEventType;
  readonly trackId: string | null;
  readonly source: PlaybackAudioSource;
  readonly currentTime: number;
  readonly readyState: number;
  readonly networkState: number;
  readonly visibilityState: string;
  readonly detail?: string | undefined;
}

export interface PlaybackLogRecordInput {
  readonly event: PlaybackLogEventType;
  readonly trackId: string | null;
  readonly source: PlaybackAudioSource;
  readonly currentTime: number;
  readonly readyState: number;
  readonly networkState: number;
  readonly visibilityState: string;
  readonly detail?: string | undefined;
}

export interface PlaybackDebugLogOptions {
  readonly capacity?: number | undefined;
  readonly now?: (() => string) | undefined;
}

export interface PlaybackDebugLog {
  record(input: PlaybackLogRecordInput): PlaybackLogEntry;
  getEntries(): readonly PlaybackLogEntry[];
  clear(): void;
  subscribe(listener: () => void): () => void;
  formatForCopy(): string;
}

function normalizeTime(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return 0;
  }
  return Math.round(seconds * 100) / 100;
}

export function readDocumentVisibilityState(): string {
  if (typeof document !== "undefined" && typeof document.visibilityState === "string") {
    return document.visibilityState;
  }
  return "unknown";
}

export function formatPlaybackDebugLog(entries: readonly PlaybackLogEntry[]): string {
  if (entries.length === 0) {
    return "(no playback events recorded)";
  }
  return entries
    .map((entry) => {
      const track = entry.trackId ?? "-";
      const timeStr = entry.currentTime.toFixed(2);
      const base = `${entry.timestamp} | ${entry.event} | track=${track} | src=${entry.source} | t=${timeStr}s | rs=${entry.readyState} | ns=${entry.networkState} | vis=${entry.visibilityState}`;
      return entry.detail ? `${base} | ${entry.detail}` : base;
    })
    .join("\n");
}

/**
 * Fixed-capacity in-memory ring buffer of playback lifecycle events for on-device iOS/PWA
 * diagnostics (including Airplane Mode).
 */
export function createPlaybackDebugLog(options: PlaybackDebugLogOptions = {}): PlaybackDebugLog {
  const capacity = Math.max(1, Math.floor(options.capacity ?? PLAYBACK_LOG_CAPACITY));
  const now = options.now ?? (() => new Date().toISOString());

  let entries: readonly PlaybackLogEntry[] = [];
  const listeners = new Set<() => void>();

  function notify(): void {
    for (const listener of listeners) {
      listener();
    }
  }

  return {
    record(input: PlaybackLogRecordInput): PlaybackLogEntry {
      const entry: PlaybackLogEntry = {
        timestamp: now(),
        event: input.event,
        trackId: input.trackId,
        source: input.source,
        currentTime: normalizeTime(input.currentTime),
        readyState: input.readyState,
        networkState: input.networkState,
        visibilityState: input.visibilityState,
        ...(input.detail !== undefined ? { detail: input.detail } : {}),
      };

      const next =
        entries.length >= capacity ? entries.slice(entries.length - capacity + 1) : entries;
      entries = [...next, entry];
      notify();
      return entry;
    },

    getEntries(): readonly PlaybackLogEntry[] {
      return entries;
    },

    clear(): void {
      if (entries.length === 0) {
        return;
      }
      entries = [];
      notify();
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    formatForCopy(): string {
      return formatPlaybackDebugLog(entries);
    },
  };
}

export const defaultPlaybackDebugLog: PlaybackDebugLog = createPlaybackDebugLog();
