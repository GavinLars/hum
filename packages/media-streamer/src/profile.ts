import path from "node:path";
import {
  type AudioQualityTier,
  AudioQualityTierSchema,
  type StreamProfile,
  StreamProfileSchema,
  type Track,
  type TranscodeFormat,
  TranscodeFormatSchema,
} from "@hum/domain";
import { MediaStreamerError } from "./errors.js";

export const MIN_TRANSCODE_BITRATE_KBPS = 32;
export const MAX_TRANSCODE_BITRATE_KBPS = 512;
export const DEFAULT_TRANSCODE_BITRATE_KBPS = 192;
export const HIGH_QUALITY_TRANSCODE_BITRATE_KBPS = 256;
export const COMPACT_QUALITY_TRANSCODE_BITRATE_KBPS = 128;
export const LOSSY_TRANSCODE_FLOOR_BITRATE_KBPS = 128;

const CLEAN_TRANSCODE_BITRATE_TIERS_KBPS = [
  32, 48, 64, 96, 128, 160, 192, 256, 320, 384, 512,
] as const;

export const TRANSCODE_FORMATS = TranscodeFormatSchema.options;
export type { TranscodeFormat };

/**
 * Explicit libavformat audio demuxer allowlist passed to FFmpeg via `-format_whitelist`.
 * Prevents playlist/polyglot demuxers (e.g., `concat`, `hls`) from being auto-probed on
 * untrusted files masquerading with audio extensions.
 */
export const FFMPEG_ALLOWED_INPUT_FORMATS = [
  "mp3",
  "mov",
  "flac",
  "ogg",
  "wav",
  "asf",
  "aac",
] as const;

export type DirectStreamNegotiationReason = "client_supports_codec" | "explicit_direct_request";

export type TranscodedStreamNegotiationReason =
  | "explicit_transcode_request"
  | "unsupported_client_codec"
  | "bitrate_cap_exceeded";

export type StreamNegotiationReason =
  | DirectStreamNegotiationReason
  | TranscodedStreamNegotiationReason;

export type StreamableTrack = Pick<Track, "relativePath" | "codec" | "bitrateKbps">;

export interface StreamProfileContext {
  readonly userAgent?: string | undefined;
  readonly accept?: string | undefined;
  readonly requestedProfile?: StreamProfile | undefined;
  readonly requestedQuality?: AudioQualityTier | undefined;
  readonly iosClient?: boolean | undefined;
  readonly maxBitrateKbps?: number | undefined;
  readonly preferredTranscodeFormat?: TranscodeFormat | undefined;
  readonly defaultTranscodeBitrateKbps?: number | undefined;
}

export interface ResolvedDirectStream {
  readonly profile: "direct";
  readonly contentType: string;
  readonly sourceCodec: string;
  readonly reason: DirectStreamNegotiationReason;
  readonly transcodeFormat: null;
  readonly targetBitrateKbps: null;
}

export interface ResolvedTranscodedStream {
  readonly profile: "transcoded";
  readonly contentType: string;
  readonly sourceCodec: string;
  readonly reason: TranscodedStreamNegotiationReason;
  readonly transcodeFormat: TranscodeFormat;
  readonly targetBitrateKbps: number;
}

export type ResolvedStream = ResolvedDirectStream | ResolvedTranscodedStream;

type CanonicalAudioCodec =
  | "mp3"
  | "aac"
  | "alac"
  | "flac"
  | "ogg"
  | "opus"
  | "wav"
  | "wma"
  | "unknown";

type ClientFamily = "ios-webkit" | "macos-safari" | "desktop";

interface NormalizedTrackFormat {
  readonly codec: CanonicalAudioCodec;
  readonly contentType: string;
  readonly lossless: boolean;
}

export function validateBitrateKbps(value: number, label: string): number {
  if (
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < MIN_TRANSCODE_BITRATE_KBPS ||
    value > MAX_TRANSCODE_BITRATE_KBPS
  ) {
    throw new MediaStreamerError(
      "VALIDATION_ERROR",
      `${label} must be an integer between ${MIN_TRANSCODE_BITRATE_KBPS} and ${MAX_TRANSCODE_BITRATE_KBPS} kbps`,
    );
  }
  return value;
}

export function getTranscodeContentType(format: TranscodeFormat): string {
  switch (format) {
    case "aac":
      return "audio/mp4";
    case "mp3":
      return "audio/mpeg";
  }
}

export function getTranscodeExtension(format: TranscodeFormat): "m4a" | "mp3" {
  switch (format) {
    case "aac":
      return "m4a";
    case "mp3":
      return "mp3";
  }
}

