import { z } from "zod";

const IsoDateTimeSchema = z.iso.datetime({ offset: true });
const NonEmptyStringSchema = z.string().trim().min(1);

/**
 * Resolution status for cached Track Lyrics in SQLite and API responses.
 */
export const LyricsStatusSchema = z.enum(["found", "not_found"]);
export type LyricsStatus = z.infer<typeof LyricsStatusSchema>;

/**
 * Origin of resolved Track Lyrics (all read-only; never mutates audio files on disk).
 */
export const LyricsSourceSchema = z.enum(["embedded", "sidecar", "lrclib", "manual"]);
export type LyricsSource = z.infer<typeof LyricsSourceSchema>;

export const MAX_LYRICS_TEXT_BYTES = 512 * 1024;

export const SaveTrackLyricsSourceSchema = z.enum(["manual", "lrclib"]);
export type SaveTrackLyricsSource = z.infer<typeof SaveTrackLyricsSourceSchema>;

export const SaveTrackLyricsInputSchema = z
  .strictObject({
    plainLyrics: z.string().nullable().optional(),
    syncedLrc: z.string().nullable().optional(),
    source: SaveTrackLyricsSourceSchema.optional(),
  })
  .refine(
    (value) =>
      (typeof value.plainLyrics === "string" && value.plainLyrics.trim().length > 0) ||
      (typeof value.syncedLrc === "string" && value.syncedLrc.trim().length > 0),
    "Lyrics update must provide non-empty plainLyrics or syncedLrc",
  );

export type SaveTrackLyricsInput = z.infer<typeof SaveTrackLyricsInputSchema>;

/**
 * Single word or syllable segment within an enhanced word-by-word LRC line.
 */
export interface SyncedLyricWord {
  readonly startTimeMs: number;
  readonly endTimeMs: number | null;
  readonly text: string;
}

export const SyncedLyricWordSchema: z.ZodType<SyncedLyricWord> = z.strictObject({
  startTimeMs: z.int().nonnegative(),
  endTimeMs: z.int().nonnegative().nullable(),
  text: z.string(),
});

/**
 * Single time-synced lyric line parsed from standard or enhanced LRC.
 */
export interface SyncedLyricLine {
  readonly startTimeMs: number;
  readonly endTimeMs: number | null;
  readonly text: string;
  readonly words: readonly SyncedLyricWord[] | null;
}

export const SyncedLyricLineSchema: z.ZodType<SyncedLyricLine> = z.strictObject({
  startTimeMs: z.int().nonnegative(),
  endTimeMs: z.int().nonnegative().nullable(),
  text: z.string(),
  words: z.array(SyncedLyricWordSchema).nullable(),
});

/**
 * Plain or time-synced Lyrics cached for a Track.
 * Modeled as a discriminated union on `status` so illegal states are unrepresentable.
 */
export type Lyrics =
  | {
      readonly trackId: string;
      readonly status: "found";
      readonly source: LyricsSource;
      readonly plainLyrics: string | null;
      readonly syncedLrc: string | null;
      readonly syncedLines: readonly SyncedLyricLine[];
      readonly hasWordTimings: boolean;
      readonly fetchedAt: string;
    }
  | {
      readonly trackId: string;
      readonly status: "not_found";
      readonly source: null;
      readonly plainLyrics: null;
      readonly syncedLrc: null;
      readonly syncedLines: readonly SyncedLyricLine[];
      readonly hasWordTimings: false;
      readonly fetchedAt: string;
    };

export const LyricsSchema: z.ZodType<Lyrics> = z
  .discriminatedUnion("status", [
    z.strictObject({
      trackId: NonEmptyStringSchema,
      status: z.literal("found"),
      source: LyricsSourceSchema,
      plainLyrics: z.string().nullable(),
      syncedLrc: z.string().nullable(),
      syncedLines: z.array(SyncedLyricLineSchema),
      hasWordTimings: z.boolean(),
      fetchedAt: IsoDateTimeSchema,
    }),
    z.strictObject({
      trackId: NonEmptyStringSchema,
      status: z.literal("not_found"),
      source: z.null(),
      plainLyrics: z.null(),
      syncedLrc: z.null(),
      syncedLines: z.array(SyncedLyricLineSchema).max(0),
      hasWordTimings: z.literal(false),
      fetchedAt: IsoDateTimeSchema,
    }),
  ])
  .refine(
    (value) =>
      value.status === "not_found" || value.plainLyrics !== null || value.syncedLrc !== null,
    "Found Lyrics must contain plainLyrics or syncedLrc",
  );

