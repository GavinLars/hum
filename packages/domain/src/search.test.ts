import { describe, expect, it } from "vitest";
import {
  normalizeSearchText,
  scoreSearchField,
  selectTopSearchResult,
  stripLeadingSearchArticle,
  tokenizeSearchQuery,
} from "./search.js";
import { BUILT_IN_VIBES } from "./vibe.js";

describe("domain universal search helpers", () => {
  it("normalizes diacritics, apostrophes, punctuation, and case", () => {
    expect(normalizeSearchText("Beyoncé — Déjà Vu!")).toBe("beyonce deja vu");
    expect(normalizeSearchText("Don't Stop Believin'")).toBe("dont stop believin");
    expect(normalizeSearchText("Drop-Dead Legs (Remastered)")).toBe("drop dead legs remastered");
    expect(normalizeSearchText("   AC/DC   ")).toBe("ac dc");
  });

  it("strips leading 'the ' only when followed by more text", () => {
    expect(stripLeadingSearchArticle("the beatles")).toBe("beatles");
    expect(stripLeadingSearchArticle("the")).toBe("the");
    expect(stripLeadingSearchArticle("beatles")).toBe("beatles");
  });

  it("tokenizes queries with deduplication and leading article stripping", () => {
    expect(tokenizeSearchQuery("The Drop-Dead Legs!")).toEqual(["drop", "dead", "legs"]);
    expect(tokenizeSearchQuery("redbone redbone")).toEqual(["redbone"]);
    expect(tokenizeSearchQuery("   !!!   ")).toEqual([]);
  });

  it("scores exact > prefix > word-boundary > substring > multi-token", () => {
    const exact = scoreSearchField("The Beatles", "beatles");
    const prefix = scoreSearchField("Beatles Anthology", "beatles");
    const wordBoundary = scoreSearchField("Best of Beatles", "beatles");
    const substring = scoreSearchField("Superbeatles", "beatles");
    const noMatch = scoreSearchField("Miles Davis", "beatles");

    expect(exact).toBe(100);
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(wordBoundary);
    expect(wordBoundary).toBeGreaterThan(substring);
    expect(substring).toBeGreaterThan(0);
    expect(noMatch).toBe(0);
  });

  it("selects the strongest Top Result across groups", () => {
    const lateNightVibe = BUILT_IN_VIBES.find((v) => v.id === "late-night");
    expect(lateNightVibe).toBeDefined();

    const topArtist = selectTopSearchResult("redbone", {
      tracks: [],
      albums: [
        {
          album: "Redbone Greatest Hits",
          artist: "Redbone",
          artworkHash: null,
          year: 1974,
          trackCount: 10,
          totalDurationSeconds: 2100,
        },
      ],
      artists: [
        {
          artist: "Redbone",
          artworkHash: null,
          albumCount: 2,
          trackCount: 14,
          totalDurationSeconds: 2900,
        },
      ],
      playlists: [],
      smartPlaylists: [],
      vibes: lateNightVibe ? [lateNightVibe] : [],
    });

    expect(topArtist?.kind).toBe("artist");
    if (topArtist?.kind === "artist") {
      expect(topArtist.artist.artist).toBe("Redbone");
    }
  });
});
