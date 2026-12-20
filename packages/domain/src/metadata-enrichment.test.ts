import { describe, expect, it } from "vitest";
import {
  MetadataEnrichmentStatusSchema,
  cleanAlbumTitleForLookup,
  cleanArtistForLookup,
  cleanTrackTitleForLookup,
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
    it("strips remaster, deluxe, bonus, explicit, featured, and dash edition suffixes", () => {
      expect(cleanAlbumTitleForLookup("Back In Black (2003 Remaster)")).toBe("Back In Black");
      expect(cleanAlbumTitleForLookup("Nevermind (Remastered 2011)")).toBe("Nevermind");
      expect(cleanAlbumTitleForLookup("Appetite For Destruction (Super Deluxe Edition)")).toBe(
        "Appetite For Destruction",
      );
      expect(cleanAlbumTitleForLookup("Hybrid Theory (Bonus Track Version)")).toBe("Hybrid Theory");
      expect(cleanAlbumTitleForLookup("Abbey Road [Remastered] (Deluxe)")).toBe("Abbey Road");
      expect(cleanAlbumTitleForLookup("Nevermind (30th Anniversary Edition) [Explicit]")).toBe(
        "Nevermind",
      );
      expect(cleanAlbumTitleForLookup("Future Nostalgia - Deluxe Edition")).toBe(
        "Future Nostalgia",
      );
      expect(cleanAlbumTitleForLookup("Paranoid - Remastered 2012")).toBe("Paranoid");
      expect(cleanAlbumTitleForLookup("Sicko Mode (feat. Drake) [Explicit]")).toBe("Sicko Mode");
      expect(cleanAlbumTitleForLookup("The Wall (Disc 1)")).toBe("The Wall");
    });

    it("preserves meaningful album titles without edition suffixes", () => {
      expect(cleanAlbumTitleForLookup("Dark Side of the Moon")).toBe("Dark Side of the Moon");
      expect(cleanAlbumTitleForLookup("(What's the Story) Morning Glory?")).toBe(
        "(What's the Story) Morning Glory?",
      );
      expect(cleanAlbumTitleForLookup("(Remastered)")).toBe("(Remastered)");
    });
  });

  describe("cleanTrackTitleForLookup", () => {
    it("strips featured artists, radio edits, official video tags, and remaster suffixes", () => {
      expect(cleanTrackTitleForLookup("Sunflower (feat. Swae Lee) [Explicit]")).toBe("Sunflower");
      expect(cleanTrackTitleForLookup("Smells Like Teen Spirit - Remastered 2011")).toBe(
        "Smells Like Teen Spirit",
      );
      expect(cleanTrackTitleForLookup("Blinding Lights (Official Audio) - Radio Edit")).toBe(
        "Blinding Lights",
      );
      expect(cleanTrackTitleForLookup("Bohemian Rhapsody (2011 Remaster)")).toBe(
        "Bohemian Rhapsody",
      );
      expect(cleanTrackTitleForLookup("(Explicit)")).toBe("(Explicit)");
    });
  });

  describe("cleanArtistForLookup", () => {
    it("strips YouTube Topic/Official suffixes and collaborator credits while preserving comma artists", () => {
      expect(cleanArtistForLookup("Linkin Park - Topic")).toBe("Linkin Park");
      expect(cleanArtistForLookup("Dua Lipa (feat. DaBaby)")).toBe("Dua Lipa");
      expect(cleanArtistForLookup("AC/DC [Official]")).toBe("AC/DC");
      expect(cleanArtistForLookup("Tyler, The Creator feat. Frank Ocean")).toBe(
        "Tyler, The Creator",
      );
      expect(cleanArtistForLookup("   ")).toBe("");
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
        attempted: 42,
        enriched: 36,
        stillMissed: 6,
        overwrite: false,
        retryMissed: true,
        startedAt: "2026-12-18T12:00:00.000Z",
        finishedAt: null,
      });
      expect(parsed.totalAlbums).toBe(197);
      expect(parsed.attempted).toBe(42);
      expect(parsed.enriched).toBe(36);
      expect(parsed.stillMissed).toBe(6);
      expect(parsed.retryMissed).toBe(true);
    });
  });
});
