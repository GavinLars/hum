import { describe, expect, it } from "vitest";
import {
  ArtworkHashSchema,
  ArtworkMimeTypeSchema,
  ArtworkSchema,
  LibraryRootSchema,
  MAX_RULE_GROUP_DEPTH,
  OfflineBundleSchema,
  OfflineDownloadQualitySchema,
  PlaybackQueueSchema,
  PreferenceSchema,
  RuleConditionFieldSchema,
  type RuleGroup,
  RuleGroupSchema,
  ScanRunSchema,
  SmartPlaylistSchema,
  StreamProfileSchema,
  TagSchema,
  TrackSchema,
  isDisliked,
  parseByteRangeHeader,
  ruleGroupTargetsDisliked,
} from "./index.js";

const SAMPLE_TIMESTAMP = "2026-12-17T21:00:00Z";

function buildNestedRuleGroup(depth: number, leafGroup?: RuleGroup): RuleGroup {
  let current: RuleGroup = leafGroup ?? {
    combinator: "and",
    conditions: [{ field: "genre", operator: "contains", value: "ambient" }],
    groups: [],
  };

  for (let level = 1; level < depth; level += 1) {
    current = {
      combinator: level % 2 === 0 ? "and" : "or",
      conditions: [],
      groups: [current],
    };
  }

  return current;
}

