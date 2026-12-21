import { describe, expect, it } from "vitest";
import {
  DEFAULT_RADIO_LIMIT,
  MAX_RADIO_EXCLUDE_IDS,
  MAX_RADIO_LIMIT,
  RadioModeSchema,
  RadioRequestSchema,
  RadioSeedSchema,
} from "./radio.js";

describe("RadioSeed & RadioRequest schemas", () => {
  it("parses track, artist, and album seeds", () => {
    expect(RadioSeedSchema.parse({ kind: "track", trackId: "t-1" })).toEqual({
      kind: "track",
      trackId: "t-1",
    });
    expect(RadioSeedSchema.parse({ kind: "artist", artist: "Tame Impala" })).toEqual({
      kind: "artist",
      artist: "Tame Impala",
    });
    expect(
      RadioSeedSchema.parse({
        kind: "album",
        album: "Currents",
        albumArtist: "Tame Impala",
      }),
    ).toEqual({
      kind: "album",
      album: "Currents",
      albumArtist: "Tame Impala",
    });
    expect(RadioSeedSchema.parse({ kind: "album", album: "Currents" })).toEqual({
      kind: "album",
      album: "Currents",
    });
  });

  it("rejects empty or unknown seed kinds and unknown keys", () => {
    expect(RadioSeedSchema.safeParse({ kind: "track", trackId: "   " }).success).toBe(false);
    expect(RadioSeedSchema.safeParse({ kind: "genre", genre: "rock" }).success).toBe(false);
    expect(
      RadioSeedSchema.safeParse({ kind: "artist", artist: "Daft Punk", extra: true }).success,
    ).toBe(false);
  });

  it("validates bounded RadioRequest limits, modes, and excludeTrackIds", () => {
    for (const mode of RadioModeSchema.options) {
      const parsed = RadioRequestSchema.parse({
        seed: { kind: "track", trackId: "track-1" },
        excludeTrackIds: ["track-1", "track-2"],
        limit: DEFAULT_RADIO_LIMIT,
        mode,
      });
      expect(parsed.mode).toBe(mode);
      expect(parsed.limit).toBe(DEFAULT_RADIO_LIMIT);
    }

    expect(
      RadioRequestSchema.safeParse({
        seed: { kind: "track", trackId: "track-1" },
        limit: MAX_RADIO_LIMIT + 1,
      }).success,
    ).toBe(false);

    expect(
      RadioRequestSchema.safeParse({
        seed: { kind: "track", trackId: "track-1" },
        excludeTrackIds: Array.from({ length: MAX_RADIO_EXCLUDE_IDS + 1 }, (_, i) => `t-${i}`),
      }).success,
    ).toBe(false);
  });
});
