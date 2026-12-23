import { describe, expect, it } from "vitest";
import {
  ApplyMetadataCleanupInputSchema,
  CustomArtistMergeInputSchema,
  MetadataCleanupPlanSchema,
  type MetadataCleanupTrackInput,
  analyzeArtistAliases,
  analyzeTitleCleanup,
  analyzeYearNormalization,
  buildCustomArtistMergeDiffs,
  buildMetadataCleanupPlan,
  cleanTrackTitleMetadata,
  normalizeArtistAliasKey,
} from "./metadata-cleanup.js";

function makeTrack(
  overrides: Partial<MetadataCleanupTrackInput> & { readonly id: string },
): MetadataCleanupTrackInput {
  return {
    title: "Untitled Track",
    artist: "Sample Artist",
    album: "Sample Album",
    albumArtist: "Sample Artist",
    year: 2020,
    ...overrides,
  };
}

describe("normalizeArtistAliasKey", () => {
  it("normalizes case, leading The, ampersands, diacritics, and punctuation", () => {
    expect(normalizeArtistAliasKey("The Black Eyed Peas")).toBe("black eyed peas");
    expect(normalizeArtistAliasKey("Black Eyed Peas")).toBe("black eyed peas");
    expect(normalizeArtistAliasKey("BLACK EYED PEAS")).toBe("black eyed peas");
    expect(normalizeArtistAliasKey("Hall & Oates")).toBe("hall and oates");
    expect(normalizeArtistAliasKey("Hall and Oates")).toBe("hall and oates");
    expect(normalizeArtistAliasKey("Guns N' Roses")).toBe("guns n roses");
    expect(normalizeArtistAliasKey("Guns N Roses")).toBe("guns n roses");
    expect(normalizeArtistAliasKey("Beyoncé")).toBe("beyonce");
    expect(normalizeArtistAliasKey("Dr. Dre")).toBe("dr dre");
    expect(normalizeArtistAliasKey("Dr Dre")).toBe("dr dre");
  });
});

describe("analyzeArtistAliases", () => {
  it("clusters duplicate artist spellings and recommends the most common spelling", () => {
    const tracks: MetadataCleanupTrackInput[] = [
      makeTrack({ id: "t1", artist: "Black Eyed Peas", albumArtist: "Black Eyed Peas" }),
      makeTrack({ id: "t2", artist: "Black Eyed Peas", albumArtist: "Black Eyed Peas" }),
      makeTrack({ id: "t3", artist: "Black Eyed Peas", albumArtist: "Black Eyed Peas" }),
      makeTrack({ id: "t4", artist: "The Black Eyed Peas", albumArtist: "The Black Eyed Peas" }),
      makeTrack({ id: "t5", artist: "BLACK EYED PEAS", albumArtist: "BLACK EYED PEAS" }),
      makeTrack({ id: "t6", artist: "Daft Punk", albumArtist: "Daft Punk" }),
      makeTrack({ id: "t7", artist: "Various Artists", albumArtist: "Various Artists" }),
    ];

    const items = analyzeArtistAliases(tracks);
    expect(items).toHaveLength(2);

    const theItem = items.find((item) => item.beforeLabel === "The Black Eyed Peas");
    expect(theItem).toBeDefined();
    expect(theItem?.afterLabel).toBe("Black Eyed Peas");
    expect(theItem?.reason).toContain('Leading "The "');
    expect(theItem?.affectedTrackCount).toBe(1);
    expect(theItem?.changes[0]?.after.artist).toBe("Black Eyed Peas");
    expect(theItem?.changes[0]?.after.albumArtist).toBe("Black Eyed Peas");

    const capsItem = items.find((item) => item.beforeLabel === "BLACK EYED PEAS");
    expect(capsItem).toBeDefined();
    expect(capsItem?.afterLabel).toBe("Black Eyed Peas");
    expect(capsItem?.reason).toBe("Capitalization variant");
  });

  it("prefers mixed-case spelling on equal track-count ties", () => {
    const tracks: MetadataCleanupTrackInput[] = [
      makeTrack({ id: "t1", artist: "daft punk", albumArtist: null }),
      makeTrack({ id: "t2", artist: "Daft Punk", albumArtist: null }),
    ];

    const items = analyzeArtistAliases(tracks);
    expect(items).toHaveLength(1);
    expect(items[0]?.beforeLabel).toBe("daft punk");
    expect(items[0]?.afterLabel).toBe("Daft Punk");
  });

  it("builds exact diffs for custom manual artist merges", () => {
    const tracks: MetadataCleanupTrackInput[] = [
      makeTrack({ id: "t1", artist: "Kanye", albumArtist: "Kanye" }),
      makeTrack({ id: "t2", artist: "Kanye", albumArtist: "Various Artists" }),
      makeTrack({ id: "t3", artist: "Ye", albumArtist: "Ye" }),
    ];

    const diffs = buildCustomArtistMergeDiffs(tracks, "Kanye", "Kanye West");
    expect(diffs).toHaveLength(2);
    expect(diffs[0]?.after.artist).toBe("Kanye West");
    expect(diffs[0]?.after.albumArtist).toBe("Kanye West");
    expect(diffs[1]?.after.artist).toBe("Kanye West");
    expect(diffs[1]?.after.albumArtist).toBe("Various Artists");
  });
});

