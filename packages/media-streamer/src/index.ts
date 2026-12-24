/**
 * Deep module entry point for path-safe HTTP Range streaming and FFmpeg transcoding.
 */

export {
  type AnalyzeTrackAudioOptions,
  DEFAULT_AUDIO_ANALYSIS_TIMEOUT_MS,
  type TrackAudioAnalysisMeasurement,
  analyzeTrackAudio,
  buildFfmpegAudioAnalysisArgs,
} from "./audio-analyzer.js";
export { MediaStreamerError, type MediaStreamerErrorCode } from "./errors.js";
export {
  type LiveTranscodeStreamHandle,
  type OpenLiveTranscodeStreamOptions,
  buildFfmpegLiveTranscodeArgs,
  getLiveTranscodeContentType,
  openLiveTranscodeStream,
} from "./live-transcode-stream.js";
export {
  type ContainedTrackFile,
  resolveContainedCleanVariantFile,
  resolveContainedTrackFile,
} from "./path-containment.js";
export {
  COMPACT_QUALITY_TRANSCODE_BITRATE_KBPS,
  DEFAULT_TRANSCODE_BITRATE_KBPS,
  type DirectStreamNegotiationReason,
  FFMPEG_ALLOWED_INPUT_FORMATS,
  HIGH_QUALITY_TRANSCODE_BITRATE_KBPS,
  LOSSY_TRANSCODE_FLOOR_BITRATE_KBPS,
  MAX_TRANSCODE_BITRATE_KBPS,
  MIN_TRANSCODE_BITRATE_KBPS,
  type ResolvedDirectStream,
  type ResolvedStream,
  type ResolvedTranscodedStream,
  type StreamNegotiationReason,
  type StreamProfileContext,
  type StreamableTrack,
  TRANSCODE_FORMATS,
  type TranscodeFormat,
  type TranscodedStreamNegotiationReason,
  resolveAudioQualityTier,
  resolveStreamProfile,
} from "./profile.js";
export {
  type AnalyzeTrackInput,
  type CleanVariantStreamSource,
  type FullStreamHeaders,
  type LibraryRootLookup,
  type LiveStreamHeaders,
  type MediaStreamer,
  type MediaStreamerOptions,
  type OpenStreamFullResult,
  type OpenStreamInput,
  type OpenStreamLiveResult,
  type OpenStreamPartialResult,
  type OpenStreamRangeNotSatisfiableResult,
  type OpenStreamResult,
  type PartialStreamHeaders,
  type PrewarmCachedResult,
  type PrewarmNotNeededResult,
  type PrewarmTrackInput,
  type PrewarmTrackResult,
  type PrewarmWarmingResult,
  type StreamByteRange,
  type StreamTrackDescriptor,
  type TrackCacheCheckResult,
  type UnsatisfiableRangeHeaders,
  createMediaStreamer,
} from "./streamer.js";
export {
  DEFAULT_SQUARE_ARTWORK_TIMEOUT_MS,
  FFMPEG_ALLOWED_IMAGE_INPUT_FORMATS,
  type OpenSquareArtworkInput,
  type OpenSquareArtworkResult,
  SQUARE_ARTWORK_SIZE_PX,
} from "./square-artwork.js";
export {
  type CachedArtifactHit,
  DEFAULT_MAX_TRANSCODE_CACHE_BYTES,
  DEFAULT_TRANSCODE_TIMEOUT_MS,
  type PrewarmArtifactResult,
  type PrewarmCachedArtifactResult,
  type PrewarmWarmingArtifactResult,
  type TranscodeArtifactRequest,
  type TranscodeArtifactResult,
  TranscodeCache,
  type TranscodeCacheOptions,
  type TranscodeCacheStats,
  computeTranscodeCacheKey,
} from "./transcode-cache.js";
export {
  type TranscodeCacheUsage,
  type TranscodeLruEntry,
  TranscodeLruIndex,
} from "./transcode-lru-index.js";