function detectClientFamily(userAgent: string | undefined): ClientFamily {
  if (!userAgent || userAgent.trim().length === 0) {
    return "desktop";
  }
  if (
    /\b(iPhone|iPad|iPod)\b/i.test(userAgent) ||
    (/\bMacintosh\b/i.test(userAgent) && /\bMobile\b/i.test(userAgent))
  ) {
    return "ios-webkit";
  }
  if (
    /\bSafari\b/i.test(userAgent) &&
    !/\b(Chrome|Chromium|CriOS|Edg|EdgA|EdgiOS|Firefox|FxiOS|OPR|Opera)\b/i.test(userAgent)
  ) {
    return "macos-safari";
  }
  return "desktop";
}

function normalizeTrackFormat(track: StreamableTrack): NormalizedTrackFormat {
  const codecRaw = track.codec.trim().toLowerCase();
  const normalizedPath = track.relativePath.replaceAll("\\", "/");
  const ext = path.posix.extname(normalizedPath).toLowerCase();

  if (codecRaw.includes("alac")) {
    return { codec: "alac", contentType: "audio/mp4", lossless: true };
  }
  if (codecRaw.includes("wma") || ext === ".wma") {
    return { codec: "wma", contentType: "audio/x-ms-wma", lossless: false };
  }
  if (codecRaw.includes("opus") || ext === ".opus") {
    return {
      codec: "opus",
      contentType: ext === ".ogg" ? "audio/ogg" : "audio/opus",
      lossless: false,
    };
  }
  if (codecRaw.includes("vorbis") || codecRaw === "ogg" || ext === ".ogg") {
    return { codec: "ogg", contentType: "audio/ogg", lossless: false };
  }
  if (codecRaw.includes("flac") || ext === ".flac") {
    return { codec: "flac", contentType: "audio/flac", lossless: true };
  }
  if (
    codecRaw.includes("mp3") ||
    codecRaw.includes("layer 3") ||
    codecRaw === "mpeg" ||
    ext === ".mp3"
  ) {
    return { codec: "mp3", contentType: "audio/mpeg", lossless: false };
  }
  if (codecRaw.includes("aac") || codecRaw.includes("mp4a") || ext === ".aac") {
    return {
      codec: "aac",
      contentType: ext === ".aac" ? "audio/aac" : "audio/mp4",
      lossless: false,
    };
  }
  if (ext === ".m4a" || ext === ".mp4" || codecRaw.includes("mp4") || codecRaw === "m4a") {
    return { codec: "aac", contentType: "audio/mp4", lossless: false };
  }
  if (
    codecRaw.includes("pcm") ||
    codecRaw.includes("wav") ||
    codecRaw.includes("wave") ||
    ext === ".wav"
  ) {
    return { codec: "wav", contentType: "audio/wav", lossless: true };
  }
  return { codec: "unknown", contentType: "application/octet-stream", lossless: false };
}

function clientNativelySupportsCodec(client: ClientFamily, codec: CanonicalAudioCodec): boolean {
  if (client === "ios-webkit" || client === "macos-safari") {
    switch (codec) {
      case "mp3":
      case "aac":
      case "alac":
      case "wav":
      case "flac":
        return true;
      case "ogg":
      case "opus":
      case "wma":
      case "unknown":
        return false;
    }
  }

  switch (codec) {
    case "mp3":
    case "aac":
    case "wav":
    case "flac":
    case "ogg":
    case "opus":
      return true;
    case "alac":
    case "wma":
    case "unknown":
      return false;
  }
}

function parseAcceptMediaTypes(accept: string | undefined): readonly string[] | null {
  if (!accept || accept.trim().length === 0) {
    return null;
  }
  const types: string[] = [];
  for (const part of accept.split(",")) {
    const mediaType = part.split(";")[0]?.trim().toLowerCase() ?? "";
    if (mediaType.length > 0) {
      types.push(mediaType);
    }
  }
  return types.length > 0 ? types : null;
}

function acceptHeaderAllowsType(acceptTypes: readonly string[] | null, mimeType: string): boolean {
  if (acceptTypes === null) {
    return true;
  }
  const lowerMime = mimeType.toLowerCase();
  for (const candidate of acceptTypes) {
    if (candidate === "*/*" || candidate === "audio/*" || candidate === lowerMime) {
      return true;
    }
  }
  return false;
}

function chooseTranscodeFormat(
  preferred: TranscodeFormat | undefined,
  acceptTypes: readonly string[] | null,
): TranscodeFormat {
  if (preferred !== undefined) {
    const parsedFormat = TranscodeFormatSchema.safeParse(preferred);
    if (!parsedFormat.success) {
      throw new MediaStreamerError(
        "VALIDATION_ERROR",
        `Unsupported preferredTranscodeFormat: "${String(preferred)}"`,
      );
    }
    return parsedFormat.data;
  }

  if (
    acceptTypes !== null &&
    !acceptHeaderAllowsType(acceptTypes, "audio/mp4") &&
    acceptHeaderAllowsType(acceptTypes, "audio/mpeg")
  ) {
    return "mp3";
  }

  return "aac";
}

