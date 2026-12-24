import { createReadStream } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import type {
  AudioQualityTier,
  StreamAudioVariant,
  StreamMode,
  StreamProfile,
  Track,
} from "@hum/domain";
import {
  DEFAULT_AUDIO_ANALYSIS_TIMEOUT_MS,
  type TrackAudioAnalysisMeasurement,
  analyzeTrackAudio as analyzeAudioFile,
} from "./audio-analyzer.js";
import { MediaStreamerError } from "./errors.js";
import { openLiveTranscodeStream } from "./live-transcode-stream.js";
import {
  type ContainedTrackFile,
  resolveContainedCleanVariantFile,
  resolveContainedTrackFile,
} from "./path-containment.js";
import {
  DEFAULT_TRANSCODE_BITRATE_KBPS,
  type ResolvedDirectStream,
  type ResolvedStream,
  type ResolvedTranscodedStream,
  type StreamProfileContext,
  type StreamableTrack,
  type TranscodeFormat,
  resolveStreamProfile as resolveProfile,
  validateBitrateKbps,
} from "./profile.js";
import { parseByteRangeHeader } from "./range.js";
import {
  DEFAULT_SQUARE_ARTWORK_TIMEOUT_MS,
  type OpenSquareArtworkInput,
  type OpenSquareArtworkResult,
  SquareArtworkCache,
} from "./square-artwork.js";
import {
  type CleanVariantStreamSource,
  type LibraryRootLookup,
  type StreamTrackDescriptor,
  buildDirectEtag,
  buildTranscodeArtifactRequest,
  buildTranscodedEtag,
  createRootResolver,
  resolveStreamTargetFile,
} from "./stream-helpers.js";
import {
  DEFAULT_MAX_TRANSCODE_CACHE_BYTES,
  DEFAULT_TRANSCODE_TIMEOUT_MS,
  TranscodeCache,
} from "./transcode-cache.js";
import type { TranscodeCacheUsage } from "./transcode-lru-index.js";

export type { CleanVariantStreamSource, LibraryRootLookup, StreamTrackDescriptor };

export interface MediaStreamerOptions {
  /**
   * Registered LibraryRoots, either as a static list or a dynamic lookup function
   * (e.g., `(id) => db.libraryRoots.getById(id)`).
   */
  readonly libraryRoots: LibraryRootLookup;
  /** Local directory for bounded FFmpeg transcode cache. Defaults to OS temp dir. */
  readonly cacheDir?: string | undefined;
  /** Maximum retained bytes in the local transcode cache. Defaults to 25 GiB. */
  readonly maxCacheBytes?: number | undefined;
  /** FFmpeg executable name or path. Defaults to `"ffmpeg"`. */
  readonly ffmpegPath?: string | undefined;
  /** Maximum milliseconds allowed for a single FFmpeg transcode. Defaults to 120,000ms. */
  readonly transcodeTimeoutMs?: number | undefined;
  /** Local directory for app-managed CleanVariant generated audio files (`data/clean-variants/`). */
  readonly cleanVariantsDir?: string | undefined;
  /** Default target bitrate (kbps) for transcodes without an explicit cap. Defaults to 192. */
  readonly defaultTranscodeBitrateKbps?: number | undefined;
}

