import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import type {
  AudioQualityTier,
  LibraryRoot,
  StreamAudioVariant,
  StreamProfile,
  Track,
} from "@hum/domain";
import {
  DEFAULT_AUDIO_ANALYSIS_TIMEOUT_MS,
  type TrackAudioAnalysisMeasurement,
  analyzeTrackAudio as analyzeAudioFile,
} from "./audio-analyzer.js";
import { MediaStreamerError } from "./errors.js";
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
  resolveAudioQualityTier,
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
  DEFAULT_MAX_TRANSCODE_CACHE_BYTES,
  DEFAULT_TRANSCODE_TIMEOUT_MS,
  TranscodeCache,
} from "./transcode-cache.js";

export type LibraryRootLookup =
  | readonly LibraryRoot[]
  | ((libraryRootId: string) => LibraryRoot | null | Promise<LibraryRoot | null>);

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

export type CleanVariantStreamSource =
  | {
      readonly kind: "linked_track";
      readonly track: StreamTrackDescriptor;
    }
  | {
      readonly kind: "generated_audio";
      readonly generatedAudioPath: string;
    };

export type StreamTrackDescriptor = Pick<
  Track,
  | "id"
  | "libraryRootId"
  | "relativePath"
  | "contentHash"
  | "codec"
  | "bitrateKbps"
  | "sizeBytes"
  | "mtimeMs"
>;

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

export interface OpenStreamFullResult {
  readonly status: 200;
  readonly resolved: ResolvedStream;
  readonly headers: FullStreamHeaders;
  readonly totalSizeBytes: number;
  readonly contentLength: number;
  readonly byteRange: null;
  readonly cacheHit: boolean;
  readonly stream: Readable;
}

