import type { SyncedLyricLine, SyncedLyricWord } from "./lyrics.js";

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
