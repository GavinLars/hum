import { describe, expect, it } from "vitest";
import type { Track } from "./entities.js";
import { extractFeaturedArtistNames, extractRankedFeaturedArtistNames } from "./home.js";

function makeTrack(
  id: string,
  artist: string | null,
  overrides: {
    albumArtist?: string | null;
    preference?: "liked" | "neutral" | "disliked";
    playCount?: number;
  } = {},
): Track {
  return {
    id,
    libraryRootId: "root-1",
    relativePath: `${id}.opus`,
    contentHash: `hash-${id}`,
    artworkHash: null,
    codec: "opus",
    bitrateKbps: 160,
    durationSeconds: 200,
    sizeBytes: 3000,
    mtimeMs: 1000,
    metadata: {
      title: `Track ${id}`,
      artist,
      album: "Album",
      albumArtist: overrides.albumArtist ?? artist,
      discNumber: 1,
      trackNumber: 1,
      year: 2024,
      genres: ["pop"],
    },
    preference: overrides.preference ?? "neutral",
    tags: [],
    playCount: overrides.playCount ?? 0,
    addedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    missing: false,
    contentRating: "clean",
    contentRatingSource: "unknown",
    cleanVariantKind: null,
  };
}

describe("extractFeaturedArtistNames", () => {
  it("deduplicates case variants, strips collaborators, skips Unknown Artist when real artists exist, and caps at limit", () => {
    const tracks = [
      makeTrack("1", "Unknown Artist"),
      makeTrack("2", "Olivia Rodrigo"),
      makeTrack("3", "olivia rodrigo feat. Guest"),
      makeTrack("4", "Zach Bryan"),
      makeTrack("5", "Harry Styles"),
      makeTrack("6", "Daft Punk"),
      makeTrack("7", "Frank Ocean"),
      makeTrack("8", "Billie Eilish"),
      makeTrack("9", "Fleetwood Mac"),
      makeTrack("10", "Kendrick Lamar"),
      makeTrack("11", "SZA"),
    ];

    expect(extractFeaturedArtistNames(tracks)).toEqual([
      "Olivia Rodrigo",
      "Zach Bryan",
      "Harry Styles",
      "Daft Punk",
      "Frank Ocean",
      "Billie Eilish",
      "Fleetwood Mac",
      "Kendrick Lamar",
    ]);
  });

  it("falls back to Unknown Artist only when no other artist exists", () => {
    const tracks = [makeTrack("1", "Unknown Artist"), makeTrack("2", null)];
    expect(extractFeaturedArtistNames(tracks)).toEqual(["Unknown Artist"]);
  });
});

describe("extractRankedFeaturedArtistNames", () => {
  it("ranks artists by frequency, liked preference, and play activity", () => {
    const tracks = [
      makeTrack("1", "One-Off Artist", { preference: "neutral", playCount: 0 }),
      makeTrack("2", "Defining Artist", { preference: "liked", playCount: 10 }),
      makeTrack("3", "Defining Artist", { preference: "liked", playCount: 5 }),
      makeTrack("4", "Frequent Artist", { preference: "neutral", playCount: 8 }),
      makeTrack("5", "Frequent Artist", { preference: "neutral", playCount: 4 }),
    ];

    expect(extractRankedFeaturedArtistNames(tracks, 3)).toEqual([
      "Defining Artist",
      "Frequent Artist",
      "One-Off Artist",
    ]);
  });
});
