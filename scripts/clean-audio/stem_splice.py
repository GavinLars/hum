"""Pure word-window extraction, crossfade stem-splicing math, and SQLite helpers for hum.

Matches `@hum/domain`'s enhanced LRC format (`[mm:ss.xx] <mm:ss.xx>Word <mm:ss.xx>`)
and `clean_variants` SQLite schema (ADR 005, Ticket 050).
"""

from __future__ import annotations

import math
import os
import re
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Sequence

LINE_TIMESTAMP_PREFIX_RE = re.compile(r"^\[\s*(\d{1,4}):(\d{2})(?:[.:](\d{1,3}))?\s*\]")
OFFSET_TAG_RE = re.compile(r"^\[\s*offset\s*:\s*([+-]?\d+)\s*\]$", re.IGNORECASE)
METADATA_TAG_RE = re.compile(r"^\[\s*([a-zA-Z]+)\s*:(.*)\]\s*$")
WORD_TIMESTAMP_TAG_RE = re.compile(r"<(\d{1,4}):(\d{2})(?:[.:](\d{1,3}))?>")

DEFAULT_PAD_MS = 30
DEFAULT_FADE_MS = 30
DEFAULT_FALLBACK_WORD_DURATION_MS = 500
MIN_WORD_DURATION_MS = 120
MAX_STEM_LENGTH_TOLERANCE_SAMPLES = 32


@dataclass(frozen=True)
class TimedWord:
    """Single word extracted from enhanced word-level LRC."""

    text: str
    start_ms: int
    end_ms: int
    line_index: int


@dataclass(frozen=True)
class ExplicitWordMatch:
    """An explicit word (or multi-word phrase) matched in enhanced LRC."""

    text: str
    start_ms: int
    end_ms: int
    matched_rule: str


@dataclass(frozen=True)
class SpliceWindow:
    """Merged, padded `[start_ms, end_ms]` interval to replace with the instrumental stem."""

    start_ms: int
    end_ms: int
    matched_words: tuple[str, ...]


@dataclass(frozen=True)
class ExplicitRule:
    """Compiled wordlist entry (single-token regex or multi-word phrase)."""

    label: str
    pattern: re.Pattern[str]
    word_count: int = 1


def has_word_timings(lrc_text: str | None) -> bool:
    """Return True if an LRC string contains enhanced `<mm:ss.xx>` word timestamps."""
    if not lrc_text:
        return False
    return WORD_TIMESTAMP_TAG_RE.search(lrc_text) is not None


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


def format_timestamp_ms(ms: int) -> str:
    """Format milliseconds as `mm:ss.xx` for human-readable CLI output."""
    clamped = max(0, int(ms))
    total_cs = int(round(clamped / 10.0))
    minutes = total_cs // 6000
    seconds = (total_cs % 6000) // 100
    centiseconds = total_cs % 100
    return f"{minutes:02d}:{seconds:02d}.{centiseconds:02d}"


def normalize_word_text(raw: str) -> str:
    """Normalize curly apostrophes and trim whitespace for consistent matching."""
    return raw.replace("\u2018", "'").replace("\u2019", "'").strip()


