import { describe, expect, it } from "vitest";
import {
  MOBILE_OFFLINE_MAX_BITRATE_KBPS,
  selectOfflineTrackDownloadProfile,
} from "./profile-selection.js";

describe("selectOfflineTrackDownloadProfile", () => {
  it("transcodes lossless, OGG/Opus, and high-bitrate tracks in mobile-compact mode", () => {
    expect(
      selectOfflineTrackDownloadProfile({
        codec: "flac",
        bitrateKbps: 920,
        relativePath: "ambient/track.flac",
      }),
    ).toEqual({
      profile: "transcoded",
      streamOptions: {
        profile: "transcoded",
        format: "aac",
        maxBitrateKbps: MOBILE_OFFLINE_MAX_BITRATE_KBPS,
      },
    });

    expect(
      selectOfflineTrackDownloadProfile({
        codec: "vorbis",
        bitrateKbps: 160,
        relativePath: "indie/track.ogg",
      }),
    ).toEqual({
      profile: "transcoded",
      streamOptions: {
        profile: "transcoded",
        format: "aac",
        maxBitrateKbps: MOBILE_OFFLINE_MAX_BITRATE_KBPS,
      },
    });

    expect(
      selectOfflineTrackDownloadProfile({
        codec: "mp3",
        bitrateKbps: 320,
        relativePath: "high/track.mp3",
      }),
    ).toEqual({
      profile: "transcoded",
      streamOptions: {
        profile: "transcoded",
        format: "aac",
        maxBitrateKbps: MOBILE_OFFLINE_MAX_BITRATE_KBPS,
      },
    });
  });

  it("uses direct profile for already compact iOS-compatible MP3/AAC tracks or explicit direct mode", () => {
    expect(
      selectOfflineTrackDownloadProfile({
        codec: "mp3",
        bitrateKbps: 192,
        relativePath: "compact/track.mp3",
      }),
    ).toEqual({
      profile: "direct",
      streamOptions: { profile: "direct" },
    });

    expect(
      selectOfflineTrackDownloadProfile({
        codec: "aac",
        bitrateKbps: 256,
        relativePath: "compact/track.m4a",
      }),
    ).toEqual({
      profile: "direct",
      streamOptions: { profile: "direct" },
    });

    expect(
      selectOfflineTrackDownloadProfile(
        {
          codec: "flac",
          bitrateKbps: 1000,
          relativePath: "lossless/track.flac",
        },
        "direct",
      ),
    ).toEqual({
      profile: "direct",
      streamOptions: { profile: "direct" },
    });
  });
});
