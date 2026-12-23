import type {
  FlowOrderMode,
  PlaybackContextSource,
  PlaybackQueue,
  PlaybackQueueMetrics,
  PlaybackQueueState,
  RadioSeed,
  StreamAudioVariant,
  Track,
} from "@hum/domain";
import type { FlushedPlayEvent } from "./listening-tracker";
import type { PlaybackDebugLog } from "./playback-log";
import type { DjSessionController } from "./use-dj-session";
import type { StartRadioOptions } from "./use-queue-autoplay";
import type { QueueUndoAction } from "./use-queue-undo";
import type { SleepTimerController } from "./use-sleep-timer";
import type { WebAudioEqEngine } from "./web-audio-eq";

export interface AudioPlayerController {
  readonly queue: PlaybackQueue;
  readonly queueState: PlaybackQueueState;
  readonly currentTrack: Track | null;
  readonly queuedTracks: readonly Track[];
  readonly historyTracks: readonly Track[];
  readonly manualQueueTracks: readonly Track[];
  readonly contextQueueTracks: readonly Track[];
  readonly contextSource: PlaybackContextSource | null;
  readonly queueMetrics: PlaybackQueueMetrics;
  readonly undoAction: QueueUndoAction | null;
  readonly isPlaying: boolean;
  readonly isBuffering: boolean;
  readonly currentTime: number;
  readonly duration: number;
  readonly volume: number;
  readonly muted: boolean;
  readonly errorMessage: string | null;
  readonly statusNotice: string | null;
  readonly autoplayEnabled: boolean;
  readonly isLoadingAutoplay: boolean;
  readonly isStartingRadio: boolean;
  readonly isFlowOrdering: boolean;
  readonly dj: DjSessionController;
  readonly sleepTimer: SleepTimerController;
  playTrackFromList(
    track: Track,
    contextTracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ): void;
  shuffleTracksFromList(
    contextTracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ): void;
  playTracksInFlowOrder(
    contextTracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
    mode?: FlowOrderMode,
  ): Promise<void>;
  flowOrderQueue(mode?: FlowOrderMode): Promise<void>;
  togglePlayPause(): void;
  playNext(): void;
  playPrevious(): void;
  seekTo(seconds: number): void;
  setVolume(volume: number): void;
  toggleMute(): void;
  toggleShuffle(): void;
  toggleRepeat(): void;
  toggleAutoplay(): void;
  startRadio(seed: RadioSeed, options?: StartRadioOptions): Promise<void>;
  jumpToIndex(index: number): void;
  enqueueTrack(track: Track): void;
  playTrackNext(track: Track): void;
  reorderQueue(fromIndex: number, toIndex: number): void;
  removeQueueIndex(index: number): void;
  clearManualQueue(): void;
  clearQueue(): void;
  undoQueueChange(): void;
  dismissUndoAction(): void;
  stopAndClearQueue(): void;
  prepareForProfileSwitch(): void;
  syncTrack(updated: Track): void;
  getAudioElement(): HTMLAudioElement;
  getCurrentAudioTime(): number;
  readonly webAudioEngine: WebAudioEqEngine;
}

export interface UseAudioPlayerOptions {
  readonly profileId?: string | undefined;
  readonly isOnline?: boolean | undefined;
  readonly isAuthenticated?: boolean | undefined;
  readonly familyMode?: boolean | undefined;
  readonly crossfadeSeconds?: number | undefined;
  readonly smartCrossfade?: boolean | undefined;
  readonly getEqLoudnessState?:
    | (() => { readonly eqEnabled: boolean; readonly loudnessNormalizationEnabled: boolean })
    | undefined;
  readonly onTrackPlayed?: ((updatedTrack: Track) => void) | undefined;
  readonly resolveOfflineAudioUrl?:
    | ((trackId: string, variant?: StreamAudioVariant) => Promise<string | null>)
    | undefined;
  readonly onQueueOfflinePlayEvent?:
    | ((event: FlushedPlayEvent) => Promise<void> | void)
    | undefined;
  readonly playbackLog?: PlaybackDebugLog | undefined;
}