def parse_enhanced_lrc_words(raw_lrc: str) -> list[TimedWord]:
    """Parse enhanced word-level LRC into chronologically ordered `TimedWord`s.

    Supports:
    - `[mm:ss.xx] <mm:ss.xx>Word1 <mm:ss.xx>Word2 <mm:ss.xx>` (Ticket 040 format)
    - Lines without a trailing end tag (infers end from next line or fallback duration)
    - `[offset:ms]` header adjustment
    - Multi-word spans inside a single `<mm:ss.xx>` tag (split proportionally by length)
    """
    cleaned = raw_lrc.lstrip("\ufeff")
    if not has_word_timings(cleaned):
        return []

    raw_lines = cleaned.splitlines()
    offset_ms = 0
    for raw_line in raw_lines:
        stripped = raw_line.strip()
        if not stripped:
            continue
        offset_match = OFFSET_TAG_RE.match(stripped)
        if offset_match:
            offset_ms = int(offset_match.group(1))

    # First collect `(line_start_ms, order, body_str)` for all timestamped lines.
    raw_entries: list[tuple[int, int, str]] = []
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
        first_ts = timestamps[0]
        for ts in timestamps:
            delta_ms = ts - first_ts
            raw_entries.append((ts, order, cursor if delta_ms == 0 else _shift_word_tags(cursor, delta_ms)))
            order += 1

    raw_entries.sort(key=lambda item: (item[0], item[1]))

    words: list[TimedWord] = []
    for line_idx, (line_start_ms, _ord, body) in enumerate(raw_entries):
        next_line_start_ms = (
            raw_entries[line_idx + 1][0] if line_idx + 1 < len(raw_entries) else None
        )
        tag_matches = list(WORD_TIMESTAMP_TAG_RE.finditer(body))
        if not tag_matches:
            continue

        for tag_idx, m in enumerate(tag_matches):
            raw_ts = parse_timestamp_ms(m.group(1), m.group(2), m.group(3))
            if raw_ts is None:
                continue
            start_ms = max(0, raw_ts - offset_ms)
            seg_end_pos = (
                tag_matches[tag_idx + 1].start()
                if tag_idx + 1 < len(tag_matches)
                else len(body)
            )
            segment_text = body[m.end() : seg_end_pos].strip()
            if not segment_text:
                # Trailing end-of-line marker `<mm:ss.xx>` with no following word.
                continue

            if tag_idx + 1 < len(tag_matches):
                next_m = tag_matches[tag_idx + 1]
                next_raw_ts = parse_timestamp_ms(
                    next_m.group(1), next_m.group(2), next_m.group(3)
                )
                end_ms = (
                    max(start_ms, next_raw_ts - offset_ms)
                    if next_raw_ts is not None
                    else start_ms + DEFAULT_FALLBACK_WORD_DURATION_MS
                )
            elif next_line_start_ms is not None and next_line_start_ms > start_ms:
                end_ms = min(next_line_start_ms, start_ms + 2_000)
            else:
                end_ms = start_ms + DEFAULT_FALLBACK_WORD_DURATION_MS

            if end_ms - start_ms < MIN_WORD_DURATION_MS:
                end_ms = start_ms + MIN_WORD_DURATION_MS

            tokens = [tok for tok in segment_text.split() if tok]
            if len(tokens) == 1:
                words.append(
                    TimedWord(
                        text=tokens[0],
                        start_ms=start_ms,
                        end_ms=end_ms,
                        line_index=line_idx,
                    )
                )
            else:
                # Split multi-word span proportionally by character count.
                total_chars = sum(max(1, len(tok)) for tok in tokens)
                span_ms = max(MIN_WORD_DURATION_MS, end_ms - start_ms)
                cursor_ms = float(start_ms)
                for tok_idx, tok in enumerate(tokens):
                    weight = max(1, len(tok)) / total_chars
                    tok_start = int(round(cursor_ms))
                    if tok_idx == len(tokens) - 1:
                        tok_end = max(tok_start + 1, end_ms)
                    else:
                        cursor_ms += span_ms * weight
                        tok_end = max(tok_start + 1, int(round(cursor_ms)))
                    words.append(
                        TimedWord(
                            text=tok,
                            start_ms=tok_start,
                            end_ms=tok_end,
                            line_index=line_idx,
                        )
                    )

    words.sort(key=lambda w: (w.start_ms, w.end_ms))
    return words


def _shift_word_tags(body: str, delta_ms: int) -> str:
    """Shift inline `<mm:ss.xx>` timestamps by `delta_ms` when expanding multi-timestamp lines."""
    if delta_ms == 0:
        return body

    def repl(match: re.Match[str]) -> str:
        ts = parse_timestamp_ms(match.group(1), match.group(2), match.group(3))
        if ts is None:
            return match.group(0)
        return f"<{format_timestamp_ms(max(0, ts + delta_ms))}>"

    return WORD_TIMESTAMP_TAG_RE.sub(repl, body)


