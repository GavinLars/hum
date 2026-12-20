"""Pure LRC parsing, enhanced-LRC formatting, chunking, and validation for hum.

Matches `@hum/domain`'s `parseLrc` contract in `packages/domain/src/lyrics.ts`:
- Line format: `[mm:ss.xx] <mm:ss.xx>Word1 <mm:ss.xx>Word2 <mm:ss.xx>`
- Monotonic line and word timestamps (rounded to centiseconds)
- Drift validation against original line-synced `[mm:ss.xx]` anchors
- Zero I/O, zero external dependencies (stdlib only) so it is fast and unit-testable.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from typing import Iterable, Sequence

MAX_LYRICS_TEXT_BYTES = 512 * 1024
DEFAULT_MAX_DRIFT_MS = 10_000

LINE_TIMESTAMP_PREFIX_RE = re.compile(r"^\[\s*(\d{1,4}):(\d{2})(?:[.:](\d{1,3}))?\s*\]")
OFFSET_TAG_RE = re.compile(r"^\[\s*offset\s*:\s*([+-]?\d+)\s*\]$", re.IGNORECASE)
METADATA_TAG_RE = re.compile(r"^\[\s*([a-zA-Z]+)\s*:(.*)\]\s*$")
WORD_TIMESTAMP_TAG_RE = re.compile(r"<(\d{1,4}):(\d{2})(?:[.:](\d{1,3}))?>")
NON_ALNUM_RE = re.compile(r"[^\w]+", re.UNICODE)


@dataclass(frozen=True)
class SyncedLineInput:
    """Single parsed line from standard line-synced LRC."""

    start_ms: int
    end_ms: int | None
    text: str


@dataclass(frozen=True)
class AlignedWord:
    """Single aligned word with centisecond-quantized start/end in milliseconds."""

    text: str
    start_ms: int
    end_ms: int
    acoustically_aligned: bool = True


@dataclass(frozen=True)
class AlignedLine:
    """Single lyric line with preserved start anchor and monotonic word timings."""

    start_ms: int
    end_ms: int
    text: str
    words: tuple[AlignedWord, ...]
    raw_first_word_ms: int | None = None


@dataclass(frozen=True)
class ParsedSyncedLrc:
    """Result of parsing existing cached LRC."""

    metadata_lines: tuple[str, ...]
    lines: tuple[SyncedLineInput, ...]
    has_word_timings: bool


@dataclass(frozen=True)
class ValidationResult:
    """Result of sanity-checking aligned enhanced LRC before DB persistence."""

    ok: bool
    reason: str | None = None
    max_drift_ms: int = 0
    aligned_word_ratio: float = 1.0


def has_word_timings(lrc_text: str | None) -> bool:
    """Return True if an LRC string already contains enhanced `<mm:ss.xx>` word tags."""
    if not lrc_text:
        return False
    return WORD_TIMESTAMP_TAG_RE.search(lrc_text) is not None


def strip_word_timestamps(body: str) -> str:
    """Remove any existing `<mm:ss.xx>` tags from a line body while preserving text."""
    return re.sub(r"\s+", " ", WORD_TIMESTAMP_TAG_RE.sub("", body)).strip()


def parse_timestamp_ms(minutes_raw: str, seconds_raw: str, frac_raw: str | None) -> int | None:
    """Parse LRC timestamp components into milliseconds (matching `@hum/domain`)."""
    minutes = int(minutes_raw)
    seconds = int(seconds_raw)
    if minutes < 0 or seconds < 0 or seconds >= 60:
        return None

    frac_ms = 0
    if frac_raw:
        parsed_frac = int(frac_raw)
        if len(frac_raw) == 1:
            frac_ms = parsed_frac * 100
        elif len(frac_raw) == 2:
            frac_ms = parsed_frac * 10
        else:
            frac_ms = parsed_frac

    return (minutes * 60 + seconds) * 1000 + frac_ms


def quantize_centisecond_ms(ms: float | int) -> int:
    """Round milliseconds to the nearest centisecond (10ms) and clamp at >= 0."""
    clamped = max(0.0, float(ms))
    return int(round(clamped / 10.0)) * 10


def format_lrc_timestamp(ms: float | int) -> str:
    """Format milliseconds as `mm:ss.xx` (centisecond precision)."""
    total_cs = max(0, int(round(float(ms) / 10.0)))
    minutes = total_cs // 6000
    seconds = (total_cs % 6000) // 100
    centiseconds = total_cs % 100
    return f"{minutes:02d}:{seconds:02d}.{centiseconds:02d}"


def parse_synced_lrc(raw_lrc: str) -> ParsedSyncedLrc:
    """Parse existing LRC into chronologically sorted lines + preserved metadata headers.

    Applies global `[offset:ms]` tags so output timestamps are canonical absolute times,
    expands multi-timestamp lines (`[00:10.00][01:00.50]Chorus`), and respects empty
    instrumental break markers (`[00:15.50]`).
    """
    cleaned = raw_lrc.lstrip("\ufeff")
    raw_lines = cleaned.splitlines()
    found_word_tags = WORD_TIMESTAMP_TAG_RE.search(cleaned) is not None

    offset_ms = 0
    metadata_lines: list[str] = []
    for raw_line in raw_lines:
        stripped = raw_line.strip()
        if not stripped:
            continue
        offset_match = OFFSET_TAG_RE.match(stripped)
        if offset_match:
            offset_ms = int(offset_match.group(1))
            continue
        if not LINE_TIMESTAMP_PREFIX_RE.match(stripped) and METADATA_TAG_RE.match(stripped):
            metadata_lines.append(stripped)

    entries: list[tuple[int, int, str, bool]] = []
    order = 0
    for raw_line in raw_lines:
        cursor = raw_line.lstrip()
        if not cursor.startswith("["):
            continue
        timestamps: list[int] = []
        while cursor.startswith("["):
            match = LINE_TIMESTAMP_PREFIX_RE.match(cursor)
            if not match:
                break
            cursor = cursor[match.end() :]
            ms = parse_timestamp_ms(match.group(1), match.group(2), match.group(3))
            if ms is not None:
                timestamps.append(max(0, ms - offset_ms))
        if not timestamps:
            continue

        body_text = strip_word_timestamps(cursor)
        is_break = len(body_text) == 0
        for ts in timestamps:
            entries.append((quantize_centisecond_ms(ts), order, body_text, is_break))
            order += 1

    entries.sort(key=lambda item: (item[0], item[1]))

    result_lines: list[SyncedLineInput] = []
    for idx, (start_ms, _ord, text, is_break) in enumerate(entries):
        if is_break:
            continue
        end_ms: int | None = None
        if idx + 1 < len(entries):
            next_start = entries[idx + 1][0]
            if next_start >= start_ms:
                end_ms = next_start
        result_lines.append(SyncedLineInput(start_ms=start_ms, end_ms=end_ms, text=text))

    return ParsedSyncedLrc(
        metadata_lines=tuple(metadata_lines),
        lines=tuple(result_lines),
        has_word_timings=found_word_tags,
    )


def group_lines_into_chunks(
    lines: Sequence[SyncedLineInput],
    track_duration_ms: int,
    max_chunk_ms: int = 24_000,
    max_gap_ms: int = 5_000,
) -> list[list[int]]:
    """Group line indices into <= max_chunk_ms windows for Whisper's 30s receptive field.

    Splitting on instrumental gaps (> max_gap_ms) avoids feeding long solos to the aligner
    and prevents drift across verses/choruses.
    """
    if not lines:
        return []

    chunks: list[list[int]] = []
    current: list[int] = [0]
    chunk_start_ms = lines[0].start_ms

    for idx in range(1, len(lines)):
        prev_line = lines[idx - 1]
        curr_line = lines[idx]

        prev_est_end = (
            prev_line.end_ms
            if prev_line.end_ms is not None
            else min(curr_line.start_ms, prev_line.start_ms + 6_000)
        )
        gap_ms = max(0, curr_line.start_ms - prev_est_end)
        curr_est_end = (
            curr_line.end_ms
            if curr_line.end_ms is not None
            else min(track_duration_ms, curr_line.start_ms + 6_000)
        )

        if (curr_est_end - chunk_start_ms) > max_chunk_ms or gap_ms > max_gap_ms:
            chunks.append(current)
            current = [idx]
            chunk_start_ms = curr_line.start_ms
        else:
            current.append(idx)

    if current:
        chunks.append(current)
    return chunks


def normalize_token_for_match(token: str) -> str:
    """Normalize a word token for fuzzy matching between original lyrics and aligner output."""
    decomposed = unicodedata.normalize("NFKD", token)
    stripped = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    return NON_ALNUM_RE.sub("", stripped).lower()


def tokenize_line_words(line_text: str) -> list[str]:
    """Split a lyric line into whitespace-separated display words preserving punctuation."""
    return [tok for tok in line_text.strip().split() if tok]


def map_aligned_words_to_tokens(
    original_tokens: Sequence[str],
    model_words: Sequence[tuple[str, float, float]],
    window_start_ms: int,
    window_end_ms: int,
) -> list[AlignedWord]:
    """Map model-aligned `(word, start_sec, end_sec)` onto exact original lyric tokens.

    Uses monotonic two-pointer matching with a small lookahead window so split contractions
    (e.g. `don't` -> `don`, `'t`) or extra/missing punctuation tokens never drop original
    words. Any unmatched tokens are smoothly interpolated between neighboring anchors.
    """
    n = len(original_tokens)
    if n == 0:
        return []

    norm_orig = [normalize_token_for_match(tok) for tok in original_tokens]
    norm_model = [normalize_token_for_match(w[0]) for w in model_words]

    matched: list[tuple[int, int] | None] = [None] * n
    m_idx = 0
    m_len = len(model_words)

    for o_idx, o_norm in enumerate(norm_orig):
        if m_idx >= m_len:
            break
        if not o_norm:
            continue

        # Look ahead a few model tokens for an exact match, concatenated split match, or prefix match.
        best_span: tuple[int, int] | None = None
        max_lookahead = min(m_len, m_idx + 6)

        for cand in range(m_idx, max_lookahead):
            c_norm = norm_model[cand]
            if not c_norm:
                continue
            if c_norm == o_norm:
                best_span = (cand, cand)
                break
            # Handle model splitting one original token into 2-3 pieces (e.g. rock-and-roll, don't)
            combined = c_norm
            for end_cand in range(cand + 1, min(m_len, cand + 4)):
                combined += norm_model[end_cand]
                if combined == o_norm:
                    best_span = (cand, end_cand)
                    break
            if best_span is not None:
                break
            # Handle model merging two original tokens or minor spelling difference
            if len(o_norm) >= 3 and (c_norm.startswith(o_norm) or o_norm.startswith(c_norm)):
                best_span = (cand, cand)
                break

        if best_span is not None:
            start_i, end_i = best_span
            start_ms = quantize_centisecond_ms(model_words[start_i][1] * 1000.0)
            end_ms = quantize_centisecond_ms(model_words[end_i][2] * 1000.0)
            if end_ms < start_ms:
                end_ms = start_ms
            matched[o_idx] = (start_ms, end_ms)
            m_idx = end_i + 1

    # Interpolate any unmatched tokens smoothly between known neighbors.
    safe_start = quantize_centisecond_ms(window_start_ms)
    safe_end = max(safe_start + n * 10, quantize_centisecond_ms(window_end_ms))

    result: list[AlignedWord] = []
    idx = 0
    while idx < n:
        anchor = matched[idx]
        if anchor is not None:
            result.append(
                AlignedWord(
                    text=original_tokens[idx],
                    start_ms=anchor[0],
                    end_ms=anchor[1],
                    acoustically_aligned=True,
                )
            )
            idx += 1
            continue

        # Find contiguous run of unmatched tokens [run_start, run_end)
        run_start = idx
        while idx < n and matched[idx] is None:
            idx += 1
        run_end = idx
        run_len = run_end - run_start

        prev_anchor_ms = result[-1].end_ms if result else safe_start
        next_anchor_ms = matched[run_end][0] if run_end < n and matched[run_end] is not None else safe_end
        if next_anchor_ms < prev_anchor_ms:
            next_anchor_ms = prev_anchor_ms + run_len * 150

        span_ms = max(0, next_anchor_ms - prev_anchor_ms)
        for offset in range(run_len):
            w_start = quantize_centisecond_ms(prev_anchor_ms + (span_ms * offset) / run_len)
            w_end = quantize_centisecond_ms(prev_anchor_ms + (span_ms * (offset + 1)) / run_len)
            if w_end < w_start:
                w_end = w_start
            result.append(
                AlignedWord(
                    text=original_tokens[run_start + offset],
                    start_ms=w_start,
                    end_ms=w_end,
                    acoustically_aligned=False,
                )
            )

    return result


def build_aligned_line(
    line_start_ms: int,
    line_max_end_ms: int | None,
    line_text: str,
    raw_words: Sequence[AlignedWord],
    preserve_line_anchor: bool = True,
) -> AlignedLine:
    """Clamp and enforce monotonicity of word timestamps inside a single lyric line.

    Preserves the original `[mm:ss.xx]` line start anchor when `preserve_line_anchor=True`
    so clicking any line in hum still seeks to `line.startTimeMs`.
    """
    if not raw_words:
        anchor = quantize_centisecond_ms(line_start_ms)
        return AlignedLine(
            start_ms=anchor,
            end_ms=anchor,
            text=line_text.strip(),
            words=(),
            raw_first_word_ms=None,
        )

    raw_first_ms = raw_words[0].start_ms
    anchor_ms = (
        quantize_centisecond_ms(line_start_ms)
        if preserve_line_anchor
        else quantize_centisecond_ms(raw_first_ms)
    )

    upper_bound_ms = (
        quantize_centisecond_ms(line_max_end_ms)
        if line_max_end_ms is not None and line_max_end_ms >= anchor_ms
        else None
    )

    monotonic_words: list[AlignedWord] = []
    cursor_ms = anchor_ms

    for word in raw_words:
        w_start = max(cursor_ms, quantize_centisecond_ms(word.start_ms))
        if upper_bound_ms is not None:
            w_start = min(w_start, upper_bound_ms)

        w_end = max(w_start, quantize_centisecond_ms(word.end_ms))
        if upper_bound_ms is not None:
            w_end = min(w_end, upper_bound_ms)

        monotonic_words.append(
            AlignedWord(
                text=word.text,
                start_ms=w_start,
                end_ms=w_end,
                acoustically_aligned=word.acoustically_aligned,
            )
        )
        cursor_ms = w_start

    last_word = monotonic_words[-1]
    line_end_ms = max(last_word.start_ms, last_word.end_ms)
    if upper_bound_ms is not None:
        line_end_ms = min(line_end_ms, upper_bound_ms)

    return AlignedLine(
        start_ms=anchor_ms,
        end_ms=line_end_ms,
        text=line_text.strip(),
        words=tuple(monotonic_words),
        raw_first_word_ms=raw_first_ms,
    )


def format_enhanced_lrc(
    aligned_lines: Sequence[AlignedLine],
    metadata_lines: Iterable[str] = (),
) -> str:
    """Serialize aligned lines into `@hum/domain` `parseLrc`-compatible enhanced LRC.

    Each line is formatted as:
        [mm:ss.xx] <mm:ss.xx>Word1 <mm:ss.xx>Word2 <mm:ss.xx>
    The trailing `<mm:ss.xx>` sets `explicitEndTimeMs` in `parseLrc` so the final word
    and line end cleanly before trailing breath or instrumental breaks.
    """
    out_lines: list[str] = list(metadata_lines)

    for line in aligned_lines:
        line_tag = f"[{format_lrc_timestamp(line.start_ms)}]"
        if not line.words:
            out_lines.append(f"{line_tag} {line.text}")
            continue

        parts: list[str] = []
        for idx, word in enumerate(line.words):
            ts_tag = f"<{format_lrc_timestamp(word.start_ms)}>"
            suffix = " " if idx < len(line.words) - 1 else ""
            parts.append(f"{ts_tag}{word.text}{suffix}")

        end_tag = f"<{format_lrc_timestamp(line.end_ms)}>"
        out_lines.append(f"{line_tag} {''.join(parts)}{end_tag}")

    return "\n".join(out_lines)


def validate_aligned_lrc(
    original_lines: Sequence[SyncedLineInput] | None,
    aligned_lines: Sequence[AlignedLine],
    enhanced_lrc: str,
    max_drift_ms: int = DEFAULT_MAX_DRIFT_MS,
    min_aligned_word_ratio: float = 0.55,
) -> ValidationResult:
    """Sanity-check aligned enhanced LRC before persisting to SQLite.

    Rejects corrupted outputs:
    - Empty output or exceeds `@hum/domain`'s `MAX_LYRICS_TEXT_BYTES` (512 KiB)
    - Dropped lines or altered line text
    - Non-monotonic line starts or word timestamps
    - > `max_drift_ms` (default 10s) drift from original line-synced `[mm:ss.xx]` start
    - Low acoustic alignment ratio (< `min_aligned_word_ratio`)
    """
    if not enhanced_lrc.strip():
        return ValidationResult(ok=False, reason="empty enhanced LRC output")

    if len(enhanced_lrc.encode("utf-8")) > MAX_LYRICS_TEXT_BYTES:
        return ValidationResult(ok=False, reason="enhanced LRC exceeds 512 KiB limit")

    if not aligned_lines:
        return ValidationResult(ok=False, reason="no aligned lines produced")

    if original_lines is not None:
        if len(aligned_lines) != len(original_lines):
            return ValidationResult(
                ok=False,
                reason=f"line count mismatch ({len(aligned_lines)} != {len(original_lines)})",
            )

    prev_line_start = -1
    max_observed_drift = 0
    total_words = 0
    aligned_words = 0

    for idx, line in enumerate(aligned_lines):
        if line.start_ms < prev_line_start:
            return ValidationResult(
                ok=False,
                reason=f"non-monotonic line start at line {idx + 1} ({line.start_ms} < {prev_line_start})",
            )
        prev_line_start = line.start_ms

        if not line.words:
            return ValidationResult(ok=False, reason=f"line {idx + 1} has no word timings")

        reconstructed = " ".join(w.text for w in line.words).strip()
        expected_text = (
            " ".join(tokenize_line_words(original_lines[idx].text))
            if original_lines is not None
            else " ".join(tokenize_line_words(line.text))
        )
        if reconstructed != expected_text:
            return ValidationResult(
                ok=False,
                reason=f"text mismatch on line {idx + 1}: {reconstructed!r} != {expected_text!r}",
            )

        if original_lines is not None and line.raw_first_word_ms is not None:
            drift = abs(line.raw_first_word_ms - original_lines[idx].start_ms)
            if drift > max_observed_drift:
                max_observed_drift = drift
            if drift > max_drift_ms:
                return ValidationResult(
                    ok=False,
                    reason=(
                        f"line {idx + 1} drifted {drift / 1000.0:.2f}s from original "
                        f"anchor (limit {max_drift_ms / 1000.0:.1f}s)"
                    ),
                    max_drift_ms=drift,
                )

        prev_word_start = line.start_ms
        for w_idx, word in enumerate(line.words):
            total_words += 1
            if word.acoustically_aligned:
                aligned_words += 1
            if word.start_ms < prev_word_start:
                return ValidationResult(
                    ok=False,
                    reason=(
                        f"non-monotonic word timestamp on line {idx + 1} word {w_idx + 1} "
                        f"({word.start_ms} < {prev_word_start})"
                    ),
                )
            prev_word_start = word.start_ms

        if line.end_ms < prev_word_start:
            return ValidationResult(
                ok=False,
                reason=f"line {idx + 1} end ({line.end_ms}) precedes last word ({prev_word_start})",
            )

    ratio = (aligned_words / total_words) if total_words > 0 else 0.0
    if ratio < min_aligned_word_ratio:
        return ValidationResult(
            ok=False,
            reason=f"too few words acoustically aligned ({ratio:.0%} < {min_aligned_word_ratio:.0%})",
            max_drift_ms=max_observed_drift,
            aligned_word_ratio=ratio,
        )

    if not has_word_timings(enhanced_lrc):
        return ValidationResult(ok=False, reason="output missing <mm:ss.xx> word tags")

    return ValidationResult(
        ok=True,
        max_drift_ms=max_observed_drift,
        aligned_word_ratio=ratio,
    )