export interface ParsedLrcResult {
  readonly lines: readonly SyncedLyricLine[];
  readonly hasWordTimings: boolean;
  readonly plainText: string;
}

const LINE_TIMESTAMP_PREFIX_RE = /^\[\s*(\d{1,4}):(\d{2})(?:[.:](\d{1,3}))?\s*\]/;
const OFFSET_TAG_RE = /^\[\s*offset\s*:\s*([+-]?\d+)\s*\]$/i;
const WORD_TIMESTAMP_TAG_RE = /<(\d{1,4}):(\d{2})(?:[.:](\d{1,3}))?>/g;

function parseTimestampToMs(
  minutesRaw: string,
  secondsRaw: string,
  fractionRaw: string | undefined,
): number | null {
  const minutes = Number.parseInt(minutesRaw, 10);
  const seconds = Number.parseInt(secondsRaw, 10);
  if (!Number.isSafeInteger(minutes) || minutes < 0) {
    return null;
  }
  if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds >= 60) {
    return null;
  }

  let fractionMs = 0;
  if (fractionRaw !== undefined && fractionRaw.length > 0) {
    const parsedFrac = Number.parseInt(fractionRaw, 10);
    if (!Number.isSafeInteger(parsedFrac) || parsedFrac < 0) {
      return null;
    }
    if (fractionRaw.length === 1) {
      fractionMs = parsedFrac * 100;
    } else if (fractionRaw.length === 2) {
      fractionMs = parsedFrac * 10;
    } else {
      fractionMs = parsedFrac;
    }
  }

  return (minutes * 60 + seconds) * 1000 + fractionMs;
}

interface RawParsedEntry {
  readonly startTimeMs: number;
  readonly explicitEndTimeMs: number | null;
  readonly text: string;
  readonly words: readonly SyncedLyricWord[] | null;
  readonly isBreak: boolean;
  readonly order: number;
}

interface EnhancedWordParseResult {
  readonly text: string;
  readonly words: readonly SyncedLyricWord[] | null;
  readonly explicitEndTimeMs: number | null;
}

function parseEnhancedLineBody(
  body: string,
  lineStartTimeMs: number,
  offsetMs: number,
): EnhancedWordParseResult {
  const matches: Array<{
    readonly index: number;
    readonly length: number;
    readonly timeMs: number;
  }> = [];

  WORD_TIMESTAMP_TAG_RE.lastIndex = 0;
  let match = WORD_TIMESTAMP_TAG_RE.exec(body);
  while (match !== null) {
    const minutesRaw = match[1];
    const secondsRaw = match[2];
    const fractionRaw = match[3];
    if (minutesRaw !== undefined && secondsRaw !== undefined) {
      const parsedMs = parseTimestampToMs(minutesRaw, secondsRaw, fractionRaw);
      if (parsedMs !== null) {
        matches.push({
          index: match.index,
          length: match[0].length,
          timeMs: Math.max(0, parsedMs - offsetMs),
        });
      }
    }
    match = WORD_TIMESTAMP_TAG_RE.exec(body);
  }

  if (matches.length === 0) {
    return {
      text: body.trim(),
      words: null,
      explicitEndTimeMs: null,
    };
  }

  const rawTokens: Array<{ readonly startTimeMs: number; text: string }> = [];
  const firstMatch = matches[0];
  if (firstMatch && firstMatch.index > 0) {
    const leadingText = body.slice(0, firstMatch.index);
    if (leadingText.trim().length > 0) {
      rawTokens.push({
        startTimeMs: lineStartTimeMs,
        text: leadingText.replace(/^\s+/, ""),
      });
    }
  }

  let explicitEndTimeMs: number | null = null;

  for (let i = 0; i < matches.length; i += 1) {
    const current = matches[i];
    if (!current) {
      continue;
    }
    const next = matches[i + 1];
    const segmentStart = current.index + current.length;
    const segmentEnd = next ? next.index : body.length;
    const rawSegment = body.slice(segmentStart, segmentEnd);

    if (rawSegment.trim().length === 0) {
      // A trailing timestamp with no following text marks the end of the previous word/line.
      if (i === matches.length - 1 && rawTokens.length > 0) {
        explicitEndTimeMs = current.timeMs;
      }
      continue;
    }

    rawTokens.push({
      startTimeMs: current.timeMs,
      text: rawSegment,
    });
  }

  if (rawTokens.length === 0) {
    return {
      text: "",
      words: null,
      explicitEndTimeMs,
    };
  }

  // Normalize boundary whitespace while preserving inter-word spaces and intra-word syllables.
  const normalizedWords: SyncedLyricWord[] = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    const token = rawTokens[i];
    if (!token) {
      continue;
    }
    let text = token.text;
    if (i === 0) {
      text = text.replace(/^\s+/, "");
    }
    if (i === rawTokens.length - 1) {
      text = text.replace(/\s+$/, "");
    }
    const prev = normalizedWords[normalizedWords.length - 1];
    if (prev && /\s$/.test(prev.text) && /^\s/.test(text)) {
      text = text.replace(/^\s+/, "");
    }
    if (text.length === 0) {
      continue;
    }

    const nextToken = rawTokens[i + 1];
    const candidateEnd =
      nextToken !== undefined
        ? nextToken.startTimeMs
        : explicitEndTimeMs !== null
          ? explicitEndTimeMs
          : null;
    const endTimeMs =
      candidateEnd !== null && candidateEnd >= token.startTimeMs ? candidateEnd : null;

    normalizedWords.push({
      startTimeMs: token.startTimeMs,
      endTimeMs,
      text,
    });
  }

  if (normalizedWords.length === 0) {
    return {
      text: "",
      words: null,
      explicitEndTimeMs,
    };
  }

  const joinedText = normalizedWords
    .map((word) => word.text)
    .join("")
    .trim();

  return {
    text: joinedText,
    words: normalizedWords,
    explicitEndTimeMs,
  };
}