def load_explicit_wordlist(wordlist_path: Path) -> list[ExplicitRule]:
    """Load and compile explicit word / regex rules from `explicit_words.txt`."""
    if not wordlist_path.is_file():
        raise FileNotFoundError(f"Explicit wordlist not found: {wordlist_path}")

    rules: list[ExplicitRule] = []
    for raw_line in wordlist_path.read_text(encoding="utf-8").splitlines():
        line = normalize_word_text(raw_line)
        if not line or line.startswith("#"):
            continue

        if line.lower().startswith("regex:"):
            expr = line[6:].strip()
            if not expr:
                continue
            rules.append(
                ExplicitRule(
                    label=expr,
                    pattern=re.compile(expr, re.IGNORECASE),
                    word_count=1,
                )
            )
            continue

        parts = line.split()
        if len(parts) == 1:
            escaped = re.escape(parts[0])
            rules.append(
                ExplicitRule(
                    label=parts[0].lower(),
                    pattern=re.compile(rf"(?<!\w){escaped}(?!\w)", re.IGNORECASE),
                    word_count=1,
                )
            )
        else:
            phrase_regex = r"\s+".join(re.escape(part) for part in parts)
            rules.append(
                ExplicitRule(
                    label=" ".join(parts).lower(),
                    pattern=re.compile(rf"(?<!\w){phrase_regex}(?!\w)", re.IGNORECASE),
                    word_count=len(parts),
                )
            )

    return rules


def find_explicit_word_matches(
    words: Sequence[TimedWord],
    rules: Sequence[ExplicitRule],
) -> list[ExplicitWordMatch]:
    """Match timed words (and optional multi-word phrases) against compiled explicit rules."""
    if not words or not rules:
        return []

    single_rules = [r for r in rules if r.word_count == 1]
    phrase_rules = [r for r in rules if r.word_count > 1]

    matches: list[ExplicitWordMatch] = []
    matched_indices: set[int] = set()

    # Check multi-word phrases first so a matched phrase spans all its constituent words.
    for rule in phrase_rules:
        n = rule.word_count
        if len(words) < n:
            continue
        for i in range(len(words) - n + 1):
            if any(idx in matched_indices for idx in range(i, i + n)):
                continue
            # Keep phrases within the same lyric line.
            if len({words[idx].line_index for idx in range(i, i + n)}) != 1:
                continue
            joined = " ".join(normalize_word_text(words[idx].text) for idx in range(i, i + n))
            if rule.pattern.search(joined):
                for idx in range(i, i + n):
                    matched_indices.add(idx)
                matches.append(
                    ExplicitWordMatch(
                        text=joined,
                        start_ms=words[i].start_ms,
                        end_ms=words[i + n - 1].end_ms,
                        matched_rule=rule.label,
                    )
                )

    for idx, word in enumerate(words):
        if idx in matched_indices:
            continue
        normalized = normalize_word_text(word.text)
        if not normalized:
            continue
        for rule in single_rules:
            if rule.pattern.search(normalized):
                matches.append(
                    ExplicitWordMatch(
                        text=word.text,
                        start_ms=word.start_ms,
                        end_ms=word.end_ms,
                        matched_rule=rule.label,
                    )
                )
                break

    matches.sort(key=lambda m: (m.start_ms, m.end_ms))
    return matches


def compute_splice_windows(
    matches: Sequence[ExplicitWordMatch],
    *,
    pad_ms: int = DEFAULT_PAD_MS,
    duration_ms: int | None = None,
) -> list[SpliceWindow]:
    """Expand explicit word timings by `pad_ms` and merge overlapping or touching windows."""
    if not matches:
        return []
    if pad_ms < 0:
        raise ValueError(f"pad_ms must be >= 0, got {pad_ms}")

    raw_windows: list[tuple[int, int, str]] = []
    for match in matches:
        start = max(0, match.start_ms - pad_ms)
        end = match.end_ms + pad_ms
        if duration_ms is not None:
            end = min(duration_ms, end)
            start = min(start, end)
        if end <= start:
            continue
        raw_windows.append((start, end, match.text))

    if not raw_windows:
        return []

    raw_windows.sort(key=lambda item: (item[0], item[1]))

    merged: list[SpliceWindow] = []
    curr_start, curr_end, first_word = raw_windows[0]
    curr_words: list[str] = [first_word]

    for start, end, word in raw_windows[1:]:
        if start <= curr_end:
            curr_end = max(curr_end, end)
            curr_words.append(word)
        else:
            merged.append(
                SpliceWindow(
                    start_ms=curr_start,
                    end_ms=curr_end,
                    matched_words=tuple(curr_words),
                )
            )
            curr_start = start
            curr_end = end
            curr_words = [word]

    merged.append(
        SpliceWindow(
            start_ms=curr_start,
            end_ms=curr_end,
            matched_words=tuple(curr_words),
        )
    )
    return merged


