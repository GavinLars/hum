import { describe, expect, it } from "vitest";
import {
  LyricsSchema,
  SaveTrackLyricsInputSchema,
  cleanTitleForLyricsLookup,
  computeLyricWordProgress,
  findActiveLyricLineIndex,
  isAcceptableLrclibAutoMatch,
  parseLrc,
  rankLrclibCandidates,
  synthesizeLineWordTimings,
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

  it("round-trips forced-aligned enhanced LRC format with preserved anchors and monotonic word timings", () => {
    const enhancedFromAligner = [
      "[ar:AC/DC]",
      "[00:10.00] <00:10.12>Back <00:10.48>in <00:10.75>black<00:11.40>",
      "[00:13.50] <00:13.60>I <00:13.80>hit <00:14.12>the <00:14.35>sack<00:15.00>",
    ].join("\n");

    const parsed = parseLrc(enhancedFromAligner);
    expect(parsed.hasWordTimings).toBe(true);
    expect(parsed.lines).toHaveLength(2);
    expect(parsed.lines[0]).toEqual({
      startTimeMs: 10000,
      endTimeMs: 11400,
      text: "Back in black",
      words: [
        { startTimeMs: 10120, endTimeMs: 10480, text: "Back " },
        { startTimeMs: 10480, endTimeMs: 10750, text: "in " },
        { startTimeMs: 10750, endTimeMs: 11400, text: "black" },
      ],
    });
    expect(parsed.lines[1]).toEqual({
      startTimeMs: 13500,
      endTimeMs: 15000,
      text: "I hit the sack",
      words: [
        { startTimeMs: 13600, endTimeMs: 13800, text: "I " },
        { startTimeMs: 13800, endTimeMs: 14120, text: "hit " },
        { startTimeMs: 14120, endTimeMs: 14350, text: "the " },
        { startTimeMs: 14350, endTimeMs: 15000, text: "sack" },
      ],
    });

    // Verify monotonic line and word timestamps across the entire parsed output.
    let prevLineStart = -1;
    for (const line of parsed.lines) {
      expect(line.startTimeMs).toBeGreaterThanOrEqual(prevLineStart);
      prevLineStart = line.startTimeMs;
      let prevWordStart = line.startTimeMs;
      for (const word of line.words ?? []) {
        expect(word.startTimeMs).toBeGreaterThanOrEqual(prevWordStart);
        if (word.endTimeMs !== null) {
          expect(word.endTimeMs).toBeGreaterThanOrEqual(word.startTimeMs);
        }
        prevWordStart = word.startTimeMs;
      }
    }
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

  it("accepts manual source in LyricsSchema and validates SaveTrackLyricsInputSchema", () => {
    const manual = LyricsSchema.parse({
      trackId: "trk-manual",
      status: "found",
      source: "manual",
      plainLyrics: "Edited lyrics",
      syncedLrc: "[00:02.00]Edited lyrics",
      syncedLines: [{ startTimeMs: 2000, endTimeMs: null, text: "Edited lyrics", words: null }],
      hasWordTimings: false,
      fetchedAt: "2026-12-20T00:00:00.000Z",
    });
    expect(manual.status).toBe("found");

    expect(
      SaveTrackLyricsInputSchema.safeParse({
        syncedLrc: "[00:01.00]Hello",
        plainLyrics: null,
        source: "manual",
      }).success,
    ).toBe(true);
    expect(
      SaveTrackLyricsInputSchema.safeParse({ plainLyrics: "   ", syncedLrc: null }).success,
    ).toBe(false);
  });
});

describe("@hum/domain synthesizeLineWordTimings", () => {
  it("keeps native enhanced word timings untouched as first priority", () => {
    const parsed = parseLrc("[00:10.00] <00:10.00>Hello <00:10.50>world <00:11.20>");
    const line = parsed.lines[0];
    if (!line) {
      throw new Error("Expected parsed line");
    }
    const result = synthesizeLineWordTimings(line, 15000);
    expect(result).toBe(line.words);
  });

  it("preserves exact line text, monotonic boundaries, and syllable/punctuation weighting", () => {
    const line = {
      startTimeMs: 10000,
      endTimeMs: 14000,
      text: "I extraordinarily, remember it!",
      words: null,
    };

    const words = synthesizeLineWordTimings(line);
    expect(words.map((w) => w.text).join("")).toBe(line.text);
    expect(words.length).toBe(4);
    expect(words[0]?.startTimeMs).toBe(10000);
    // Finishes before the trailing breath pause (<= 82% of the 4s inter-line gap).
    const lastEndMs = words[words.length - 1]?.endTimeMs ?? 0;
    expect(lastEndMs).toBeGreaterThan(12000);
    expect(lastEndMs).toBeLessThanOrEqual(13280);

    for (let i = 0; i < words.length; i += 1) {
      const current = words[i];
      if (!current || current.endTimeMs === null) {
        throw new Error("Expected synthesized word with endTimeMs");
      }
      expect(current.endTimeMs).toBeGreaterThanOrEqual(current.startTimeMs);
      const next = words[i + 1];
      if (next) {
        expect(next.startTimeMs).toBe(current.endTimeMs);
      }
    }

    const shortWordDuration = (words[0]?.endTimeMs ?? 0) - (words[0]?.startTimeMs ?? 0);
    const longPunctuatedDuration = (words[1]?.endTimeMs ?? 0) - (words[1]?.startTimeMs ?? 0);
    expect(longPunctuatedDuration).toBeGreaterThan(shortWordDuration * 2);
  });

  it("finishes short lines followed by an 8-second gap within natural vocal pacing", () => {
    const line = {
      startTimeMs: 12000,
      endTimeMs: 20000, // 8-second gap before next line
      text: "Hold on tight",
      words: null,
    };

    const words = synthesizeLineWordTimings(line);
    expect(words.map((w) => w.text).join("")).toBe(line.text);
    expect(words[0]?.startTimeMs).toBe(12000);
    const lastEnd = words[words.length - 1]?.endTimeMs ?? 0;
    expect(lastEnd - line.startTimeMs).toBeGreaterThanOrEqual(900);
    expect(lastEnd - line.startTimeMs).toBeLessThan(2500);
  });

  it("caps long instrumental gaps so words never stretch across 30 seconds of silence", () => {
    const line = {
      startTimeMs: 20000,
      endTimeMs: 55000, // 35-second gap before next line
      text: "Hold on tight",
      words: null,
    };

    const words = synthesizeLineWordTimings(line);
    expect(words.map((w) => w.text).join("")).toBe(line.text);
    expect(words[0]?.startTimeMs).toBe(20000);
    const lastEnd = words[words.length - 1]?.endTimeMs ?? 0;
    expect(lastEnd).toBeGreaterThan(21000);
    expect(lastEnd).toBeLessThan(23000);
  });

  it("synthesizes a sensible natural duration for the final line with null endTimeMs", () => {
    const line = {
      startTimeMs: 180000,
      endTimeMs: null,
      text: "Fade into the night",
      words: null,
    };

    const words = synthesizeLineWordTimings(line, null);
    expect(words.map((w) => w.text).join("")).toBe(line.text);
    expect(words[0]?.startTimeMs).toBe(180000);
    const lastEnd = words[words.length - 1]?.endTimeMs ?? 0;
    expect(lastEnd).toBeGreaterThan(181500);
    expect(lastEnd).toBeLessThanOrEqual(187500);
  });
});

describe("@hum/domain rankLrclibCandidates", () => {
  it("prefers matching duration, album, and artist over mismatched radio edits, live, or remix versions", () => {
    const target = {
      title: "Midnight Drift",
      artist: "Neon Echo",
      album: "Night Sessions",
      durationSeconds: 215,
    };

    const ranked = rankLrclibCandidates(target, [
      {
        id: 1,
        trackName: "Midnight Drift (Radio Edit)",
        artistName: "Neon Echo",
        albumName: "Midnight Drift - Single",
        duration: 182, // 33s off
        syncedLyrics: "[00:05.00]Radio edit line",
      },
      {
        id: 2,
        trackName: "Midnight Drift (Live at Red Rocks)",
        artistName: "Neon Echo",
        albumName: "Live Sessions",
        duration: 216,
        syncedLyrics: "[00:05.00]Live line",
      },
      {
        id: 3,
        trackName: "Midnight Drift",
        artistName: "Neon Echo",
        albumName: "Night Sessions",
        duration: 214, // 1s off
        syncedLyrics: "[00:05.00]Exact studio album line",
      },
      {
        id: 4,
        trackName: "Midnight Drift (Club Remix)",
        artistName: "DJ Someone",
        albumName: "Remixes",
        duration: 215,
        syncedLyrics: "[00:05.00]Remix line",
      },
      {
        id: 5,
        trackName: "Midnight Drift",
        artistName: "Neon Echo",
        albumName: "Night Sessions",
        duration: 215,
        instrumental: true,
        plainLyrics: null,
        syncedLyrics: null,
      },
    ]);

    expect(ranked[0]?.id).toBe("3");
    expect(ranked[1]?.id).toBe("2");
    expect(ranked.map((c) => c.id)).toHaveLength(4);
    expect(ranked[0]?.hasSyncedLyrics).toBe(true);
    expect(ranked[0]?.preview).toBe("Exact studio album line");
    const best = ranked[0];
    const remix = ranked.find((c) => c.id === "4");
    const radioEdit = ranked.find((c) => c.id === "1");
    if (!best || !remix || !radioEdit) {
      throw new Error("Expected ranked candidates");
    }
    expect(isAcceptableLrclibAutoMatch(best, target)).toBe(true);
    expect(isAcceptableLrclibAutoMatch(remix, target)).toBe(false);
    expect(isAcceptableLrclibAutoMatch(radioEdit, target)).toBe(false);
  });

  it("prefers synced lyrics over plain lyrics when metadata and duration are close", () => {
    const target = {
      title: "City Lights",
      artist: "Solaris",
      album: "Horizons",
      durationSeconds: 200,
    };

    const ranked = rankLrclibCandidates(target, [
      {
        id: 10,
        trackName: "City Lights",
        artistName: "Solaris",
        albumName: "Horizons",
        duration: 200,
        plainLyrics: "Plain city lights",
        syncedLyrics: null,
      },
      {
        id: 11,
        trackName: "City Lights",
        artistName: "Solaris",
        albumName: "Horizons",
        duration: 201,
        plainLyrics: "Synced city lights",
        syncedLyrics: "[00:04.00]Synced city lights",
      },
    ]);

    expect(ranked[0]?.id).toBe("11");
    expect(ranked[0]?.hasSyncedLyrics).toBe(true);
    expect(ranked[1]?.id).toBe("10");
    expect(ranked[1]?.hasSyncedLyrics).toBe(false);
  });

  it("strips parenthetical editions and remaster tags in cleanTitleForLyricsLookup", () => {
    expect(cleanTitleForLyricsLookup("Dreams (2004 Remaster)")).toBe("Dreams");
    expect(cleanTitleForLyricsLookup("Starlight - Radio Edit")).toBe("Starlight");
    expect(cleanTitleForLyricsLookup("Afterglow feat. Guest Artist")).toBe("Afterglow");
  });
});
