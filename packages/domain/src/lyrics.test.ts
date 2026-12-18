import { describe, expect, it } from "vitest";
import {
  LyricsSchema,
  computeLyricWordProgress,
  findActiveLyricLineIndex,
  parseLrc,
} from "./index.js";

describe("@hum/domain parseLrc", () => {
  it("parses standard line-synced LRC with metadata tags, fractional precisions, and BOM/CRLF", () => {
    const raw = [
      "\uFEFF[ti:Midnight Drift]",
      "[ar:Ambient Artist]",
      "[al:Night Sessions]",
      "[00:05.5]First line deciseconds",
      "[00:12.34]Second line centiseconds",
      "[00:20.125]Third line milliseconds",
      "[00:30]Fourth line whole seconds",
      "[01:02:50]Fifth line colon centiseconds",
    ].join("\r\n");

    const parsed = parseLrc(raw);
    expect(parsed.hasWordTimings).toBe(false);
    expect(parsed.lines).toEqual([
      {
        startTimeMs: 5500,
        endTimeMs: 12340,
        text: "First line deciseconds",
        words: null,
      },
      {
        startTimeMs: 12340,
        endTimeMs: 20125,
        text: "Second line centiseconds",
        words: null,
      },
      {
        startTimeMs: 20125,
        endTimeMs: 30000,
        text: "Third line milliseconds",
        words: null,
      },
      {
        startTimeMs: 30000,
        endTimeMs: 62500,
        text: "Fourth line whole seconds",
        words: null,
      },
      {
        startTimeMs: 62500,
        endTimeMs: null,
        text: "Fifth line colon centiseconds",
        words: null,
      },
    ]);
    expect(parsed.plainText).toBe(
      [
        "First line deciseconds",
        "Second line centiseconds",
        "Third line milliseconds",
        "Fourth line whole seconds",
        "Fifth line colon centiseconds",
      ].join("\n"),
    );
  });

  it("expands multi-timestamp lines and sorts all entries chronologically", () => {
    const raw = [
      "[00:30.00]Verse one",
      "[00:10.00][01:00.50]Repeated chorus",
      "[00:45.00]Bridge",
    ].join("\n");

    const parsed = parseLrc(raw);
    expect(parsed.lines.map((line) => ({ start: line.startTimeMs, text: line.text }))).toEqual([
      { start: 10000, text: "Repeated chorus" },
      { start: 30000, text: "Verse one" },
      { start: 45000, text: "Bridge" },
      { start: 60500, text: "Repeated chorus" },
    ]);
    expect(parsed.lines[0]?.endTimeMs).toBe(30000);
    expect(parsed.lines[3]?.endTimeMs).toBeNull();
  });

  it("applies global [offset:ms] tags and respects empty instrumental break timestamps", () => {
    const raw = [
      "[offset:500]",
      "[00:00.20]Clamped at zero",
      "[00:10.50]Vocal phrase",
      "[00:15.50]",
      "[00:30.50]After instrumental",
    ].join("\n");

    const parsed = parseLrc(raw);
    expect(parsed.lines).toEqual([
      { startTimeMs: 0, endTimeMs: 10000, text: "Clamped at zero", words: null },
      { startTimeMs: 10000, endTimeMs: 15000, text: "Vocal phrase", words: null },
      { startTimeMs: 30000, endTimeMs: null, text: "After instrumental", words: null },
    ]);

    expect(findActiveLyricLineIndex(parsed.lines, 12000)).toBe(1);
    // Inside the instrumental break (15s .. 30s)
    expect(findActiveLyricLineIndex(parsed.lines, 20000)).toBe(-1);
    expect(findActiveLyricLineIndex(parsed.lines, 30000)).toBe(2);
  });

  it("parses enhanced word-by-word LRC with spaces, syllables, leading text, and trailing end tags", () => {
    const raw = [
      "[00:10.00] <00:10.00>Hello <00:10.50>world <00:11.20>",
      "[00:14.00]Start <00:14.40>Hel<00:14.70>lo <00:15.10>again",
      "[00:18.00]Plain synced line",
    ].join("\n");

    const parsed = parseLrc(raw);
    expect(parsed.hasWordTimings).toBe(true);
    expect(parsed.lines).toHaveLength(3);

    expect(parsed.lines[0]).toEqual({
      startTimeMs: 10000,
      endTimeMs: 11200,
      text: "Hello world",
      words: [
        { startTimeMs: 10000, endTimeMs: 10500, text: "Hello " },
        { startTimeMs: 10500, endTimeMs: 11200, text: "world" },
      ],
    });

    expect(parsed.lines[1]).toEqual({
      startTimeMs: 14000,
      endTimeMs: 18000,
      text: "Start Hello again",
      words: [
        { startTimeMs: 14000, endTimeMs: 14400, text: "Start " },
        { startTimeMs: 14400, endTimeMs: 14700, text: "Hel" },
        { startTimeMs: 14700, endTimeMs: 15100, text: "lo " },
        { startTimeMs: 15100, endTimeMs: 18000, text: "again" },
      ],
    });

    expect(parsed.lines[2]).toEqual({
      startTimeMs: 18000,
      endTimeMs: null,
      text: "Plain synced line",
      words: null,
    });
  });

  it("shifts word timestamps cleanly when an enhanced line has multiple leading timestamps", () => {
    const raw = "[00:10.00][00:30.00] <00:10.00>Shine <00:10.50>on <00:11.00>";
    const parsed = parseLrc(raw);
    expect(parsed.lines).toHaveLength(2);
    expect(parsed.lines[1]?.startTimeMs).toBe(30000);
    expect(parsed.lines[1]?.endTimeMs).toBe(31000);
    expect(parsed.lines[1]?.words).toEqual([
      { startTimeMs: 30000, endTimeMs: 30500, text: "Shine " },
      { startTimeMs: 30500, endTimeMs: 31000, text: "on" },
    ]);
  });

  it("safely ignores malformed timestamps, unclosed brackets, and plain text without throwing", () => {
    const malformed = [
      "",
      "   ",
      "Just plain lyrics without timestamps",
      "[00:60.00]Invalid 60 seconds",
      "[99:99.99]Invalid 99 seconds",
      "[ab:cd.ef]Not numbers",
      "[00:10.00Missing closing bracket",
      "[]Empty bracket",
      "[00:05.00]Valid line with <00:99.00>bad inline tag",
    ].join("\n");

    const parsed = parseLrc(malformed);
    expect(parsed.hasWordTimings).toBe(false);
    expect(parsed.lines).toHaveLength(1);
    expect(parsed.lines[0]?.startTimeMs).toBe(5000);
    expect(parsed.lines[0]?.text).toBe("Valid line with <00:99.00>bad inline tag");
  });
});