def build_splice_mask(
    num_samples: int,
    sample_rate: int,
    windows: Sequence[SpliceWindow],
    *,
    fade_ms: int = DEFAULT_FADE_MS,
) -> Any:
    """Build a C1-smooth raised-cosine crossfade mask in `[0.0, 1.0]` (`float32`).

    - `0.0` selects 100% original mix.
    - `1.0` selects 100% instrumental (`no_vocals`) stem.
    - Each window holds `1.0` across `[start_sample, end_sample]` and smoothly ramps
      with a half-Hann cosine curve over `fade_ms` before `start_sample` and after
      `end_sample`, preventing clicks, phase pops, and dead silence.
    """
    import numpy as np

    if num_samples < 0:
        raise ValueError(f"num_samples must be >= 0, got {num_samples}")
    if sample_rate <= 0:
        raise ValueError(f"sample_rate must be > 0, got {sample_rate}")
    if fade_ms < 0:
        raise ValueError(f"fade_ms must be >= 0, got {fade_ms}")

    mask = np.zeros(num_samples, dtype=np.float32)
    if num_samples == 0 or not windows:
        return mask

    fade_samples = int(round((fade_ms / 1000.0) * sample_rate))

    for win in windows:
        start_sample = max(0, min(num_samples, int(round((win.start_ms / 1000.0) * sample_rate))))
        end_sample = max(
            start_sample, min(num_samples, int(round((win.end_ms / 1000.0) * sample_rate)))
        )
        if end_sample <= start_sample:
            continue

        # Core explicit-word region: 100% instrumental stem.
        mask[start_sample:end_sample] = 1.0

        # Smooth raised-cosine fade-in from original -> instrumental.
        if fade_samples > 0 and start_sample > 0:
            ramp_start = max(0, start_sample - fade_samples)
            actual_len = start_sample - ramp_start
            if actual_len > 0:
                # Sample positions relative to full fade length so boundary clips stay smooth.
                offset = fade_samples - actual_len
                u = (np.arange(actual_len, dtype=np.float64) + offset + 1.0) / (fade_samples + 1.0)
                ramp_in = (0.5 * (1.0 - np.cos(math.pi * u))).astype(np.float32)
                mask[ramp_start:start_sample] = np.maximum(mask[ramp_start:start_sample], ramp_in)

        # Smooth raised-cosine fade-out from instrumental -> original.
        if fade_samples > 0 and end_sample < num_samples:
            ramp_end = min(num_samples, end_sample + fade_samples)
            actual_len = ramp_end - end_sample
            if actual_len > 0:
                u = (np.arange(actual_len, dtype=np.float64) + 1.0) / (fade_samples + 1.0)
                ramp_out = (0.5 * (1.0 + np.cos(math.pi * u))).astype(np.float32)
                mask[end_sample:ramp_end] = np.maximum(mask[end_sample:ramp_end], ramp_out)

    return np.clip(mask, 0.0, 1.0).astype(np.float32)


def splice_instrumental_stem(
    original_mix: Any,
    instrumental_stem: Any,
    sample_rate: int,
    windows: Sequence[SpliceWindow],
    *,
    fade_ms: int = DEFAULT_FADE_MS,
) -> Any:
    """Splice `instrumental_stem` into `original_mix` strictly across `windows`.

    Both inputs must have shape `(channels, num_samples)` in float32 `[-1.0, 1.0]`.
    Returns a float32 array of the same shape, clipped safely to `[-1.0, 1.0]`.
    """
    import numpy as np

    orig = np.asarray(original_mix, dtype=np.float32)
    inst = np.asarray(instrumental_stem, dtype=np.float32)

    if orig.ndim != 2 or inst.ndim != 2:
        raise ValueError(
            f"Expected 2D (channels, samples) audio arrays, got orig={orig.shape}, inst={inst.shape}"
        )
    if orig.shape[0] != inst.shape[0]:
        raise ValueError(
            f"Channel count mismatch between original ({orig.shape[0]}) and instrumental ({inst.shape[0]})"
        )

    orig_len = orig.shape[1]
    inst_len = inst.shape[1]
    if orig_len != inst_len:
        if abs(orig_len - inst_len) > MAX_STEM_LENGTH_TOLERANCE_SAMPLES:
            raise ValueError(
                f"Sample length mismatch exceeds tolerance: orig={orig_len}, inst={inst_len}"
            )
        if inst_len > orig_len:
            inst = inst[:, :orig_len]
        else:
            pad_width = orig_len - inst_len
            inst = np.pad(inst, ((0, 0), (0, pad_width)), mode="edge")

    mask = build_splice_mask(orig_len, sample_rate, windows, fade_ms=fade_ms)
    # Convex combination: unity gain `(1 - m) + m == 1.0` -> zero clipping & zero dead silence.
    spliced = orig * (1.0 - mask[np.newaxis, :]) + inst * mask[np.newaxis, :]
    return np.clip(spliced, -1.0, 1.0).astype(np.float32)