describe("@hum/domain glossary entity schemas", () => {
  it("validates Preference states and identifies disliked tracks", () => {
    expect(PreferenceSchema.parse("liked")).toBe("liked");
    expect(PreferenceSchema.parse("neutral")).toBe("neutral");
    expect(PreferenceSchema.parse("disliked")).toBe("disliked");
    expect(PreferenceSchema.safeParse("favorite").success).toBe(false);

    expect(isDisliked("disliked")).toBe(true);
    expect(isDisliked("liked")).toBe(false);
    expect(isDisliked("neutral")).toBe(false);
  });

  it("validates LibraryRoot, Tag, and StreamProfile", () => {
    expect(
      LibraryRootSchema.safeParse({
        id: "root-1",
        name: "Main Music",
        path: "D:\\Music",
        kind: "watched",
        createdAt: SAMPLE_TIMESTAMP,
      }).success,
    ).toBe(true);

    expect(
      LibraryRootSchema.safeParse({
        id: "root-2",
        name: "Uploads",
        path: "D:\\hum-uploads",
        kind: "invalid-kind",
        createdAt: SAMPLE_TIMESTAMP,
      }).success,
    ).toBe(false);

    expect(
      TagSchema.safeParse({
        id: "tag-1",
        name: "late-night",
        createdAt: SAMPLE_TIMESTAMP,
      }).success,
    ).toBe(true);

    expect(
      TagSchema.safeParse({
        id: "tag-2",
        name: "Late Night",
        createdAt: SAMPLE_TIMESTAMP,
      }).success,
    ).toBe(false);

    expect(StreamProfileSchema.parse("direct")).toBe("direct");
    expect(StreamProfileSchema.parse("transcoded")).toBe("transcoded");
    expect(StreamProfileSchema.safeParse("hls").success).toBe(false);

    const validHash = "a".repeat(64);
    expect(ArtworkHashSchema.parse(validHash)).toBe(validHash);
    expect(ArtworkHashSchema.safeParse("A".repeat(64)).success).toBe(false);
    expect(ArtworkHashSchema.safeParse("../etc/passwd").success).toBe(false);
    expect(ArtworkHashSchema.safeParse("a".repeat(63)).success).toBe(false);
    expect(ArtworkMimeTypeSchema.options).toEqual(["image/jpeg", "image/png", "image/webp"]);
    expect(
      ArtworkSchema.safeParse({
        hash: validHash,
        mimeType: "image/jpeg",
        sizeBytes: 4096,
        createdAt: SAMPLE_TIMESTAMP,
      }).success,
    ).toBe(true);
    expect(
      ArtworkSchema.safeParse({
        hash: validHash,
        mimeType: "image/svg+xml",
        sizeBytes: 4096,
        createdAt: SAMPLE_TIMESTAMP,
      }).success,
    ).toBe(false);
    expect(
      ArtworkSchema.safeParse({
        hash: validHash,
        mimeType: "image/png",
        sizeBytes: 0,
        createdAt: SAMPLE_TIMESTAMP,
      }).success,
    ).toBe(false);
  });

  it("validates Track and rejects path traversal in relativePath", () => {
    const validTrack = {
      id: "track-1",
      libraryRootId: "root-1",
      relativePath: "Boards of Canada/Geogaddi/01 Ready Lets Go.flac",
      contentHash: "sha256:abcdef0123456789",
      artworkHash: null,
      codec: "flac",
      bitrateKbps: 912,
      durationSeconds: 59.4,
      sizeBytes: 6_812_340,
      mtimeMs: 1_734_469_200_000,
      metadata: {
        title: "Ready Lets Go",
        artist: "Boards of Canada",
        album: "Geogaddi",
        albumArtist: "Boards of Canada",
        trackNumber: 1,
        year: 2002,
        genres: ["ambient", "idm"],
      },
      preference: "liked",
      tags: ["late-night", "instrumental"],
      playCount: 12,
      addedAt: SAMPLE_TIMESTAMP,
      updatedAt: SAMPLE_TIMESTAMP,
      missing: false,
    };

    expect(TrackSchema.safeParse(validTrack).success).toBe(true);
    expect(TrackSchema.safeParse({ ...validTrack, artworkHash: "f".repeat(64) }).success).toBe(
      true,
    );
    expect(TrackSchema.safeParse({ ...validTrack, artworkHash: "not-a-hex-hash" }).success).toBe(
      false,
    );
    const { artworkHash: _omitted, ...legacyTrack } = validTrack;
    const legacyParsed = TrackSchema.safeParse(legacyTrack);
    expect(legacyParsed.success).toBe(true);
    if (legacyParsed.success) {
      expect(legacyParsed.data.artworkHash).toBeNull();
    }

    const unsafePaths = [
      "../secrets/keys.txt",
      "artist/../../windows/system32/cmd.exe",
      "/etc/passwd",
      "\\server\\share\\track.mp3",
      "C:\\Music\\track.mp3",
      "artist/./track.mp3",
      "artist/track.mp3\0.flac",
      "artist/bad\nname.mp3",
      "artist/bad\x1fname.mp3",
      "CON.wav",
      "NUL.mix.mp3",
      "nested/AUX .flac",
      "nested/LPT1.dir/track.mp3",
    ];

    for (const unsafePath of unsafePaths) {
      const result = TrackSchema.safeParse({ ...validTrack, relativePath: unsafePath });
      expect(result.success, `expected path "${unsafePath}" to be rejected`).toBe(false);
    }
  });

  it("validates ScanRun, PlaybackQueue, and OfflineBundle invariants", () => {
    expect(
      ScanRunSchema.safeParse({
        id: "scan-1",
        libraryRootIds: ["root-1"],
        status: "running",
        startedAt: SAMPLE_TIMESTAMP,
        finishedAt: null,
        addedCount: 0,
        updatedCount: 0,
        missingCount: 0,
        errorCount: 0,
        errorMessage: null,
      }).success,
    ).toBe(true);

    expect(
      ScanRunSchema.safeParse({
        id: "scan-2",
        libraryRootIds: ["root-1"],
        status: "completed",
        startedAt: SAMPLE_TIMESTAMP,
        finishedAt: null,
        addedCount: 10,
        updatedCount: 2,
        missingCount: 0,
        errorCount: 0,
        errorMessage: null,
      }).success,
    ).toBe(false);

    expect(
      PlaybackQueueSchema.safeParse({
        trackIds: [],
        currentIndex: -1,
        shuffled: false,
        repeatMode: "off",
      }).success,
    ).toBe(true);

    expect(
      PlaybackQueueSchema.safeParse({
        trackIds: ["track-1", "track-2"],
        currentIndex: 2,
        shuffled: false,
        repeatMode: "all",
      }).success,
    ).toBe(false);

    expect(
      OfflineBundleSchema.safeParse({
        id: "bundle-1",
        name: "Night Drive",
        smartPlaylistId: "pl-1",
        trackIds: ["track-1", "track-2"],
        streamProfile: "transcoded",
        status: "syncing",
        totalBytes: 12_000_000,
        cachedTrackIds: ["track-1"],
        updatedAt: SAMPLE_TIMESTAMP,
      }).success,
    ).toBe(true);

    expect(
      OfflineBundleSchema.safeParse({
        id: "bundle-2",
        name: "Broken Bundle",
        smartPlaylistId: null,
        trackIds: ["track-1"],
        streamProfile: "direct",
        status: "ready",
        totalBytes: 5_000_000,
        cachedTrackIds: ["track-1", "track-999"],
        updatedAt: SAMPLE_TIMESTAMP,
      }).success,
    ).toBe(false);
  });
});