describe("cleanTrackTitleMetadata & analyzeTitleCleanup", () => {
  it('strips leading "Artist - " and "AlbumArtist - " prefixes', () => {
    const res1 = cleanTrackTitleMetadata("Daft Punk - Harder Better Faster", "Daft Punk", null);
    expect(res1.cleanedTitle).toBe("Harder Better Faster");
    expect(res1.strippedArtistPrefix).toBe(true);

    const res2 = cleanTrackTitleMetadata(
      "The Weeknd – Blinding Lights",
      "The Weeknd feat. Rosalía",
      "The Weeknd",
    );
    expect(res2.cleanedTitle).toBe("Blinding Lights");
    expect(res2.strippedArtistPrefix).toBe(true);
  });

  it("strips common rip-clutter tags including stacked suffixes", () => {
    expect(
      cleanTrackTitleMetadata("Midnight City (Official Audio)", "M83", null).cleanedTitle,
    ).toBe("Midnight City");
    expect(
      cleanTrackTitleMetadata("Numb [Official Music Video] [HD]", "Linkin Park", null).cleanedTitle,
    ).toBe("Numb");
    expect(
      cleanTrackTitleMetadata("Dreams (Remastered 2004)", "Fleetwood Mac", null).cleanedTitle,
    ).toBe("Dreams");
    expect(
      cleanTrackTitleMetadata("Bohemian Rhapsody (2011 Remaster)", "Queen", null).cleanedTitle,
    ).toBe("Bohemian Rhapsody");
    expect(cleanTrackTitleMetadata("Yellow [Lyrics]", "Coldplay", null).cleanedTitle).toBe(
      "Yellow",
    );
    expect(
      cleanTrackTitleMetadata("Coldplay - Fix You (Official Video) (HD)", "Coldplay", "Coldplay")
        .cleanedTitle,
    ).toBe("Fix You");
  });

  it("preserves legitimate parentheticals like feat., Live, Acoustic, Remix, Edit, Clean, Explicit", () => {
    const protectedTitles = [
      "Sicko Mode (feat. Drake)",
      "Hotel California (Live)",
      "Hotel California (Live at The Forum)",
      "Take On Me (Acoustic)",
      "Summertime Sadness (Cedric Gervais Remix)",
      "Blinding Lights (Radio Edit)",
      "Lose Yourself (Clean)",
      "Lose Yourself (Explicit)",
      "Paranoid Android (Demo Version)",
      "T-Shirt",
    ];

    for (const title of protectedTitles) {
      const res = cleanTrackTitleMetadata(title, "Artist", "Artist");
      expect(res.cleanedTitle, `should not mutate "${title}"`).toBe(title);
    }
  });

  it("strips trailing clutter while keeping an inner legitimate parenthetical intact", () => {
    const res = cleanTrackTitleMetadata(
      "Stay (feat. Justin Bieber) (Official Video)",
      "The Kid LAROI",
      null,
    );
    expect(res.cleanedTitle).toBe("Stay (feat. Justin Bieber)");
    expect(res.strippedClutterTags).toEqual(["(Official Video)"]);
  });

  it("emits title_cleanup items only for tracks whose titles actually change", () => {
    const tracks: MetadataCleanupTrackInput[] = [
      makeTrack({ id: "t1", title: "M83 - Midnight City (Official Audio)", artist: "M83" }),
      makeTrack({ id: "t2", title: "Wait (Acoustic)", artist: "M83" }),
    ];

    const items = analyzeTitleCleanup(tracks);
    expect(items).toHaveLength(1);
    expect(items[0]?.id).toBe("title_cleanup:t1");
    expect(items[0]?.afterLabel).toBe("Midnight City");
  });
});