export interface OpenStreamInput {
  readonly track: StreamTrackDescriptor;
  readonly cleanVariant?: CleanVariantStreamSource | null | undefined;
  readonly audioVariant?: StreamAudioVariant | undefined;
  readonly rangeHeader?: string | null | undefined;
  readonly userAgent?: string | undefined;
  readonly accept?: string | undefined;
  readonly requestedProfile?: StreamProfile | undefined;
  readonly requestedQuality?: AudioQualityTier | undefined;
  readonly iosClient?: boolean | undefined;
  readonly maxBitrateKbps?: number | undefined;
  readonly preferredTranscodeFormat?: TranscodeFormat | undefined;
  readonly mode?: StreamMode | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface StreamByteRange {
  readonly start: number;
  readonly end: number;
  readonly totalSize: number;
}

export interface FullStreamHeaders {
  readonly "Content-Type": string;
  readonly "Accept-Ranges": "bytes";
  readonly "Content-Length": string;
  readonly ETag: string;
}

export interface PartialStreamHeaders {
  readonly "Content-Type": string;
  readonly "Accept-Ranges": "bytes";
  readonly "Content-Length": string;
  readonly "Content-Range": string;
  readonly ETag: string;
}

export interface UnsatisfiableRangeHeaders {
  readonly "Accept-Ranges": "bytes";
  readonly "Content-Length": "0";
  readonly "Content-Range": string;
  readonly ETag: string;
}

export interface LiveStreamHeaders {
  readonly "Content-Type": string;
  readonly "Accept-Ranges": "none";
}

export interface OpenStreamFullResult {
  readonly status: 200;
  readonly liveStream: false;
  readonly resolved: ResolvedStream;
  readonly headers: FullStreamHeaders;
  readonly totalSizeBytes: number;
  readonly contentLength: number;
  readonly byteRange: null;
  readonly cacheHit: boolean;
  readonly stream: Readable;
}

export interface OpenStreamLiveResult {
  readonly status: 200;
  readonly liveStream: true;
  readonly resolved: ResolvedTranscodedStream;
  readonly headers: LiveStreamHeaders;
  readonly totalSizeBytes: null;
  readonly contentLength: null;
  readonly byteRange: null;
  readonly cacheHit: false;
  readonly stream: Readable;
  readonly abort: () => void;
}

export interface OpenStreamPartialResult {
  readonly status: 206;
  readonly liveStream: false;
  readonly resolved: ResolvedStream;
  readonly headers: PartialStreamHeaders;
  readonly totalSizeBytes: number;
  readonly contentLength: number;
  readonly byteRange: StreamByteRange;
  readonly cacheHit: boolean;
  readonly stream: Readable;
}

export interface OpenStreamRangeNotSatisfiableResult {
  readonly status: 416;
  readonly liveStream: false;
  readonly resolved: ResolvedStream;
  readonly headers: UnsatisfiableRangeHeaders;
  readonly totalSizeBytes: number;
  readonly contentLength: 0;
  readonly byteRange: null;
  readonly cacheHit: boolean;
  readonly stream: null;
}

export type OpenStreamResult =
  | OpenStreamFullResult
  | OpenStreamLiveResult
  | OpenStreamPartialResult
  | OpenStreamRangeNotSatisfiableResult;

export type PrewarmTrackInput = Omit<OpenStreamInput, "rangeHeader" | "mode" | "signal">;

export interface PrewarmNotNeededResult {
  readonly status: "not_needed";
  readonly resolved: ResolvedDirectStream;
}

export interface PrewarmCachedResult {
  readonly status: "cached";
  readonly resolved: ResolvedTranscodedStream;
  readonly sizeBytes: number;
}

export interface PrewarmWarmingResult {
  readonly status: "warming";
  readonly resolved: ResolvedTranscodedStream;
}

export type PrewarmTrackResult =
  | PrewarmNotNeededResult
  | PrewarmCachedResult
  | PrewarmWarmingResult;

export interface TrackCacheCheckResult {
  readonly needsTranscode: boolean;
  readonly cached: boolean;
  readonly resolved: ResolvedStream;
}

export type AnalyzeTrackInput = Pick<Track, "id" | "libraryRootId" | "relativePath">;

export interface MediaStreamer {
  resolveStreamProfile(track: StreamableTrack, context?: StreamProfileContext): ResolvedStream;
  openStream(input: OpenStreamInput): Promise<OpenStreamResult>;
  prewarmTrack(input: PrewarmTrackInput): Promise<PrewarmTrackResult>;
  ensureTrackTranscoded(
    input: PrewarmTrackInput,
  ): Promise<PrewarmNotNeededResult | PrewarmCachedResult>;
  checkTrackTranscodeCached(input: PrewarmTrackInput): Promise<TrackCacheCheckResult>;
  getTranscodeCacheUsage(): Promise<TranscodeCacheUsage>;
  hasActiveInteractiveWork(): boolean;
  waitForInteractiveIdle(signal?: AbortSignal): Promise<void>;
  waitForPrewarms(): Promise<void>;
  openSquareArtwork(input: OpenSquareArtworkInput): Promise<OpenSquareArtworkResult>;
  analyzeTrackAudio(track: AnalyzeTrackInput): Promise<TrackAudioAnalysisMeasurement>;
  validateCleanVariantFile(generatedAudioPath: string): Promise<ContainedTrackFile>;
}

/**
 * Creates a MediaStreamer deep module enforcing canonicalized LibraryRoot path containment,
 * HTTP Range byte-slicing (`200`/`206`/`416`), client StreamProfile negotiation, live progressive
 * ADTS AAC cold-miss streaming, and shell-free FFmpeg transcoding through a bounded local cache.
 */
export function createMediaStreamer(options: MediaStreamerOptions): MediaStreamer {
  const resolveRoot = createRootResolver(options.libraryRoots);
  const cleanVariantsDir = options.cleanVariantsDir;
  const defaultBitrateKbps =
    options.defaultTranscodeBitrateKbps !== undefined
      ? validateBitrateKbps(options.defaultTranscodeBitrateKbps, "defaultTranscodeBitrateKbps")
      : DEFAULT_TRANSCODE_BITRATE_KBPS;

  const ffmpegPath = options.ffmpegPath ?? "ffmpeg";
  const transcodeTimeoutMs = options.transcodeTimeoutMs ?? DEFAULT_TRANSCODE_TIMEOUT_MS;
  const transcodeCache = new TranscodeCache({
    cacheDir: options.cacheDir ?? path.join(os.tmpdir(), "hum-transcode-cache"),
    maxCacheBytes: options.maxCacheBytes ?? DEFAULT_MAX_TRANSCODE_CACHE_BYTES,
    ffmpegPath,
    transcodeTimeoutMs,
  });

  const squareArtworkCache = new SquareArtworkCache({
    ffmpegPath,
    timeoutMs: Math.min(transcodeTimeoutMs, DEFAULT_SQUARE_ARTWORK_TIMEOUT_MS),
  });

  let activeInteractiveCount = 0;
  let activeLiveStreamsCount = 0;
  const MAX_CONCURRENT_LIVE_STREAMS = 4;
  const interactiveIdleWaiters = new Set<() => void>();

  function beginInteractiveWork(): () => void {
    activeInteractiveCount += 1;
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      activeInteractiveCount = Math.max(0, activeInteractiveCount - 1);
      if (activeInteractiveCount === 0) {
        for (const resolve of interactiveIdleWaiters) {
          resolve();
        }
        interactiveIdleWaiters.clear();
      }
    };
  }

