import { describe, expect, it } from "vitest";
import {
  AddPlaylistTracksInputSchema,
  AddPlaylistTracksResultSchema,
  CreatePlaylistInputSchema,
  PlaylistCoverPresetSchema,
  PlaylistCoverStyleSchema,
  PlaylistSchema,
  PlaylistSummarySchema,
  ReorderPlaylistTracksInputSchema,
  UpdatePlaylistInputSchema,
} from "./index.js";

const SAMPLE_TIMESTAMP = "2026-12-20T12:00:00Z";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);
const HASH_D = "d".repeat(64);
const HASH_E = "e".repeat(64);

describe("@hum/domain Playlist schemas", () => {
  it("exports canonical cover style and gradient preset enums", () => {
    expect(PlaylistCoverStyleSchema.options).toEqual(["mosaic", "gradient", "custom"]);
    expect(PlaylistCoverPresetSchema.options).toEqual([
      "sunset",
      "ocean",
      "midnight",
      "emerald",
      "rose",
      "amber",
      "violet",
      "slate",
    ]);
  });

  it("validates Playlist and PlaylistSummary cover invariants", () => {
    const base = {
      id: "pl-1",
      name: "Late Night Drive",
      description: "Nighttime synth and ambient picks",
      coverStyle: "mosaic" as const,
      coverPreset: null,
      coverImageHash: null,
      createdAt: SAMPLE_TIMESTAMP,
      updatedAt: SAMPLE_TIMESTAMP,
    };

    expect(PlaylistSchema.safeParse(base).success).toBe(true);
    expect(
      PlaylistSchema.safeParse({
        ...base,
        coverStyle: "gradient",
        coverPreset: "midnight",
      }).success,
    ).toBe(true);
    expect(
      PlaylistSchema.safeParse({
        ...base,
        coverStyle: "custom",
        coverImageHash: HASH_A,
      }).success,
    ).toBe(true);

    // Illegal cover combinations
    expect(PlaylistSchema.safeParse({ ...base, coverStyle: "gradient" }).success).toBe(false);
    expect(PlaylistSchema.safeParse({ ...base, coverStyle: "custom" }).success).toBe(false);
    expect(PlaylistSchema.safeParse({ ...base, unexpected: true }).success).toBe(false);

    // Summary with up to 4 distinct mosaic hashes
    expect(
      PlaylistSummarySchema.safeParse({
        ...base,
        trackCount: 4,
        totalDurationSeconds: 912.5,
        mosaicArtworkHashes: [HASH_A, HASH_B, HASH_C, HASH_D],
      }).success,
    ).toBe(true);

    // Rejects >4 mosaic hashes or duplicate hashes
    expect(
      PlaylistSummarySchema.safeParse({
        ...base,
        trackCount: 5,
        totalDurationSeconds: 1000,
        mosaicArtworkHashes: [HASH_A, HASH_B, HASH_C, HASH_D, HASH_E],
      }).success,
    ).toBe(false);
    expect(
      PlaylistSummarySchema.safeParse({
        ...base,
        trackCount: 2,
        totalDurationSeconds: 400,
        mosaicArtworkHashes: [HASH_A, HASH_A],
      }).success,
    ).toBe(false);
  });

  it("validates CreatePlaylistInput, UpdatePlaylistInput, AddPlaylistTracks, and ReorderPlaylistTracks", () => {
    expect(
      CreatePlaylistInputSchema.parse({
        name: "  Road Trip  ",
        description: "  Highway classics ",
        coverStyle: "gradient",
        coverPreset: "sunset",
        trackIds: ["trk-1", "trk-2"],
      }),
    ).toEqual({
      name: "Road Trip",
      description: "Highway classics",
      coverStyle: "gradient",
      coverPreset: "sunset",
      trackIds: ["trk-1", "trk-2"],
    });

    expect(CreatePlaylistInputSchema.safeParse({ name: "   " }).success).toBe(false);
    expect(
      CreatePlaylistInputSchema.safeParse({ name: "Test", coverStyle: "custom" }).success,
    ).toBe(false);
    expect(
      CreatePlaylistInputSchema.safeParse({ name: "Test", coverStyle: "gradient" }).success,
    ).toBe(false);

    expect(UpdatePlaylistInputSchema.safeParse({}).success).toBe(false);
    expect(
      UpdatePlaylistInputSchema.safeParse({ coverStyle: "gradient", coverPreset: null }).success,
    ).toBe(false);
    expect(
      UpdatePlaylistInputSchema.safeParse({ coverStyle: "gradient", coverPreset: "ocean" }).success,
    ).toBe(true);

    expect(AddPlaylistTracksInputSchema.safeParse({ trackIds: [] }).success).toBe(false);
    expect(AddPlaylistTracksInputSchema.safeParse({ trackIds: ["trk-1"] }).success).toBe(true);
    expect(
      AddPlaylistTracksResultSchema.safeParse({ addedCount: 1, skippedDuplicateIds: ["trk-2"] })
        .success,
    ).toBe(true);

    expect(ReorderPlaylistTracksInputSchema.safeParse({ trackIds: [] }).success).toBe(true);
    expect(
      ReorderPlaylistTracksInputSchema.safeParse({ trackIds: ["trk-2", "trk-1"] }).success,
    ).toBe(true);
    expect(
      ReorderPlaylistTracksInputSchema.safeParse({ trackIds: ["trk-1", "trk-1"] }).success,
    ).toBe(false);
  });
});