function snapDownToCleanBitrateTier(bitrateKbps: number): number {
  let snapped: number = MIN_TRANSCODE_BITRATE_KBPS;
  for (const tier of CLEAN_TRANSCODE_BITRATE_TIERS_KBPS) {
    if (tier <= bitrateKbps) {
      snapped = tier;
    } else {
      break;
    }
  }
  return snapped;
}

/**
 * Avoids upscaling lossy sources (e.g., 130kbps Opus -> 128kbps AAC instead of 192kbps)
 * while maintaining a sensible floor for lossy-to-lossy transcoding and strictly honoring
 * any explicit lower bitrate cap.
 */
function computeTargetTranscodeBitrateKbps(
  format: NormalizedTrackFormat,
  sourceBitrateKbps: number | null,
  requestedCapKbps: number,
): number {
  if (format.lossless || sourceBitrateKbps === null || sourceBitrateKbps <= 0) {
    return requestedCapKbps;
  }
  if (sourceBitrateKbps >= requestedCapKbps) {
    return requestedCapKbps;
  }
  const snapped = snapDownToCleanBitrateTier(sourceBitrateKbps);
  const floor = Math.min(requestedCapKbps, LOSSY_TRANSCODE_FLOOR_BITRATE_KBPS);
  return Math.min(requestedCapKbps, Math.max(floor, snapped));
}

/**
 * Negotiates whether a Track should be served as a `'direct'` byte-range stream or
 * `'transcoded'` via FFmpeg based on client capabilities (e.g. iOS Safari vs desktop)
 * and optional bitrate cap / explicit profile override.
 */
export function resolveStreamProfile(
  track: StreamableTrack,
  context?: StreamProfileContext,
): ResolvedStream {
  const format = normalizeTrackFormat(track);
  const acceptTypes = parseAcceptMediaTypes(context?.accept);

  let requestedProfile: StreamProfile | undefined;
  if (context?.requestedProfile !== undefined) {
    const parsedProfile = StreamProfileSchema.safeParse(context.requestedProfile);
    if (!parsedProfile.success) {
      throw new MediaStreamerError(
        "VALIDATION_ERROR",
        `Unsupported requestedProfile: "${String(context.requestedProfile)}"`,
      );
    }
    requestedProfile = parsedProfile.data;
  }

  let requestedQuality: AudioQualityTier | undefined;
  if (context?.requestedQuality !== undefined) {
    const parsedQuality = AudioQualityTierSchema.safeParse(context.requestedQuality);
    if (!parsedQuality.success) {
      throw new MediaStreamerError(
        "VALIDATION_ERROR",
        `Unsupported requestedQuality: "${String(context.requestedQuality)}"`,
      );
    }
    requestedQuality = parsedQuality.data;
  }

  const defaultBitrate =
    context?.defaultTranscodeBitrateKbps !== undefined
      ? validateBitrateKbps(context.defaultTranscodeBitrateKbps, "defaultTranscodeBitrateKbps")
      : DEFAULT_TRANSCODE_BITRATE_KBPS;

  const maxBitrateKbps =
    context?.maxBitrateKbps !== undefined
      ? validateBitrateKbps(context.maxBitrateKbps, "maxBitrateKbps")
      : undefined;

  const transcodeFormat = chooseTranscodeFormat(context?.preferredTranscodeFormat, acceptTypes);
  const targetBitrateKbps = computeTargetTranscodeBitrateKbps(
    format,
    track.bitrateKbps,
    maxBitrateKbps ?? defaultBitrate,
  );

  if (requestedQuality !== undefined) {
    const tierTranscodeFormat = chooseTranscodeFormat(
      context?.preferredTranscodeFormat ?? "aac",
      acceptTypes,
    );
    if (requestedQuality === "high") {
      return {
        profile: "transcoded",
        contentType: getTranscodeContentType(tierTranscodeFormat),
        sourceCodec: format.codec,
        reason: "explicit_transcode_request",
        transcodeFormat: tierTranscodeFormat,
        targetBitrateKbps: HIGH_QUALITY_TRANSCODE_BITRATE_KBPS,
      };
    }
    if (requestedQuality === "compact") {
      return {
        profile: "transcoded",
        contentType: getTranscodeContentType(tierTranscodeFormat),
        sourceCodec: format.codec,
        reason: "explicit_transcode_request",
        transcodeFormat: tierTranscodeFormat,
        targetBitrateKbps: COMPACT_QUALITY_TRANSCODE_BITRATE_KBPS,
      };
    }
    // requestedQuality === "direct": passthrough lossless/native formats, but safely fall back
    // to 'high' (256k AAC-LC) when an iOS client requests an iOS-incompatible codec (e.g. Opus).
    const isIosClient =
      context?.iosClient === true || detectClientFamily(context?.userAgent) === "ios-webkit";
    if (isIosClient && !clientNativelySupportsCodec("ios-webkit", format.codec)) {
      return {
        profile: "transcoded",
        contentType: getTranscodeContentType(tierTranscodeFormat),
        sourceCodec: format.codec,
        reason: "unsupported_client_codec",
        transcodeFormat: tierTranscodeFormat,
        targetBitrateKbps: HIGH_QUALITY_TRANSCODE_BITRATE_KBPS,
      };
    }
    return {
      profile: "direct",
      contentType: format.contentType,
      sourceCodec: format.codec,
      reason: "explicit_direct_request",
      transcodeFormat: null,
      targetBitrateKbps: null,
    };
  }

  if (requestedProfile === "transcoded") {
    return {
      profile: "transcoded",
      contentType: getTranscodeContentType(transcodeFormat),
      sourceCodec: format.codec,
      reason: "explicit_transcode_request",
      transcodeFormat,
      targetBitrateKbps,
    };
  }

  if (requestedProfile === "direct") {
    return {
      profile: "direct",
      contentType: format.contentType,
      sourceCodec: format.codec,
      reason: "explicit_direct_request",
      transcodeFormat: null,
      targetBitrateKbps: null,
    };
  }

  const client = detectClientFamily(context?.userAgent);
  const codecSupported =
    clientNativelySupportsCodec(client, format.codec) &&
    acceptHeaderAllowsType(acceptTypes, format.contentType);

  if (!codecSupported) {
    return {
      profile: "transcoded",
      contentType: getTranscodeContentType(transcodeFormat),
      sourceCodec: format.codec,
      reason: "unsupported_client_codec",
      transcodeFormat,
      targetBitrateKbps,
    };
  }

  if (maxBitrateKbps !== undefined) {
    const exceedsCap =
      format.lossless || track.bitrateKbps === null || track.bitrateKbps > maxBitrateKbps;
    if (exceedsCap) {
      return {
        profile: "transcoded",
        contentType: getTranscodeContentType(transcodeFormat),
        sourceCodec: format.codec,
        reason: "bitrate_cap_exceeded",
        transcodeFormat,
        targetBitrateKbps: maxBitrateKbps,
      };
    }
  }

  return {
    profile: "direct",
    contentType: format.contentType,
    sourceCodec: format.codec,
    reason: "client_supports_codec",
    transcodeFormat: null,
    targetBitrateKbps: null,
  };
}

