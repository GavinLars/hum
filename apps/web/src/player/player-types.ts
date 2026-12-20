import type { PlaybackQueue, Track } from "@hum/domain";
import type { FlushedPlayEvent } from "./listening-tracker";
import type { PlaybackDebugLog } from "./playback-log";

export interface AudioPlayerController {
  readonly queue: PlaybackQueue;
  readonly currentTrack: Track | null;
  readonly queuedTracks: readonly Track[];
  readonly isPlaying: boolean;
  readonly isBuffering: boolean;
  readonly currentTime: number;
  readonly duration: number;
  readonly volume: number;
  readonly muted: boolean;
  readonly errorMessage: string | null;
  readonly statusNotice: string | null;
  playTrackFromList(track: Track, contextTracks: readonly Track[]): void;
  togglePlayPause(): void;
  playNext(): void;
  playPrevious(): void;
  seekTo(seconds: number): void;
  setVolume(volume: number): void;
  toggleMute(): void;
  toggleShuffle(): void;
  toggleRepeat(): void;
  jumpToIndex(index: number): void;
  enqueueTrack(track: Track): void;
  playTrackNext(track: Track): void;
  reorderQueue(fromIndex: number, toIndex: number): void;
  removeQueueIndex(index: number): void;
  clearQueue(): void;
  stopAndClearQueue(): void;
  syncTrack(updated: Track): void;
  getAudioElement(): HTMLAudioElement;
  getCurrentAudioTime(): number;
}

export interface UseAudioPlayerOptions {
  readonly onTrackPlayed?: ((updatedTrack: Track) => void) | undefined;
  readonly resolveOfflineAudioUrl?: ((trackId: string) => Promise<string | null>) | undefined;
  readonly onQueueOfflinePlayEvent?:
    | ((event: FlushedPlayEvent) => Promise<void> | void)
    | undefined;
  readonly playbackLog?: PlaybackDebugLog | undefined;
}