export interface OpenStreamPartialResult {
  readonly status: 206;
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
  | OpenStreamPartialResult
  | OpenStreamRangeNotSatisfiableResult;

export type PrewarmTrackInput = Omit<OpenStreamInput, "rangeHeader">;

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

export type AnalyzeTrackInput = Pick<Track, "id" | "libraryRootId" | "relativePath">;

export interface MediaStreamer {
  resolveStreamProfile(track: StreamableTrack, context?: StreamProfileContext): ResolvedStream;
  openStream(input: OpenStreamInput): Promise<OpenStreamResult>;
  prewarmTrack(input: PrewarmTrackInput): Promise<PrewarmTrackResult>;
  waitForPrewarms(): Promise<void>;
  openSquareArtwork(input: OpenSquareArtworkInput): Promise<OpenSquareArtworkResult>;
  analyzeTrackAudio(track: AnalyzeTrackInput): Promise<TrackAudioAnalysisMeasurement>;
  validateCleanVariantFile(generatedAudioPath: string): Promise<ContainedTrackFile>;
}

function buildDirectEtag(contentHash: string, sizeBytes: number, mtimeMs: number): string {
  const digest = createHash("sha256")
    .update(`${contentHash}:${sizeBytes}:${Math.trunc(mtimeMs)}`)
    .digest("hex")
    .slice(0, 24);
  return `"direct-${digest}"`;
}

function buildTranscodedEtag(cacheKey: string): string {
  return `"transcoded-${cacheKey.slice(0, 24)}"`;
}

function createRootResolver(
  lookup: LibraryRootLookup,
): (libraryRootId: string) => Promise<LibraryRoot | null> {
  if (typeof lookup === "function") {
    return async (libraryRootId: string): Promise<LibraryRoot | null> => {
      return await lookup(libraryRootId);
    };
  }
  const byId = new Map<string, LibraryRoot>();
  for (const root of lookup) {
    byId.set(root.id, root);
  }
  return async (libraryRootId: string): Promise<LibraryRoot | null> => {
    return byId.get(libraryRootId) ?? null;
  };
}

function inferCodecFromRelativePath(relativePath: string): string {
  const ext = path.posix.extname(relativePath.replaceAll("\\", "/")).toLowerCase();
  switch (ext) {
    case ".opus":
      return "opus";
    case ".mp3":
      return "mp3";
    case ".m4a":
    case ".aac":
      return "aac";
    case ".flac":
      return "flac";
    case ".ogg":
      return "ogg";
    case ".wav":
      return "wav";
    default:
      return "opus";
  }
}

function buildGeneratedVariantHash(
  generatedAudioPath: string,
  sizeBytes: number,
  mtimeMs: number,
): string {
  return `clean-gen-${createHash("sha256")
    .update(`${generatedAudioPath}:${sizeBytes}:${Math.trunc(mtimeMs)}`)
    .digest("hex")
    .slice(0, 32)}`;
}

/**
 * Creates a MediaStreamer deep module enforcing canonicalized LibraryRoot path containment,
 * HTTP Range byte-slicing (`200`/`206`/`416`), client StreamProfile negotiation, and
 * shell-free FFmpeg transcoding through a bounded local cache.
 */
export function createMediaStreamer(options: MediaStreamerOptions): MediaStreamer {
  const resolveRoot = createRootResolver(options.libraryRoots);
  const cleanVariantsDir = options.cleanVariantsDir;
  const defaultBitrateKbps =
    options.defaultTranscodeBitrateKbps !== undefined
      ? validateBitrateKbps(options.defaultTranscodeBitrateKbps, "defaultTranscodeBitrateKbps")
      : DEFAULT_TRANSCODE_BITRATE_KBPS;

  const transcodeCache = new TranscodeCache({
    cacheDir: options.cacheDir ?? path.join(os.tmpdir(), "hum-transcode-cache"),
    maxCacheBytes: options.maxCacheBytes ?? DEFAULT_MAX_TRANSCODE_CACHE_BYTES,
    ffmpegPath: options.ffmpegPath ?? "ffmpeg",
    transcodeTimeoutMs: options.transcodeTimeoutMs ?? DEFAULT_TRANSCODE_TIMEOUT_MS,
  });

  const squareArtworkCache = new SquareArtworkCache({
    ffmpegPath: options.ffmpegPath ?? "ffmpeg",
    timeoutMs: Math.min(
      options.transcodeTimeoutMs ?? DEFAULT_SQUARE_ARTWORK_TIMEOUT_MS,
      DEFAULT_SQUARE_ARTWORK_TIMEOUT_MS,
    ),
  });

  async function validateCleanVariantFile(generatedAudioPath: string): Promise<ContainedTrackFile> {
    if (!cleanVariantsDir) {
      throw new MediaStreamerError(
        "ROOT_NOT_FOUND",
        "CleanVariants directory is not configured on MediaStreamer",
      );
    }
    return resolveContainedCleanVariantFile(cleanVariantsDir, generatedAudioPath);
  }

  async function resolveStreamTarget(
    track: StreamTrackDescriptor,
    cleanVariant?: CleanVariantStreamSource | null,
    explicitAudioVariant?: StreamAudioVariant,
  ): Promise<{
    readonly containedFile: ContainedTrackFile;
    readonly streamableTrack: StreamableTrack;
    readonly contentHash: string;
    readonly variant: StreamAudioVariant;
  }> {
    if (explicitAudioVariant === "clean" && !cleanVariant) {
      throw new MediaStreamerError(
        "VALIDATION_ERROR",
        `Clean variant requested for Track "${track.id}" without a CleanVariant stream source`,
      );
    }
    if (explicitAudioVariant === "original" && cleanVariant) {
      throw new MediaStreamerError(
        "VALIDATION_ERROR",
        `Conflicting audioVariant "original" with CleanVariant source for Track "${track.id}"`,
      );
    }

    if (cleanVariant?.kind === "generated_audio") {
      const containedFile = await validateCleanVariantFile(cleanVariant.generatedAudioPath);
      const codec = inferCodecFromRelativePath(cleanVariant.generatedAudioPath);
      return {
        containedFile,
        streamableTrack: {
          codec,
          bitrateKbps: track.bitrateKbps,
          relativePath: cleanVariant.generatedAudioPath,
        },
        contentHash: buildGeneratedVariantHash(
          cleanVariant.generatedAudioPath,
          containedFile.sizeBytes,
          containedFile.mtimeMs,
        ),
        variant: "clean",
      };
    }

    const effectiveTrack = cleanVariant?.kind === "linked_track" ? cleanVariant.track : track;
    const root = await resolveRoot(effectiveTrack.libraryRootId);
    if (root === null) {
      throw new MediaStreamerError(
        "ROOT_NOT_FOUND",
        `LibraryRoot "${effectiveTrack.libraryRootId}" is not registered with MediaStreamer`,
      );
    }
    const containedFile = await resolveContainedTrackFile(root, effectiveTrack.relativePath);
    return {
      containedFile,
      streamableTrack: effectiveTrack,
      contentHash:
        cleanVariant?.kind === "linked_track"
          ? `clean-linked-${effectiveTrack.contentHash}`
          : effectiveTrack.contentHash,
      variant: cleanVariant?.kind === "linked_track" ? "clean" : "original",
    };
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

  async function openStream(input: OpenStreamInput): Promise<OpenStreamResult> {
    // Always validate canonicalized path containment before profile execution or file reads.
    const { containedFile, streamableTrack, contentHash, variant } = await resolveStreamTarget(
      input.track,
      input.cleanVariant,
      input.audioVariant,
    );

    const resolved = resolveStreamProfile(streamableTrack, {
      userAgent: input.userAgent,
      accept: input.accept,
      requestedProfile: input.requestedProfile,
      requestedQuality: input.requestedQuality,
      iosClient: input.iosClient,
      maxBitrateKbps: input.maxBitrateKbps,
      preferredTranscodeFormat: input.preferredTranscodeFormat,
    });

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
      const artifact = await transcodeCache.getOrTranscode({
        trackId: input.track.id,
        sourceFileRealPath: containedFile.fileRealPath,
        contentHash,
        variant,
        qualityTier: resolveAudioQualityTier(resolved),
        sourceSizeBytes: containedFile.sizeBytes,
        sourceMtimeMs: containedFile.mtimeMs,
        format: resolved.transcodeFormat,
        bitrateKbps: resolved.targetBitrateKbps,
      });
      targetFilePath = artifact.filePath;
      totalSizeBytes = artifact.sizeBytes;
      etag = buildTranscodedEtag(artifact.cacheKey);
      cacheHit = artifact.cacheHit;
    }

    const rawRangeHeader = input.rangeHeader?.trim();
    if (rawRangeHeader && rawRangeHeader.length > 0) {
      const parsed = parseByteRangeHeader(rawRangeHeader, totalSizeBytes);
      if (parsed.kind === "unsatisfiable") {
        return {
          status: 416,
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

      const stream = createReadStream(targetFilePath, {
        start: parsed.start,
        end: parsed.end,
      });

      return {
        status: 206,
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
        stream,
      };
    }

    const stream = createReadStream(targetFilePath);
    return {
      status: 200,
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
      stream,
    };
  }

  async function prewarmTrack(input: PrewarmTrackInput): Promise<PrewarmTrackResult> {
    // Always validate canonicalized path containment before profile execution or background FFmpeg work.
    const { containedFile, streamableTrack, contentHash, variant } = await resolveStreamTarget(
      input.track,
      input.cleanVariant,
      input.audioVariant,
    );

    const resolved = resolveStreamProfile(streamableTrack, {
      userAgent: input.userAgent,
      accept: input.accept,
      requestedProfile: input.requestedProfile,
      requestedQuality: input.requestedQuality,
      iosClient: input.iosClient,
      maxBitrateKbps: input.maxBitrateKbps,
      preferredTranscodeFormat: input.preferredTranscodeFormat,
    });

    if (resolved.profile === "direct") {
      return {
        status: "not_needed",
        resolved,
      };
    }

    const result = await transcodeCache.prewarm({
      trackId: input.track.id,
      sourceFileRealPath: containedFile.fileRealPath,
      contentHash,
      variant,
      qualityTier: resolveAudioQualityTier(resolved),
      sourceSizeBytes: containedFile.sizeBytes,
      sourceMtimeMs: containedFile.mtimeMs,
      format: resolved.transcodeFormat,
      bitrateKbps: resolved.targetBitrateKbps,
    });

    if (result.status === "cached") {
      return {
        status: "cached",
        resolved,
        sizeBytes: result.sizeBytes,
      };
    }

    return {
      status: "warming",
      resolved,
    };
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

    // Always validate canonicalized path containment before invoking read-only FFmpeg analysis.
    const containedFile = await resolveContainedTrackFile(root, track.relativePath);
    return analyzeAudioFile(containedFile.fileRealPath, {
      ffmpegPath: options.ffmpegPath ?? "ffmpeg",
      timeoutMs: Math.min(
        options.transcodeTimeoutMs ?? DEFAULT_AUDIO_ANALYSIS_TIMEOUT_MS,
        DEFAULT_AUDIO_ANALYSIS_TIMEOUT_MS,
      ),
    });
  }

  return {
    resolveStreamProfile,
    openStream,
    prewarmTrack,
    waitForPrewarms,
    openSquareArtwork,
    analyzeTrackAudio,
    validateCleanVariantFile,
  };
}
