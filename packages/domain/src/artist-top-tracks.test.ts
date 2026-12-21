import { describe, expect, it } from "vitest";
import {
  type ArtistTrackPlayStat,
  extractAllArtistCredits,
  matchOwnedTracksToTopTracks,
  normalizeArtistKey,
  normalizeTrackTitleForMatch,
  rankArtistTracksByLibraryFallback,
  scoreArtistNameMatch,
} from "./artist-top-tracks.js";
import type { Track } from "./entities.js";

function makeTrack(overrides: {
  readonly id: string;
  readonly title: string;
  readonly artist?: string | null;
  readonly album?: string | null;
  readonly preference?: Track["preference"];
  readonly playCount?: number;
}): Track {
  return {
    id: overrides.id,
    libraryRootId: "root-1",
    relativePath: `${overrides.id}.opus`,
    contentHash: `hash-${overrides.id}`,
    artworkHash: null,
    codec: "opus",
    bitrateKbps: 160,
    durationSeconds: 210,
    sizeBytes: 1_000_000,
    mtimeMs: 1_700_000_000_000,
    metadata: {
      title: overrides.title,
      artist: overrides.artist ?? "Taylor Swift",
      album: overrides.album ?? "1989",
      albumArtist: overrides.artist ?? "Taylor Swift",
      discNumber: 1,
      trackNumber: 1,
      year: 2014,
      genres: ["Pop"],
    },
    preference: overrides.preference ?? "neutral",
    tags: [],
    playCount: overrides.playCount ?? 0,
    addedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    missing: false,
  };
}

describe("@hum/domain ArtistTopTrack normalization and matching", () => {
  it("normalizes artist keys across accents, punctuation, ampersands, and channel noise", () => {
    expect(normalizeArtistKey("Beyoncé")).toBe("beyonce");
    expect(normalizeArtistKey("Tyler, The Creator")).toBe("tyler the creator");
    expect(normalizeArtistKey("Simon & Garfunkel")).toBe("simon and garfunkel");
    expect(normalizeArtistKey("AC/DC")).toBe("ac dc");
    expect(normalizeArtistKey("The Weeknd - Topic")).toBe("the weeknd");
    expect(scoreArtistNameMatch("The Black Eyed Peas", "Black Eyed Peas")).toBe(85);
    expect(scoreArtistNameMatch("Beyonce", "Beyoncé")).toBe(100);
    expect(scoreArtistNameMatch("Taylor Swift", "Kanye West")).toBe(0);
  });

  it("normalizes track titles across edition, Taylor's Version, remaster, and feat. variants", () => {
    expect(normalizeTrackTitleForMatch("Cruel Summer")).toBe("cruel summer");
    expect(normalizeTrackTitleForMatch("Blank Space (Taylor's Version)")).toBe("blank space");
    expect(normalizeTrackTitleForMatch("Blank Space (Taylor’s Version) [From The Vault]")).toBe(
      "blank space",
    );
    expect(normalizeTrackTitleForMatch("Something in the Orange (Z&E's Version)")).toBe(
      "something in the orange",
    );
    expect(normalizeTrackTitleForMatch("Bohemian Rhapsody - Remastered 2011")).toBe(
      "bohemian rhapsody",
    );
    expect(normalizeTrackTitleForMatch("Blinding Lights (feat. Rosalía) [Explicit]")).toBe(
      "blinding lights",
    );
    expect(normalizeTrackTitleForMatch("Anti-Hero (Radio Edit)")).toBe("anti hero");
  });

  it("matches owned tracks in real-world popularity rank order without duplicates and prefers studio over live", () => {
    const owned = [
      makeTrack({ id: "t-cruel-live", title: "Cruel Summer (Live from Eras)" }),
      makeTrack({ id: "t-cruel", title: "Cruel Summer" }),
      makeTrack({ id: "t-blank-tv", title: "Blank Space (Taylor's Version)" }),
      makeTrack({ id: "t-anti", title: "Anti-Hero", preference: "liked" }),
      makeTrack({ id: "t-atw", title: "All Too Well (10 Minute Version) (Taylor's Version)" }),
    ];

    const rankings = [
      { rank: 1, trackTitleNormalized: "cruel summer", rawTitle: "Cruel Summer" },
      { rank: 2, trackTitleNormalized: "anti hero", rawTitle: "Anti-Hero" },
      { rank: 3, trackTitleNormalized: "shake it off", rawTitle: "Shake It Off" }, // not owned
      { rank: 4, trackTitleNormalized: "blank space", rawTitle: "Blank Space" },
      { rank: 5, trackTitleNormalized: "cruel summer", rawTitle: "Cruel Summer (Single Version)" }, // dup
      { rank: 6, trackTitleNormalized: "all too well", rawTitle: "All Too Well" },
    ];

    const matched = matchOwnedTracksToTopTracks(owned, rankings, 10);
    expect(matched.map((item) => ({ rank: item.rank, id: item.track.id }))).toEqual([
      { rank: 1, id: "t-cruel" },
      { rank: 2, id: "t-anti" },
      { rank: 3, id: "t-blank-tv" },
      { rank: 4, id: "t-atw" },
    ]);
  });

  it("prefers liked track over neutral duplicate when matching the same external title", () => {
    const owned = [
      makeTrack({ id: "t-1", title: "Style", preference: "neutral" }),
      makeTrack({ id: "t-2", title: "Style (Taylor's Version)", preference: "liked" }),
    ];
    const rankings = [
      { rank: 1, trackTitleNormalized: "style", rawTitle: "Style (Taylor's Version)" },
    ];
    const matched = matchOwnedTracksToTopTracks(owned, rankings);
    expect(matched.map((item) => item.track.id)).toEqual(["t-2"]);
  });

  it("falls back cleanly to personal PlayEvent + liked order with disliked tracks last", () => {
    const owned = [
      makeTrack({ id: "t-disliked", title: "Alpha", preference: "disliked", playCount: 20 }),
      makeTrack({ id: "t-neutral", title: "Beta", preference: "neutral", playCount: 1 }),
      makeTrack({ id: "t-liked-zero", title: "Gamma", preference: "liked", playCount: 0 }),
      makeTrack({ id: "t-played", title: "Delta", preference: "neutral", playCount: 3 }),
      makeTrack({ id: "t-most-listened", title: "Epsilon", preference: "liked", playCount: 3 }),
    ];
    const playStats = new Map<string, ArtistTrackPlayStat>([
      ["t-played", { playEventsCount: 3, listenedSeconds: 400 }],
      ["t-most-listened", { playEventsCount: 5, listenedSeconds: 900 }],
    ]);

    const fallback = rankArtistTracksByLibraryFallback(owned, playStats, 10);
    expect(fallback.map((item) => ({ rank: item.rank, id: item.track.id }))).toEqual([
      { rank: 1, id: "t-most-listened" },
      { rank: 2, id: "t-played" },
      { rank: 3, id: "t-neutral" },
      { rank: 4, id: "t-liked-zero" },
      { rank: 5, id: "t-disliked" },
    ]);
  });

  it("extracts individual featured and collaborator artist credits cleanly", () => {
    expect(extractAllArtistCredits("Taylor Swift feat. Post Malone")).toContain("Post Malone");
    expect(extractAllArtistCredits("Kendrick Lamar, SZA")).toContain("SZA");
    expect(extractAllArtistCredits("Daft Punk (ft. Pharrell Williams)")).toContain(
      "Pharrell Williams",
    );
  });
});