function shiftWordsByDelta(
  words: readonly SyncedLyricWord[],
  deltaMs: number,
): readonly SyncedLyricWord[] {
  if (deltaMs === 0) {
    return words;
  }
  return words.map((word) => ({
    startTimeMs: Math.max(0, word.startTimeMs + deltaMs),
    endTimeMs: word.endTimeMs !== null ? Math.max(0, word.endTimeMs + deltaMs) : null,
    text: word.text,
  }));
}

/**
 * Pure parser for standard line-synced LRC (`[mm:ss.xx] line`), multi-timestamp lines
 * (`[mm:ss.xx][mm:ss.xx] line`), and enhanced word-by-word LRC (`[mm:ss.xx] <mm:ss.xx> word`).
 * Malformed lines and unrecognized metadata tags are safely ignored without throwing.
 */
export function parseLrc(rawInput: string): ParsedLrcResult {
  const cleaned = rawInput.replace(/^\uFEFF/, "");
  if (cleaned.trim().length === 0) {
    return { lines: [], hasWordTimings: false, plainText: "" };
  }

  const rawLines = cleaned.split(/\r?\n/);

  // First pass: extract optional global [offset:ms] tag.
  let offsetMs = 0;
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    const offsetMatch = OFFSET_TAG_RE.exec(trimmed);
    const rawOffset = offsetMatch?.[1];
    if (rawOffset !== undefined) {
      const parsed = Number.parseInt(rawOffset, 10);
      if (Number.isSafeInteger(parsed)) {
        offsetMs = parsed;
      }
    }
  }

  const entries: RawParsedEntry[] = [];
  let orderCounter = 0;

  for (const rawLine of rawLines) {
    let cursor = rawLine.trimStart();
    if (!cursor.startsWith("[")) {
      continue;
    }

    const timestamps: number[] = [];
    let consumedAnyPrefix = false;

    while (cursor.startsWith("[")) {
      const match = LINE_TIMESTAMP_PREFIX_RE.exec(cursor);
      if (!match) {
        break;
      }
      consumedAnyPrefix = true;
      cursor = cursor.slice(match[0].length);
      const minutesRaw = match[1];
      const secondsRaw = match[2];
      const fractionRaw = match[3];
      if (minutesRaw !== undefined && secondsRaw !== undefined) {
        const ms = parseTimestampToMs(minutesRaw, secondsRaw, fractionRaw);
        if (ms !== null) {
          timestamps.push(Math.max(0, ms - offsetMs));
        }
      }
    }

    if (!consumedAnyPrefix || timestamps.length === 0) {
      continue;
    }

    const firstTimestamp = timestamps[0];
    if (firstTimestamp === undefined) {
      continue;
    }

    const parsedBody = parseEnhancedLineBody(cursor, firstTimestamp, offsetMs);
    const isBreak = parsedBody.text.length === 0;

    for (const startTimeMs of timestamps) {
      const deltaMs = startTimeMs - firstTimestamp;
      const shiftedWords = parsedBody.words ? shiftWordsByDelta(parsedBody.words, deltaMs) : null;
      const shiftedExplicitEnd =
        parsedBody.explicitEndTimeMs !== null
          ? Math.max(startTimeMs, parsedBody.explicitEndTimeMs + deltaMs)
          : null;

      entries.push({
        startTimeMs,
        explicitEndTimeMs: shiftedExplicitEnd,
        text: parsedBody.text,
        words: shiftedWords,
        isBreak,
        order: orderCounter,
      });
      orderCounter += 1;
    }
  }

  if (entries.length === 0) {
    return { lines: [], hasWordTimings: false, plainText: "" };
  }

  entries.sort((a, b) => {
    if (a.startTimeMs !== b.startTimeMs) {
      return a.startTimeMs - b.startTimeMs;
    }
    return a.order - b.order;
  });

  const finalizedLines: SyncedLyricLine[] = [];
  let hasWordTimings = false;

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry || entry.isBreak) {
      continue;
    }

    const nextEntry = entries[i + 1];
    let endTimeMs = entry.explicitEndTimeMs;
    if (
      endTimeMs === null &&
      nextEntry !== undefined &&
      nextEntry.startTimeMs >= entry.startTimeMs
    ) {
      endTimeMs = nextEntry.startTimeMs;
    }

    let words = entry.words;
    if (words && words.length > 0) {
      hasWordTimings = true;
      const lastIndex = words.length - 1;
      const lastWord = words[lastIndex];
      if (
        lastWord &&
        lastWord.endTimeMs === null &&
        endTimeMs !== null &&
        endTimeMs >= lastWord.startTimeMs
      ) {
        words = [
          ...words.slice(0, lastIndex),
          {
            ...lastWord,
            endTimeMs,
          },
        ];
      }
    }

    finalizedLines.push({
      startTimeMs: entry.startTimeMs,
      endTimeMs,
      text: entry.text,
      words,
    });
  }

  const plainText = finalizedLines.map((line) => line.text).join("\n");

  return {
    lines: finalizedLines,
    hasWordTimings,
    plainText,
  };
}

