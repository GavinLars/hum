import {
  type OfflineDownloadQuality,
  OfflineDownloadQualitySchema,
  type StreamProfile,
  type Track,
  type TranscodeFormat,
} from "@hum/domain";
import type { StreamUrlOptions } from "../api/client";

export { type OfflineDownloadQuality, OfflineDownloadQualitySchema };

export const MOBILE_OFFLINE_MAX_BITRATE_KBPS = 192;
const DIRECT_COMPACT_BITRATE_CEILING_KBPS = 256;

export interface SelectedTrackDownloadProfile {
  readonly profile: StreamProfile;
  readonly streamOptions: StreamUrlOptions;
}

function isIosCompatibleCompactCodec(codec: string, relativePath: string): boolean {
  const lowerCodec = codec.trim().toLowerCase();
  const lowerPath = relativePath.trim().toLowerCase();

  if (
    lowerCodec.includes("flac") ||
    lowerCodec.includes("wav") ||
    lowerCodec.includes("pcm") ||
    lowerCodec.includes("alac") ||
    lowerCodec.includes("ogg") ||
    lowerCodec.includes("vorbis") ||
    lowerCodec.includes("opus") ||
    lowerCodec.includes("wma")
  ) {
    return false;
  }

  if (
    lowerPath.endsWith(".flac") ||
    lowerPath.endsWith(".wav") ||
    lowerPath.endsWith(".ogg") ||
    lowerPath.endsWith(".opus") ||
    lowerPath.endsWith(".wma")
  ) {
    return false;
  }

  return (
    lowerCodec.includes("mp3") ||
    lowerCodec.includes("mpeg") ||
    lowerCodec.includes("aac") ||
    lowerCodec.includes("mp4") ||
    lowerCodec === "m4a" ||
    lowerPath.endsWith(".mp3") ||
    lowerPath.endsWith(".m4a") ||
    lowerPath.endsWith(".aac")
  );
}

/**
 * Selects the optimal HTTP StreamProfile when caching a Track into an OfflineBundle.
 * In `mobile-compact` mode (default, per ADR 003), lossless, high-bitrate (> 256 kbps),
 * and iOS-incompatible codecs (OGG/Opus/WMA) are transcoded to compact AAC/MP3 while
 * already-compact MP3/AAC tracks are stored directly without generational loss.
 */
export function selectOfflineTrackDownloadProfile(
  track: Pick<Track, "codec" | "bitrateKbps" | "relativePath">,
  quality: OfflineDownloadQuality = "mobile-compact",
  transcodeFormat: TranscodeFormat = "aac",
): SelectedTrackDownloadProfile {
  if (quality === "direct") {
    return {
      profile: "direct",
      streamOptions: { profile: "direct" },
    };
  }

  const alreadyCompactAndIosSafe =
    isIosCompatibleCompactCodec(track.codec, track.relativePath) &&
    track.bitrateKbps !== null &&
    track.bitrateKbps <= DIRECT_COMPACT_BITRATE_CEILING_KBPS;

  if (alreadyCompactAndIosSafe) {
    return {
      profile: "direct",
      streamOptions: { profile: "direct" },
    };
  }

  return {
    profile: "transcoded",
    streamOptions: {
      profile: "transcoded",
      format: transcodeFormat,
      maxBitrateKbps: MOBILE_OFFLINE_MAX_BITRATE_KBPS,
    },
  };
}