describe("@hum/domain LyricsSchema & timing helpers", () => {
  it("validates found and not_found discriminated union states and rejects illegal combinations", () => {
    const found = LyricsSchema.parse({
      trackId: "trk-1",
      status: "found",
      source: "sidecar",
      plainLyrics: "Hello world",
      syncedLrc: "[00:01.00]Hello world",
      syncedLines: [{ startTimeMs: 1000, endTimeMs: null, text: "Hello world", words: null }],
      hasWordTimings: false,
      fetchedAt: "2026-12-18T00:00:00.000Z",
    });
    expect(found.status).toBe("found");

    const notFound = LyricsSchema.parse({
      trackId: "trk-2",
      status: "not_found",
      source: null,
      plainLyrics: null,
      syncedLrc: null,
      syncedLines: [],
      hasWordTimings: false,
      fetchedAt: "2026-12-18T00:00:00.000Z",
    });
    expect(notFound.status).toBe("not_found");

    // Reject found lyrics with neither plainLyrics nor syncedLrc
    expect(
      LyricsSchema.safeParse({
        trackId: "trk-3",
        status: "found",
        source: "lrclib",
        plainLyrics: null,
        syncedLrc: null,
        syncedLines: [],
        hasWordTimings: false,
        fetchedAt: "2026-12-18T00:00:00.000Z",
      }).success,
    ).toBe(false);

    // Reject not_found with non-null source
    expect(
      LyricsSchema.safeParse({
        trackId: "trk-4",
        status: "not_found",
        source: "lrclib",
        plainLyrics: null,
        syncedLrc: null,
        syncedLines: [],
        hasWordTimings: false,
        fetchedAt: "2026-12-18T00:00:00.000Z",
      }).success,
    ).toBe(false);
  });

  it("finds active lyric line and computes clamped word progress", () => {
    const parsed = parseLrc("[00:05.00]Line one\n[00:10.00]Line two");
    expect(findActiveLyricLineIndex(parsed.lines, -100)).toBe(-1);
    expect(findActiveLyricLineIndex(parsed.lines, Number.NaN)).toBe(-1);
    expect(findActiveLyricLineIndex(parsed.lines, 4999)).toBe(-1);
    expect(findActiveLyricLineIndex(parsed.lines, 5000)).toBe(0);
    expect(findActiveLyricLineIndex(parsed.lines, 9999)).toBe(0);
    expect(findActiveLyricLineIndex(parsed.lines, 10000)).toBe(1);
    expect(findActiveLyricLineIndex(parsed.lines, 999999)).toBe(1);

    const word = { startTimeMs: 1000, endTimeMs: 2000, text: "Hello " };
    expect(computeLyricWordProgress(word, 500)).toBe(0);
    expect(computeLyricWordProgress(word, 1000)).toBe(0);
    expect(computeLyricWordProgress(word, 1500)).toBe(0.5);
    expect(computeLyricWordProgress(word, 2000)).toBe(1);
    expect(computeLyricWordProgress(word, 3000)).toBe(1);
    expect(
      computeLyricWordProgress({ startTimeMs: 1000, endTimeMs: null, text: "End" }, 1000),
    ).toBe(1);
  });
});