/**
 * Returns the index of the active lyric line for `currentTimeMs`, or `-1` when playback is
 * before the first line or inside an explicit instrumental gap between lines.
 */
export function findActiveLyricLineIndex(
  lines: readonly SyncedLyricLine[],
  currentTimeMs: number,
): number {
  if (lines.length === 0 || !Number.isFinite(currentTimeMs) || currentTimeMs < 0) {
    return -1;
  }

  let low = 0;
  let high = lines.length - 1;
  let candidate = -1;

  while (low <= high) {
    const mid = (low + high) >>> 1;
    const line = lines[mid];
    if (!line) {
      break;
    }
    if (line.startTimeMs <= currentTimeMs) {
      candidate = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  if (candidate === -1) {
    return -1;
  }

  const activeLine = lines[candidate];
  if (!activeLine) {
    return -1;
  }

  if (activeLine.endTimeMs !== null && currentTimeMs >= activeLine.endTimeMs) {
    return -1;
  }

  return candidate;
}

/**
 * Computes clamped `[0, 1]` highlight progress for a single enhanced `SyncedLyricWord`.
 */
export function computeLyricWordProgress(word: SyncedLyricWord, currentTimeMs: number): number {
  if (!Number.isFinite(currentTimeMs) || currentTimeMs < word.startTimeMs) {
    return 0;
  }
  if (word.endTimeMs === null || word.endTimeMs <= word.startTimeMs) {
    return 1;
  }
  if (currentTimeMs >= word.endTimeMs) {
    return 1;
  }
  return (currentTimeMs - word.startTimeMs) / (word.endTimeMs - word.startTimeMs);
}

const WORD_TOKEN_RE = /\S+\s*/g;
const LATIN_WORD_RE = /[a-zA-Z]/;
const VOWEL_GROUP_RE = /[aeiouy]+/gi;
const SILENT_TRAILING_E_RE = /[^aeiouy]e$/i;
const TRAILING_MINOR_PAUSE_RE = /[,;:]\s*$/;
const TRAILING_MAJOR_PAUSE_RE = /[.!?…—–-]\s*$/;
const CLEAN_CHAR_RE = /[^\p{L}\p{N}]/gu;

function estimateWordSpokenWeight(token: string): number {
  const trimmed = token.trim();
  const clean = trimmed.replace(CLEAN_CHAR_RE, "");
  if (clean.length === 0) {
    return 0.6;
  }

  let baseWeight: number;
  if (LATIN_WORD_RE.test(clean)) {
    const vowelMatches = clean.match(VOWEL_GROUP_RE);
    let syllables = vowelMatches ? vowelMatches.length : 1;
    if (syllables > 1 && SILENT_TRAILING_E_RE.test(clean) && !clean.toLowerCase().endsWith("le")) {
      syllables -= 1;
    }
    baseWeight = Math.max(0.9, syllables * 0.75 + clean.length * 0.22);
  } else {
    // Non-Latin scripts (CJK, Hangul, Cyrillic, etc.): weight proportionally by character count.
    baseWeight = Math.max(1, clean.length * 0.85);
  }

  let pauseWeight = 0;
  if (TRAILING_MAJOR_PAUSE_RE.test(trimmed)) {
    pauseWeight = 1.05;
  } else if (TRAILING_MINOR_PAUSE_RE.test(trimmed)) {
    pauseWeight = 0.55;
  }

  return baseWeight + pauseWeight;
}

/**
 * Returns native enhanced LRC word timings when present, or synthesizes monotonic,
 * syllable- and punctuation-weighted word timings tuned to realistic vocal pacing
 * so words finish before trailing breath or instrumental pauses.
 */
export function synthesizeLineWordTimings(
  line: SyncedLyricLine,
  nextLineStartMs: number | null = null,
): readonly SyncedLyricWord[] {
  if (line.words && line.words.length > 0) {
    return line.words;
  }
  if (line.text.length === 0) {
    return [];
  }

  const tokens: string[] = [];
  const leadingSpaces = /^\s+/.exec(line.text)?.[0] ?? "";
  WORD_TOKEN_RE.lastIndex = leadingSpaces.length;
  let match = WORD_TOKEN_RE.exec(line.text);
  while (match !== null) {
    tokens.push(match[0]);
    match = WORD_TOKEN_RE.exec(line.text);
  }

  if (tokens.length === 0) {
    return [
      {
        startTimeMs: line.startTimeMs,
        endTimeMs: line.endTimeMs ?? line.startTimeMs + 1500,
        text: line.text,
      },
    ];
  }

  if (leadingSpaces.length > 0 && tokens[0] !== undefined) {
    tokens[0] = `${leadingSpaces}${tokens[0]}`;
  }

  const weights = tokens.map((token) => estimateWordSpokenWeight(token));
  let totalWeight = 0;
  for (const weight of weights) {
    totalWeight += weight;
  }
  if (totalWeight <= 0) {
    totalWeight = tokens.length;
  }

  const rawEndMs =
    line.endTimeMs !== null
      ? line.endTimeMs
      : nextLineStartMs !== null && nextLineStartMs >= line.startTimeMs
        ? nextLineStartMs
        : null;

  // Tight vocal-pacing ceiling (~260–340ms/word baseline + syllable weight) so words finish
  // when the singer finishes rather than dragging across trailing breath/instrumental pauses.
  const maxActiveDurationMs = Math.min(
    7_500,
    Math.max(850, Math.round(totalWeight * 200 + tokens.length * 120 + 220)),
  );
  const fallbackDurationMs = Math.min(
    6_500,
    Math.max(900, Math.round(totalWeight * 180 + tokens.length * 110 + 180)),
  );

  let effectiveDurationMs: number;
  if (rawEndMs !== null) {
    const gapMs = Math.max(0, rawEndMs - line.startTimeMs);
    const activeGapCapMs = Math.round(gapMs * 0.82);
    effectiveDurationMs = Math.min(activeGapCapMs, maxActiveDurationMs);
  } else {
    effectiveDurationMs = fallbackDurationMs;
  }

  const lineEndMs = line.startTimeMs + effectiveDurationMs;
  const synthesized: SyncedLyricWord[] = [];
  let cumulativeWeight = 0;
  let cursorMs = line.startTimeMs;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const weight = weights[i];
    if (token === undefined || weight === undefined) {
      continue;
    }
    const isLast = i === tokens.length - 1;
    cumulativeWeight += weight;
    const rawWordEndMs = isLast
      ? lineEndMs
      : line.startTimeMs + Math.round((cumulativeWeight / totalWeight) * effectiveDurationMs);
    const wordEndMs = Math.max(cursorMs, Math.min(lineEndMs, rawWordEndMs));

    synthesized.push({
      startTimeMs: cursorMs,
      endTimeMs: wordEndMs,
      text: token,
    });
    cursorMs = wordEndMs;
  }

  return synthesized;
}