describe("@hum/domain SmartPlaylist & RuleGroup AST boundary", () => {
  it("accepts valid nested SmartPlaylist definitions across all condition field types", () => {
    const validPlaylist = {
      id: "pl-night-ambient",
      name: "Late Night Ambient",
      ruleGroup: {
        combinator: "and",
        conditions: [
          { field: "preference", operator: "equals", value: "liked" },
          { field: "durationSeconds", operator: "gte", value: 180 },
          { field: "year", operator: "gte", value: 1995 },
          { field: "playCount", operator: "lte", value: 50 },
          { field: "addedAt", operator: "after", value: "2025-01-01T00:00:00Z" },
        ],
        groups: [
          {
            combinator: "or",
            conditions: [
              { field: "genre", operator: "contains", value: "ambient" },
              { field: "tag", operator: "includes", value: "late-night" },
              { field: "artist", operator: "starts_with", value: "Brian" },
              { field: "album", operator: "not_contains", value: "Live" },
              { field: "title", operator: "ends_with", value: "Mix" },
            ],
            groups: [],
          },
        ],
      },
      sortOrder: {
        field: "addedAt",
        direction: "desc",
      },
      limit: 100,
      createdAt: SAMPLE_TIMESTAMP,
      updatedAt: SAMPLE_TIMESTAMP,
    };

    const parsed = SmartPlaylistSchema.safeParse(validPlaylist);
    expect(parsed.success).toBe(true);
  });

  it("accepts an empty root RuleGroup with null limit (e.g. Recently Added)", () => {
    const parsed = SmartPlaylistSchema.safeParse({
      id: "pl-recent",
      name: "Recently Added",
      ruleGroup: {
        combinator: "and",
        conditions: [],
        groups: [],
      },
      sortOrder: {
        field: "addedAt",
        direction: "desc",
      },
      limit: null,
      createdAt: SAMPLE_TIMESTAMP,
      updatedAt: SAMPLE_TIMESTAMP,
    });

    expect(parsed.success).toBe(true);
  });

  it("rejects invalid operator/value combinations for condition field types", () => {
    const malformedConditions: readonly unknown[] = [
      { field: "preference", operator: "gt", value: "liked" },
      { field: "preference", operator: "equals", value: "favorite" },
      { field: "durationSeconds", operator: "contains", value: 180 },
      { field: "durationSeconds", operator: "gte", value: "180" },
      { field: "durationSeconds", operator: "gte", value: -5 },
      { field: "artist", operator: "gte", value: "Aphex Twin" },
      { field: "artist", operator: "equals", value: 42 },
      { field: "tag", operator: "includes", value: "Invalid Tag" },
      { field: "addedAt", operator: "equals", value: SAMPLE_TIMESTAMP },
      { field: "addedAt", operator: "after", value: "not-a-date" },
      { field: "playCount", operator: "gte", value: 2.5 },
      { field: "unknownField", operator: "equals", value: "x" },
      { field: "genre", operator: "equals", value: "ambient", extraProp: true },
    ];

    for (const condition of malformedConditions) {
      const result = RuleGroupSchema.safeParse({
        combinator: "and",
        conditions: [condition],
        groups: [],
      });
      expect(
        result.success,
        `expected malformed condition ${JSON.stringify(condition)} to fail`,
      ).toBe(false);
    }
  });

  it("accepts RuleGroup nesting up to depth 5 and rejects depth > 5", () => {
    const maxValidGroup = buildNestedRuleGroup(MAX_RULE_GROUP_DEPTH);
    expect(RuleGroupSchema.safeParse(maxValidGroup).success).toBe(true);

    const tooDeepGroup = buildNestedRuleGroup(MAX_RULE_GROUP_DEPTH + 1);
    const tooDeepResult = RuleGroupSchema.safeParse(tooDeepGroup);
    expect(tooDeepResult.success).toBe(false);
    if (!tooDeepResult.success) {
      expect(
        tooDeepResult.error.issues.some((issue) =>
          issue.message.includes(`exceed ${MAX_RULE_GROUP_DEPTH}`),
        ),
      ).toBe(true);
    }

    // Ensure deeply nested untrusted input fails cleanly without stack overflow.
    const extremeDepthGroup = buildNestedRuleGroup(50);
    expect(RuleGroupSchema.safeParse(extremeDepthGroup).success).toBe(false);
  });

  it("rejects invalid SmartPlaylist limits and unknown properties", () => {
    const base = {
      id: "pl-1",
      name: "Test",
      ruleGroup: { combinator: "and", conditions: [], groups: [] },
      sortOrder: { field: "random", direction: "asc" },
      limit: 50,
      createdAt: SAMPLE_TIMESTAMP,
      updatedAt: SAMPLE_TIMESTAMP,
    };

    expect(SmartPlaylistSchema.safeParse({ ...base, limit: 0 }).success).toBe(false);
    expect(SmartPlaylistSchema.safeParse({ ...base, limit: -10 }).success).toBe(false);
    expect(SmartPlaylistSchema.safeParse({ ...base, limit: 12.5 }).success).toBe(false);
    expect(SmartPlaylistSchema.safeParse({ ...base, limit: 999_999 }).success).toBe(false);
    expect(SmartPlaylistSchema.safeParse({ ...base, unexpected: true }).success).toBe(false);
  });
});