/**
 * Derives the canonical `AudioQualityTier` label from a negotiated `ResolvedStream`.
 */
export function resolveAudioQualityTier(resolved: ResolvedStream): AudioQualityTier {
  if (resolved.profile === "direct") {
    return "direct";
  }
  return resolved.targetBitrateKbps >= HIGH_QUALITY_TRANSCODE_BITRATE_KBPS ? "high" : "compact";
}

/**
 * Builds the strict FFmpeg argv array for transcoding an audio file without shell interpolation,
 * sandboxing libavformat to the `file` protocol and an explicit audio demuxer allowlist.
 */
export function buildFfmpegTranscodeArgs(
  inputPath: string,
  outputPath: string,
  format: TranscodeFormat,
  bitrateKbps: number,
): readonly string[] {
  if (!path.isAbsolute(inputPath) || inputPath.includes("\0")) {
    throw new MediaStreamerError(
      "VALIDATION_ERROR",
      `FFmpeg inputPath must be an absolute path: "${inputPath}"`,
    );
  }
  if (!path.isAbsolute(outputPath) || outputPath.includes("\0")) {
    throw new MediaStreamerError(
      "VALIDATION_ERROR",
      `FFmpeg outputPath must be an absolute path: "${outputPath}"`,
    );
  }
  const safeBitrate = validateBitrateKbps(bitrateKbps, "bitrateKbps");
  const baseArgs = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    "-y",
    "-protocol_whitelist",
    "file",
    "-format_whitelist",
    FFMPEG_ALLOWED_INPUT_FORMATS.join(","),
    "-i",
    inputPath,
    "-vn",
    "-sn",
    "-dn",
    "-threads",
    "0",
  ];

  switch (format) {
    case "aac":
      return [
        ...baseArgs,
        "-c:a",
        "aac",
        "-b:a",
        `${safeBitrate}k`,
        "-movflags",
        "+faststart",
        "-f",
        "mp4",
        outputPath,
      ];
    case "mp3":
      return [
        ...baseArgs,
        "-c:a",
        "libmp3lame",
        "-b:a",
        `${safeBitrate}k`,
        "-f",
        "mp3",
        outputPath,
      ];
  }
}
