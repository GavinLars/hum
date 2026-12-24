import { describe, expect, it } from "vitest";
import {
  ArtistMediaEnrichRequestSchema,
  ArtistMediaEnrichResultSchema,
  ArtistMediaOverrideInputSchema,
  ArtistMediaSchema,
  SimilarArtistSchema,
  buildArtistMediaAssetUrl,
  computeOwnedSimilarArtists,
  deriveEditorialAccentHex,
} from "./artist-media.js";

describe("@hum/domain ArtistMedia & SimilarArtist schemas", () => {
  it("validates ArtistMedia and SimilarArtist payloads strictly", () => {
    const validSimilar = SimilarArtistSchema.parse({
      artistKey: "paramore",
      displayName: "Paramore",
      score: 0.88,
      source: "hybrid",
      hasPortrait: true,
      portraitUrl: "/api/artists/Paramore/portrait?v=abc123",
      fallbackArtworkHash: null,
    });
    expect(validSimilar.source).toBe("hybrid");

    const validMedia = ArtistMediaSchema.parse({
      artistKey: "blink 182",
      displayName: "blink-182",
      bio: "American rock band formed in Poway, California.",
      accentHex: "#3B82F6",
      source: "mixed",
      manualOverride: false,
      hasPortrait: true,
      portraitUrl: "/api/artists/blink-182/portrait?v=deadbeef",
      hasHeroImage: true,
      heroImageUrl: "/api/artists/blink-182/hero-image?v=cafebabe",
      hasWordmark: false,
      wordmarkUrl: null,
      hasHeroVideo: false,
      heroVideoUrl: null,
      enrichedAt: "2026-12-23T12:00:00.000Z",
      updatedAt: "2026-12-23T12:00:00.000Z",
      similarArtists: [validSimilar],
    });
    expect(validMedia.accentHex).toBe("#3b82f6");
    expect(validMedia.similarArtists).toHaveLength(1);

    expect(
      ArtistMediaOverrideInputSchema.safeParse({
        bio: "Custom bio",
        accentHex: "#ff00aa",
        clearHeroVideo: true,
      }).success,
    ).toBe(true);
    expect(
      ArtistMediaOverrideInputSchema.safeParse({
        accentHex: "not-a-color",
      }).success,
    ).toBe(false);

    expect(
      ArtistMediaEnrichRequestSchema.safeParse({
        artist: "blink-182",
        force: true,
        limit: 25,
      }).success,
    ).toBe(true);
    expect(
      ArtistMediaEnrichResultSchema.safeParse({
        totalArtists: 10,
        processedCount: 8,
        enrichedCount: 7,
        skippedManualCount: 1,
        skippedExistingCount: 1,
        failedCount: 0,
        similarLinksUpdated: 24,
      }).success,
    ).toBe(true);
  });

  it("builds encoded asset URLs and deterministic editorial accent hexes", () => {
    expect(buildArtistMediaAssetUrl("AC/DC", "portrait", "a1b2c3")).toBe(
      "/api/artists/AC%2FDC/portrait?v=a1b2c3",
    );
    expect(buildArtistMediaAssetUrl("Daft Punk", "hero_video")).toBe(
      "/api/artists/Daft%20Punk/hero-video",
    );
    const accent = deriveEditorialAccentHex("Taylor Swift");
    expect(accent).toMatch(/^#[0-9a-f]{6}$/);
    expect(deriveEditorialAccentHex("taylor swift")).toBe(accent);
  });

  it("computes owned-only SimilarArtists combining Deezer related and local genre/AudioFeatures", () => {
    const ownedArtists = [
      {
        artistKey: "blink-182",
        genreCounts: { "pop punk": 10, rock: 5 },
        avgBpm: 165,
        avgEnergy: 0.85,
        avgValence: 0.72,
      },
      {
        artistKey: "Sum 41",
        genreCounts: { "pop punk": 8, rock: 4 },
        avgBpm: 162,
        avgEnergy: 0.88,
        avgValence: 0.65,
      },
      {
        artistKey: "Green Day",
        genreCounts: { "pop punk": 7, punk: 3 },
        avgBpm: 158,
        avgEnergy: 0.82,
        avgValence: 0.6,
      },
      {
        artistKey: "Miles Davis",
        genreCounts: { jazz: 12 },
        avgBpm: 92,
        avgEnergy: 0.25,
        avgValence: 0.38,
      },
    ];

    const links = computeOwnedSimilarArtists({
      targetArtistKey: "blink-182",
      ownedArtists,
      externalRelatedNames: ["Unowned Band", "Sum 41", "blink-182", "Another Unowned"],
      limit: 5,
    });

    // Never includes self or unowned artists
    expect(links.map((item) => item.similarArtistKey)).not.toContain("unowned band");
    expect(links.map((item) => item.similarArtistKey)).not.toContain("blink 182");

    // Sum 41 matches both Deezer related and local pop-punk/AudioFeatures -> hybrid ranked #1
    expect(links[0]?.similarArtistKey).toBe("sum 41");
    expect(links[0]?.source).toBe("hybrid");
    expect(links[0]?.score).toBeGreaterThan(0.8);

    // Green Day matches via local genre + AudioFeatures -> local_features ranked #2
    expect(links[1]?.similarArtistKey).toBe("green day");
    expect(links[1]?.source).toBe("local_features");

    // Miles Davis has disjoint genres and distant audio features -> below threshold or far below Green Day
    const miles = links.find((item) => item.similarArtistKey === "miles davis");
    if (miles) {
      expect(miles.score).toBeLessThan(links[1]?.score ?? 0);
    }
  });
});
