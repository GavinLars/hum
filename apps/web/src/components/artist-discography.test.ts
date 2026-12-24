import type { AlbumSummary } from "@hum/domain";
import { describe, expect, it } from "vitest";
import { classifyArtistRelease, splitArtistDiscography } from "./artist-discography";

function makeAlbum(overrides: Partial<AlbumSummary> & { readonly album: string }): AlbumSummary {
  return {
    album: overrides.album,
    artist: overrides.artist ?? "Test Artist",
    artworkHash: overrides.artworkHash ?? null,
    year: overrides.year ?? null,
    trackCount: overrides.trackCount ?? 10,
    totalDurationSeconds: overrides.totalDurationSeconds ?? 2400,
  };
}

describe("artist-discography", () => {
  it("classifies Albums, EPs, and Singles by title cues and track count", () => {
    expect(classifyArtistRelease(makeAlbum({ album: "Full Record", trackCount: 11 }))).toBe(
      "Album",
    );
    expect(classifyArtistRelease(makeAlbum({ album: "Midnight EP", trackCount: 4 }))).toBe("EP");
    expect(
      classifyArtistRelease(makeAlbum({ album: "Acoustic Sessions - EP", trackCount: 8 })),
    ).toBe("EP");
    expect(classifyArtistRelease(makeAlbum({ album: "Five Tracks", trackCount: 5 }))).toBe("EP");
    expect(classifyArtistRelease(makeAlbum({ album: "Get Lucky - Single", trackCount: 3 }))).toBe(
      "Single",
    );
    expect(classifyArtistRelease(makeAlbum({ album: "Lead Cut - Single", trackCount: 1 }))).toBe(
      "Single",
    );
    expect(classifyArtistRelease(makeAlbum({ album: "B-Side Pair", trackCount: 2 }))).toBe(
      "Single",
    );
    expect(classifyArtistRelease(makeAlbum({ album: "Deep Sleep", trackCount: 11 }))).toBe("Album");
    expect(classifyArtistRelease(makeAlbum({ album: "Non-Single Stories", trackCount: 10 }))).toBe(
      "Album",
    );
  });

  it("splits discography newest-first and selects Latest Release", () => {
    const result = splitArtistDiscography([
      makeAlbum({ album: "Debut LP", year: 2019, trackCount: 10 }),
      makeAlbum({ album: "Fresh Drop - Single", year: 2025, trackCount: 1 }),
      makeAlbum({ album: "Second LP", year: 2023, trackCount: 12 }),
      makeAlbum({ album: "Summer Sessions (EP)", year: 2021, trackCount: 4 }),
      makeAlbum({ album: "Undated Demo", year: null, trackCount: 3 }),
    ]);

    expect(result.latestRelease?.album).toBe("Fresh Drop - Single");
    expect(result.albums.map((a) => a.album)).toEqual(["Second LP", "Debut LP"]);
    expect(result.singlesAndEps.map((a) => a.album)).toEqual([
      "Fresh Drop - Single",
      "Summer Sessions (EP)",
      "Undated Demo",
    ]);
  });

  it("handles an empty discography cleanly", () => {
    expect(splitArtistDiscography([])).toEqual({
      latestRelease: null,
      albums: [],
      singlesAndEps: [],
    });
  });
});