describe("ruleGroupTargetsDisliked", () => {
  it("returns false when no rule explicitly targets preference = disliked", () => {
    const emptyGroup: RuleGroup = {
      combinator: "and",
      conditions: [],
      groups: [],
    };
    expect(ruleGroupTargetsDisliked(emptyGroup)).toBe(false);

    const nonDislikedGroup: RuleGroup = {
      combinator: "and",
      conditions: [
        { field: "preference", operator: "equals", value: "liked" },
        { field: "preference", operator: "not_equals", value: "disliked" },
        { field: "preference", operator: "not_equals", value: "liked" },
      ],
      groups: [
        {
          combinator: "or",
          conditions: [
            { field: "preference", operator: "equals", value: "neutral" },
            { field: "genre", operator: "contains", value: "ambient" },
          ],
          groups: [],
        },
      ],
    };
    expect(ruleGroupTargetsDisliked(nonDislikedGroup)).toBe(false);
  });

  it("returns true when preference = disliked appears at top level or in nested groups", () => {
    const topLevel: RuleGroup = {
      combinator: "and",
      conditions: [{ field: "preference", operator: "equals", value: "disliked" }],
      groups: [],
    };
    expect(ruleGroupTargetsDisliked(topLevel)).toBe(true);

    const deeplyNested = buildNestedRuleGroup(MAX_RULE_GROUP_DEPTH, {
      combinator: "or",
      conditions: [
        { field: "tag", operator: "includes", value: "review" },
        { field: "preference", operator: "equals", value: "disliked" },
      ],
      groups: [],
    });
    expect(ruleGroupTargetsDisliked(deeplyNested)).toBe(true);
  });
});

describe("@hum/domain canonical byte-range parser & enum schemas", () => {
  it("parses valid, unsatisfiable, and invalid RFC 9110 Range headers with safe-integer bounds", () => {
    expect(parseByteRangeHeader("bytes=0-1", 100)).toEqual({
      status: "ok",
      start: 0,
      end: 1,
      contentLength: 2,
    });
    expect(parseByteRangeHeader("bytes=50-", 100)).toEqual({
      status: "ok",
      start: 50,
      end: 99,
      contentLength: 50,
    });
    expect(parseByteRangeHeader("bytes=80-999", 100)).toEqual({
      status: "ok",
      start: 80,
      end: 99,
      contentLength: 20,
    });
    expect(parseByteRangeHeader("bytes=-10", 100)).toEqual({
      status: "ok",
      start: 90,
      end: 99,
      contentLength: 10,
    });
    expect(parseByteRangeHeader("bytes=100-120", 100)).toEqual({ status: "unsatisfiable" });
    expect(parseByteRangeHeader("bytes=50-20", 100)).toEqual({ status: "unsatisfiable" });
    expect(parseByteRangeHeader("bytes=-0", 100)).toEqual({ status: "unsatisfiable" });
    expect(parseByteRangeHeader("bytes=99999999999999999999-", 100)).toEqual({
      status: "unsatisfiable",
    });
    expect(parseByteRangeHeader("bytes=0-1, 2-3", 100)).toEqual({ status: "invalid" });
    expect(parseByteRangeHeader("items=0-5", 100)).toEqual({ status: "invalid" });
    expect(parseByteRangeHeader("bytes=-", 100)).toEqual({ status: "invalid" });
    expect(parseByteRangeHeader("bytes=0-10", 0)).toEqual({ status: "invalid" });
  });

  it("exports canonical OfflineDownloadQualitySchema and RuleConditionFieldSchema", () => {
    expect(OfflineDownloadQualitySchema.options).toEqual(["mobile-compact", "direct"]);
    expect(RuleConditionFieldSchema.options).toContain("preference");
    expect(RuleConditionFieldSchema.options).toContain("addedAt");
  });
});