describe("analyzeYearNormalization", () => {
  it("fills missing years from album consensus and fixes single-track outliers", () => {
    const tracks: MetadataCleanupTrackInput[] = [
      makeTrack({ id: "t1", artist: "Daft Punk", album: "Discovery", year: 2001 }),
      makeTrack({ id: "t2", artist: "Daft Punk", album: "Discovery", year: 2001 }),
      makeTrack({ id: "t3", artist: "Daft Punk", album: "Discovery", year: 2001 }),
      makeTrack({ id: "t4", artist: "Daft Punk", album: "Discovery", year: 2001 }),
      makeTrack({ id: "t5", artist: "Daft Punk", album: "Discovery", year: null }),
      makeTrack({ id: "t6", artist: "Daft Punk", album: "Discovery", year: 2024 }),
    ];

    const items = analyzeYearNormalization(tracks);
    expect(items).toHaveLength(1);
    expect(items[0]?.afterLabel).toBe("2001");
    expect(items[0]?.affectedTrackCount).toBe(2);
    expect(items[0]?.changes.map((c) => c.trackId).sort()).toEqual(["t5", "t6"]);
    expect(items[0]?.changes.every((c) => c.after.year === 2001)).toBe(true);
  });

  it("skips ambiguous/tied albums and generic album names", () => {
    const tracks: MetadataCleanupTrackInput[] = [
      makeTrack({ id: "t1", artist: "Artist A", album: "Greatest Hits", year: 1998 }),
      makeTrack({ id: "t2", artist: "Artist A", album: "Greatest Hits", year: 2002 }),
      makeTrack({ id: "t3", artist: "Artist B", album: "Unknown Album", year: 2015 }),
      makeTrack({ id: "t4", artist: "Artist B", album: "Unknown Album", year: null }),
    ];

    const items = analyzeYearNormalization(tracks);
    expect(items).toHaveLength(0);
  });
});

describe("buildMetadataCleanupPlan & input schemas", () => {
  it("produces a valid MetadataCleanupPlan matching the canonical Zod schema", () => {
    const tracks: MetadataCleanupTrackInput[] = [
      makeTrack({
        id: "t1",
        artist: "The Strokes",
        albumArtist: "The Strokes",
        album: "Is This It",
        year: 2001,
      }),
      makeTrack({
        id: "t2",
        artist: "The Strokes",
        albumArtist: "The Strokes",
        album: "Is This It",
        year: 2001,
      }),
      makeTrack({
        id: "t3",
        artist: "Strokes",
        albumArtist: "Strokes",
        album: "Is This It",
        title: "Strokes - Last Nite (Official Video)",
        year: null,
      }),
    ];

    const plan = buildMetadataCleanupPlan(tracks, "2026-12-22T00:00:00.000Z");
    const parsed = MetadataCleanupPlanSchema.parse(plan);
    expect(parsed.totalTrackCount).toBe(3);
    expect(parsed.artistAliases).toHaveLength(1);
    expect(parsed.titleCleanup).toHaveLength(1);
    expect(parsed.yearNormalization).toHaveLength(1);
    expect(parsed.totalItemCount).toBe(3);
  });

  it("validates ApplyMetadataCleanupInputSchema and CustomArtistMergeInputSchema", () => {
    expect(
      CustomArtistMergeInputSchema.safeParse({ sourceArtist: "A", targetArtist: "A" }).success,
    ).toBe(false);
    expect(ApplyMetadataCleanupInputSchema.safeParse({}).success).toBe(false);
    expect(ApplyMetadataCleanupInputSchema.safeParse({ itemIds: [] }).success).toBe(false);
    expect(
      ApplyMetadataCleanupInputSchema.safeParse({ itemIds: ["title_cleanup:t1"] }).success,
    ).toBe(true);
    expect(
      ApplyMetadataCleanupInputSchema.safeParse({
        customArtistMerge: { sourceArtist: "A", targetArtist: "B" },
      }).success,
    ).toBe(true);
  });
});