  function hasActiveInteractiveWork(): boolean {
    return activeInteractiveCount > 0;
  }

  function waitForInteractiveIdle(signal?: AbortSignal): Promise<void> {
    if (activeInteractiveCount === 0 || signal?.aborted) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const done = (): void => {
        interactiveIdleWaiters.delete(done);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      interactiveIdleWaiters.add(done);
      signal?.addEventListener("abort", done, { once: true });
    });
  }

  async function validateCleanVariantFile(generatedAudioPath: string): Promise<ContainedTrackFile> {
    if (!cleanVariantsDir) {
      throw new MediaStreamerError(
        "ROOT_NOT_FOUND",
        "CleanVariants directory is not configured on MediaStreamer",
      );
    }
    return resolveContainedCleanVariantFile(cleanVariantsDir, generatedAudioPath);
  }

  function resolveStreamProfile(
    track: StreamableTrack,
    context?: StreamProfileContext,
  ): ResolvedStream {
    return resolveProfile(track, {
      ...context,
      defaultTranscodeBitrateKbps: context?.defaultTranscodeBitrateKbps ?? defaultBitrateKbps,
    });
  }

  function buildProfileContext(input: PrewarmTrackInput): StreamProfileContext {
    return {
      userAgent: input.userAgent,
      accept: input.accept,
      requestedProfile: input.requestedProfile,
      requestedQuality: input.requestedQuality,
      iosClient: input.iosClient,
      maxBitrateKbps: input.maxBitrateKbps,
      preferredTranscodeFormat: input.preferredTranscodeFormat,
    };
  }

  async function openStream(input: OpenStreamInput): Promise<OpenStreamResult> {
    // Always validate canonicalized path containment before profile execution or file reads.
    const { containedFile, streamableTrack, contentHash, variant } = await resolveStreamTargetFile(
      resolveRoot,
      cleanVariantsDir,
      input.track,
      input.cleanVariant,
      input.audioVariant,
    );

    const resolved = resolveStreamProfile(streamableTrack, buildProfileContext(input));
    const rawRangeHeader = input.rangeHeader?.trim();
    const hasRangeHeader = rawRangeHeader !== undefined && rawRangeHeader.length > 0;

    let targetFilePath: string;
    let totalSizeBytes: number;
    let etag: string;
    let cacheHit: boolean;

    if (resolved.profile === "direct") {
      targetFilePath = containedFile.fileRealPath;
      totalSizeBytes = containedFile.sizeBytes;
      etag = buildDirectEtag(contentHash, containedFile.sizeBytes, containedFile.mtimeMs);
      cacheHit = false;
    } else {
      const artifactRequest = buildTranscodeArtifactRequest(
        input.track.id,
        containedFile,
        contentHash,
        variant,
        resolved,
      );
      const cachedHit = await transcodeCache.tryGetCached(artifactRequest);
      if (cachedHit !== null) {
        targetFilePath = cachedHit.filePath;
        totalSizeBytes = cachedHit.sizeBytes;
        etag = buildTranscodedEtag(cachedHit.cacheKey);
        cacheHit = true;
      } else if (
        input.mode === "progressive" &&
        !hasRangeHeader &&
        activeLiveStreamsCount < MAX_CONCURRENT_LIVE_STREAMS
      ) {
        const releaseInteractive = beginInteractiveWork();
        activeLiveStreamsCount += 1;
        let releasedLive = false;
        const onLiveClose = (): void => {
          if (!releasedLive) {
            releasedLive = true;
            activeLiveStreamsCount = Math.max(0, activeLiveStreamsCount - 1);
          }
          releaseInteractive();
        };
        const liveHandle = await openLiveTranscodeStream({
          ffmpegPath,
          sourceFileRealPath: containedFile.fileRealPath,
          format: resolved.transcodeFormat,
          bitrateKbps: resolved.targetBitrateKbps,
          timeoutMs: transcodeTimeoutMs,
          signal: input.signal,
          onClose: onLiveClose,
        });
        // Kick off deduplicated background +faststart M4A cache population once live streaming starts.
        void transcodeCache.prewarm(artifactRequest).catch(() => undefined);
        return {
          status: 200,
          liveStream: true,
          resolved,
          headers: {
            "Content-Type": liveHandle.contentType,
            "Accept-Ranges": "none",
          },
          totalSizeBytes: null,
          contentLength: null,
          byteRange: null,
          cacheHit: false,
          stream: liveHandle.stream,
          abort: liveHandle.abort,
        };
      } else {
        const releaseInteractive = beginInteractiveWork();
        try {
          const artifact = await transcodeCache.getOrTranscode(artifactRequest);
          targetFilePath = artifact.filePath;
          totalSizeBytes = artifact.sizeBytes;
          etag = buildTranscodedEtag(artifact.cacheKey);
          cacheHit = artifact.cacheHit;
        } finally {
          releaseInteractive();
        }
      }
    }

    if (hasRangeHeader) {
      const parsed = parseByteRangeHeader(rawRangeHeader, totalSizeBytes);
      if (parsed.kind === "unsatisfiable") {
        return {
          status: 416,
          liveStream: false,
          resolved,
          headers: {
            "Accept-Ranges": "bytes",
            "Content-Length": "0",
            "Content-Range": `bytes */${totalSizeBytes}`,
            ETag: etag,
          },
          totalSizeBytes,
          contentLength: 0,
          byteRange: null,
          cacheHit,
          stream: null,
        };
      }

      return {
        status: 206,
        liveStream: false,
        resolved,
        headers: {
          "Content-Type": resolved.contentType,
          "Accept-Ranges": "bytes",
          "Content-Length": String(parsed.contentLength),
          "Content-Range": `bytes ${parsed.start}-${parsed.end}/${totalSizeBytes}`,
          ETag: etag,
        },
        totalSizeBytes,
        contentLength: parsed.contentLength,
        byteRange: {
          start: parsed.start,
          end: parsed.end,
          totalSize: totalSizeBytes,
        },
        cacheHit,
        stream: createReadStream(targetFilePath, { start: parsed.start, end: parsed.end }),
      };
    }

    return {
      status: 200,
      liveStream: false,
      resolved,
      headers: {
        "Content-Type": resolved.contentType,
        "Accept-Ranges": "bytes",
        "Content-Length": String(totalSizeBytes),
        ETag: etag,
      },
      totalSizeBytes,
      contentLength: totalSizeBytes,
      byteRange: null,
      cacheHit,
      stream: createReadStream(targetFilePath),
    };
  }

  async function prewarmTrack(input: PrewarmTrackInput): Promise<PrewarmTrackResult> {
    const { containedFile, streamableTrack, contentHash, variant } = await resolveStreamTargetFile(
      resolveRoot,
      cleanVariantsDir,
      input.track,
      input.cleanVariant,
      input.audioVariant,
    );
    const resolved = resolveStreamProfile(streamableTrack, buildProfileContext(input));
    if (resolved.profile === "direct") {
      return { status: "not_needed", resolved };
    }
    const result = await transcodeCache.prewarm(
      buildTranscodeArtifactRequest(input.track.id, containedFile, contentHash, variant, resolved),
    );
    if (result.status === "cached") {
      return { status: "cached", resolved, sizeBytes: result.sizeBytes };
    }
    return { status: "warming", resolved };
  }

  async function ensureTrackTranscoded(
    input: PrewarmTrackInput,
  ): Promise<PrewarmNotNeededResult | PrewarmCachedResult> {
    const { containedFile, streamableTrack, contentHash, variant } = await resolveStreamTargetFile(
      resolveRoot,
      cleanVariantsDir,
      input.track,
      input.cleanVariant,
      input.audioVariant,
    );
    const resolved = resolveStreamProfile(streamableTrack, buildProfileContext(input));
    if (resolved.profile === "direct") {
      return { status: "not_needed", resolved };
    }
    const artifact = await transcodeCache.getOrTranscode(
      buildTranscodeArtifactRequest(input.track.id, containedFile, contentHash, variant, resolved),
    );
    return { status: "cached", resolved, sizeBytes: artifact.sizeBytes };
  }

  async function checkTrackTranscodeCached(
    input: PrewarmTrackInput,
  ): Promise<TrackCacheCheckResult> {
    const { containedFile, streamableTrack, contentHash, variant } = await resolveStreamTargetFile(
      resolveRoot,
      cleanVariantsDir,
      input.track,
      input.cleanVariant,
      input.audioVariant,
    );
    const resolved = resolveStreamProfile(streamableTrack, buildProfileContext(input));
    if (resolved.profile === "direct") {
      return { needsTranscode: false, cached: false, resolved };
    }
    const cached = await transcodeCache.hasCachedEntry(
      buildTranscodeArtifactRequest(input.track.id, containedFile, contentHash, variant, resolved),
    );
    return { needsTranscode: true, cached, resolved };
  }

  async function getTranscodeCacheUsage(): Promise<TranscodeCacheUsage> {
    return transcodeCache.getUsage();
  }

  async function waitForPrewarms(): Promise<void> {
    await transcodeCache.waitForPrewarms();
  }

  async function openSquareArtwork(
    input: OpenSquareArtworkInput,
  ): Promise<OpenSquareArtworkResult> {
    return squareArtworkCache.openSquareArtwork(input);
  }

  async function analyzeTrackAudio(
    track: AnalyzeTrackInput,
  ): Promise<TrackAudioAnalysisMeasurement> {
    const root = await resolveRoot(track.libraryRootId);
    if (root === null) {
      throw new MediaStreamerError(
        "ROOT_NOT_FOUND",
        `LibraryRoot "${track.libraryRootId}" is not registered with MediaStreamer`,
      );
    }
    const containedFile = await resolveContainedTrackFile(root, track.relativePath);
    return analyzeAudioFile(containedFile.fileRealPath, {
      ffmpegPath,
      timeoutMs: Math.min(transcodeTimeoutMs, DEFAULT_AUDIO_ANALYSIS_TIMEOUT_MS),
    });
  }

  return {
    resolveStreamProfile,
    openStream,
    prewarmTrack,
    ensureTrackTranscoded,
    checkTrackTranscodeCached,
    getTranscodeCacheUsage,
    hasActiveInteractiveWork,
    waitForInteractiveIdle,
    waitForPrewarms,
    openSquareArtwork,
    analyzeTrackAudio,
    validateCleanVariantFile,
  };
}