def resolve_contained_audio_path(library_root_path: str, relative_path: str) -> Path:
    """Resolve track audio path and verify canonical realpath containment inside LibraryRoot."""
    root_real = os.path.realpath(library_root_path)
    joined = os.path.join(root_real, relative_path)
    target_real = os.path.realpath(joined)

    try:
        common = os.path.commonpath([root_real, target_real])
    except ValueError as exc:
        raise ValueError(f"Audio path escapes library root: {relative_path!r}") from exc

    if common != root_real or target_real == root_real:
        raise ValueError(f"Audio path escapes library root: {relative_path!r}")

    path = Path(target_real)
    if not path.is_file():
        raise FileNotFoundError(f"Audio file not found on disk: {path}")
    return path


def open_wal_database(db_path: Path) -> sqlite3.Connection:
    """Open hum.sqlite with WAL mode, foreign keys, and busy_timeout for safe concurrent access."""
    if not db_path.is_file():
        raise FileNotFoundError(f"Database not found: {db_path}")

    conn = sqlite3.connect(str(db_path), timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 30000;")
    return conn


def utc_now_iso() -> str:
    """Return an ISO-8601 UTC timestamp with millisecond precision matching JS `toISOString()`."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


WINDOWS_RESERVED_DEVICE_NAMES = frozenset(
    {
        "con",
        "prn",
        "aux",
        "nul",
        "com1",
        "com2",
        "com3",
        "com4",
        "com5",
        "com6",
        "com7",
        "com8",
        "com9",
        "lpt1",
        "lpt2",
        "lpt3",
        "lpt4",
        "lpt5",
        "lpt6",
        "lpt7",
        "lpt8",
        "lpt9",
    }
)


def validate_generated_audio_filename(relative_name: str) -> str:
    """Validate that `generated_audio_path` is a safe single-segment relative filename
    matching `@hum/domain`'s `RelativePathSchema` / `parseSafeRelativePathSegments`.
    """
    cleaned = relative_name.strip()
    if (
        not cleaned
        or "/" in cleaned
        or "\\" in cleaned
        or ".." in cleaned
        or ":" in cleaned
        or cleaned.startswith(".")
        or cleaned.endswith(".")
        or cleaned.endswith(" ")
        or any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in cleaned)
    ):
        raise ValueError(f"Unsafe generated_audio_path: {relative_name!r}")

    stem_head = cleaned.split(".", 1)[0].rstrip(" ").lower()
    if stem_head in WINDOWS_RESERVED_DEVICE_NAMES:
        raise ValueError(f"Unsafe Windows reserved generated_audio_path: {relative_name!r}")

    return cleaned


def upsert_generated_clean_variant(
    conn: sqlite3.Connection,
    track_id: str,
    generated_audio_path: str,
    *,
    now_iso: str | None = None,
) -> None:
    """Upsert a `generated_audio` CleanVariant row into SQLite `clean_variants`."""
    safe_path = validate_generated_audio_filename(generated_audio_path)
    timestamp = now_iso or utc_now_iso()
    with conn:
        conn.execute(
            """
            INSERT INTO clean_variants (
                track_id,
                kind,
                linked_track_id,
                generated_audio_path,
                created_at,
                updated_at
            )
            VALUES (?, 'generated_audio', NULL, ?, ?, ?)
            ON CONFLICT(track_id) DO UPDATE SET
                kind = 'generated_audio',
                linked_track_id = NULL,
                generated_audio_path = excluded.generated_audio_path,
                updated_at = excluded.updated_at
            """,
            (track_id, safe_path, timestamp, timestamp),
        )
