import { describe, expect, it } from "vitest";
import {
  MetadataEnrichmentStatusSchema,
  cleanAlbumTitleForLookup,
  hasOnlyGenericOrEmptyGenres,
  isGenericGenre,
  normalizeMusicBrainzGenre,
  normalizeMusicBrainzTags,
  parseReleaseYear,
} from "./index.js";

describe("metadata-enrichment domain helpers", () => {
  describe("parseReleaseYear", () => {
    it("parses YYYY, YYYY-MM, and YYYY-MM-DD MusicBrainz first-release-date strings", () => {
      expect(parseReleaseYear("1980")).toBe(1980);
      expect(parseReleaseYear("1987-07")).toBe(1987);
      expect(parseReleaseYear("2000-10-24")).toBe(2000);
      expect(parseReleaseYear("  1991-09-24  ")).toBe(1991);
    });

    it("rejects empty, malformed, or out-of-range release dates", () => {
      expect(parseReleaseYear(null)).toBeNull();
      expect(parseReleaseYear(undefined)).toBeNull();
      expect(parseReleaseYear("")).toBeNull();
      expect(parseReleaseYear("   ")).toBeNull();
      expect(parseReleaseYear("80s")).toBeNull();
      expect(parseReleaseYear("0000-01-01")).toBeNull();
      expect(parseReleaseYear("1799")).toBeNull();
      expect(parseReleaseYear("2150-01-01")).toBeNull();
      expect(parseReleaseYear("1980/07/25")).toBeNull();
    });
  });

  describe("cleanAlbumTitleForLookup", () => {
    it("strips remaster, deluxe, bonus, and explicit edition suffixes", () => {
      expect(cleanAlbumTitleForLookup("Back In Black (2003 Remaster)")).toBe("Back In Black");
      expect(cleanAlbumTitleForLookup("Appetite For Destruction (Super Deluxe Edition)")).toBe(
        "Appetite For Destruction",
      );
      expect(cleanAlbumTitleForLookup("Hybrid Theory (Bonus Track Version)")).toBe("Hybrid Theory");
      expect(cleanAlbumTitleForLookup("Abbey Road [Remastered] (Deluxe)")).toBe("Abbey Road");
      expect(cleanAlbumTitleForLookup("Nevermind (30th Anniversary Edition) [Explicit]")).toBe(
        "Nevermind",
      );
    });

    it("preserves meaningful album titles without edition suffixes", () => {
      expect(cleanAlbumTitleForLookup("Dark Side of the Moon")).toBe("Dark Side of the Moon");
      expect(cleanAlbumTitleForLookup("(What's the Story) Morning Glory?")).toBe(
        "(What's the Story) Morning Glory?",
      );
      expect(cleanAlbumTitleForLookup("(Remastered)")).toBe("(Remastered)");
    });
  });

  describe("generic genre detection", () => {
    it("treats empty and generic placeholder genres as replaceable", () => {
      expect(isGenericGenre("")).toBe(true);
      expect(isGenericGenre("   ")).toBe(true);
      expect(isGenericGenre("Music")).toBe(true);
      expect(isGenericGenre("music")).toBe(true);
      expect(isGenericGenre("Unknown")).toBe(true);
      expect(isGenericGenre("Unknown Genre")).toBe(true);

      expect(hasOnlyGenericOrEmptyGenres([])).toBe(true);
      expect(hasOnlyGenericOrEmptyGenres(["Music"])).toBe(true);
      expect(hasOnlyGenericOrEmptyGenres(["music", "  "])).toBe(true);
    });

    it("preserves customized or specific genres", () => {
      expect(isGenericGenre("Rock")).toBe(false);
      expect(isGenericGenre("Synthwave")).toBe(false);
      expect(hasOnlyGenericOrEmptyGenres(["Rock"])).toBe(false);
      expect(hasOnlyGenericOrEmptyGenres(["Music", "Hard Rock"])).toBe(false);
      expect(hasOnlyGenericOrEmptyGenres(["Late Night Chill"])).toBe(false);
    });
  });

  describe("normalizeMusicBrainzTags", () => {
    it("maps MusicBrainz tags to clean canonical genres and filters out noise tags", () => {
      expect(normalizeMusicBrainzGenre("hard rock")).toBe("Hard Rock");
      expect(normalizeMusicBrainzGenre("nu-metal")).toBe("Metal");
      expect(normalizeMusicBrainzGenre("hip hop")).toBe("Hip-Hop");
      expect(normalizeMusicBrainzGenre("rhythm & blues")).toBe("R&B");
      expect(normalizeMusicBrainzGenre("alternative rock")).toBe("Alternative");
      expect(normalizeMusicBrainzGenre("indie rock")).toBe("Indie Rock");
      expect(normalizeMusicBrainzGenre("pop-rock")).toBe("Pop Rock");
      expect(normalizeMusicBrainzGenre("australian")).toBeNull();
      expect(normalizeMusicBrainzGenre("80s")).toBeNull();
      expect(normalizeMusicBrainzGenre("seen live")).toBeNull();

      const backInBlackGenres = normalizeMusicBrainzTags([
        { name: "australian", count: 25 },
        { name: "80s", count: 18 },
        { name: "hard rock", count: 14 },
        { name: "rock", count: 10 },
        { name: "classic rock", count: 8 },
        { name: "blues rock", count: 3 },
        { name: "seen live", count: 5 },
      ]);
      expect(backInBlackGenres).toEqual(["Hard Rock", "Rock", "Classic Rock"]);
    });

    it("combines vote weights for aliases of the same canonical genre and ignores non-positive counts", () => {
      const genres = normalizeMusicBrainzTags([
        { name: "hip hop", count: 4 },
        { name: "rap", count: 5 },
        { name: "pop", count: 6 },
        { name: "metal", count: 0 },
        { name: "country", count: -2 },
      ]);
      expect(genres).toEqual(["Hip-Hop", "Pop"]);
    });

    it("validates MetadataEnrichmentStatusSchema strictly", () => {
      const parsed = MetadataEnrichmentStatusSchema.parse({
        state: "running",
        totalAlbums: 197,
        processedAlbums: 42,
        updatedTracks: 310,
        skippedAlbums: 5,
        failedAlbums: 1,
        overwrite: false,
        startedAt: "2026-12-18T12:00:00.000Z",
        finishedAt: null,
      });
      expect(parsed.totalAlbums).toBe(197);
    });
  });
});
