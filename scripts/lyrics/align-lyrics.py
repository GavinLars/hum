#!/usr/bin/env python3
"""One-time local AI forced lyrics alignment CLI for hum (Ticket 040).

Reads each Track's audio file strictly read-only via FFmpeg, aligns existing cached
lyrics from `apps/server/hum.sqlite` using local `stable-ts` forced alignment
(auto-detecting NVIDIA CUDA GPU with clean CPU fallback), validates the resulting
enhanced LRC against `@hum/domain`'s `parseLrc` contract, and writes WAL-safely
back to `track_lyrics.synced_lrc` without ever modifying audio files on disk.

Usage:
  .venv-lyrics\\Scripts\\python.exe scripts\\lyrics\\align-lyrics.py --limit 5 --dry-run
  .venv-lyrics\\Scripts\\python.exe scripts\\lyrics\\align-lyrics.py --limit 5
  .venv-lyrics\\Scripts\\python.exe scripts\\lyrics\\align-lyrics.py --artist "Arctic Monkeys"
  .venv-lyrics\\Scripts\\python.exe scripts\\lyrics\\align-lyrics.py --track-id <uuid>
"""

from __future__ import annotations

import argparse
import os
import signal
import sqlite3
import subprocess
import sys
import time
import warnings
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

# Ensure sibling module `lrc_format.py` is importable regardless of working directory.
SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from lrc_format import (  # noqa: E402
    AlignedLine,
    DEFAULT_MAX_DRIFT_MS,
    build_aligned_line,
    format_enhanced_lrc,
    group_lines_into_chunks,
    has_word_timings,
    map_aligned_words_to_tokens,
    parse_synced_lrc,
    tokenize_line_words,
    validate_aligned_lrc,
)

# Restrict FFmpeg demuxers to explicit audio containers (matches coding-standards.md).
AUDIO_FORMAT_WHITELIST = (
    "ogg,matroska,webm,mp3,flac,wav,mov,mp4,m4a,3gp,3g2,mj2,aac,asf,aiff,ape,wv,tta,caf"
)
SAMPLE_RATE = 16_000


@dataclass(frozen=True)
class CandidateTrack:
    track_id: str
    title: str
    artist: str
    library_root_path: str
    relative_path: str
    duration_seconds: float
    source: str
    plain_lyrics: str | None
    synced_lrc: str | None


class InterruptController:
    """Graceful Ctrl+C handler allowing clean resume after the current track."""

    def __init__(self) -> None:
        self.stop_requested = False
        self._interrupt_count = 0

    def handle_sigint(self, _signum: int, _frame: Any) -> None:
        self._interrupt_count += 1
        self.stop_requested = True
        if self._interrupt_count == 1:
            print(
                "\n[Ctrl+C] Finishing current step cleanly before exiting "
                "(press Ctrl+C again to abort immediately)...",
                file=sys.stderr,
                flush=True,
            )
        else:
            print("\n[Ctrl+C] Aborting immediately.", file=sys.stderr, flush=True)
            raise KeyboardInterrupt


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


def decode_audio_readonly(audio_path: Path) -> Any:
    """Decode an audio file strictly read-only into 16 kHz mono float32 numpy PCM in memory."""
    import numpy as np

    cmd = [
        "ffmpeg",
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        AUDIO_FORMAT_WHITELIST,
        "-i",
        str(audio_path),
        "-vn",
        "-ac",
        "1",
        "-ar",
        str(SAMPLE_RATE),
        "-f",
        "s16le",
        "pipe:1",
    ]

    proc = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        shell=False,
        check=False,
    )
    if proc.returncode != 0:
        err_msg = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"FFmpeg decode failed (code {proc.returncode}): {err_msg}")

    if not proc.stdout:
        raise RuntimeError("FFmpeg produced empty PCM audio stream")

    pcm = np.frombuffer(proc.stdout, dtype=np.int16).astype(np.float32) / 32768.0
    return pcm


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


def query_candidate_tracks(
    conn: sqlite3.Connection,
    *,
    artist: str | None,
    track_id: str | None,
    limit: int | None,
    force: bool,
) -> list[CandidateTrack]:
    """Fetch tracks with cached `found` lyrics that still need word-level alignment."""
    clauses = [
        "t.missing = 0",
        "tl.status = 'found'",
        "(tl.synced_lrc IS NOT NULL OR tl.plain_lyrics IS NOT NULL)",
    ]
    params: list[Any] = []

    if track_id is not None:
        clauses.append("t.id = ?")
        params.append(track_id)

    if artist is not None:
        clauses.append("(LOWER(COALESCE(t.artist, '')) LIKE LOWER(?) OR LOWER(COALESCE(t.album_artist, '')) LIKE LOWER(?))")
        pattern = f"%{artist}%"
        params.extend([pattern, pattern])

    sql = f"""
        SELECT
            t.id AS track_id,
            t.title AS title,
            COALESCE(t.artist, t.album_artist, 'Unknown Artist') AS artist,
            lr.path AS library_root_path,
            t.relative_path AS relative_path,
            t.duration_seconds AS duration_seconds,
            tl.source AS source,
            tl.plain_lyrics AS plain_lyrics,
            tl.synced_lrc AS synced_lrc
        FROM tracks t
        JOIN library_roots lr ON t.library_root_id = lr.id
        JOIN track_lyrics tl ON tl.track_id = t.id
        WHERE {' AND '.join(clauses)}
        ORDER BY LOWER(COALESCE(t.artist, '')), LOWER(t.title), t.id
    """

    rows = conn.execute(sql, params).fetchall()
    candidates: list[CandidateTrack] = []

    for row in rows:
        synced_lrc: str | None = row["synced_lrc"]
        if not force and has_word_timings(synced_lrc):
            continue
        candidates.append(
            CandidateTrack(
                track_id=row["track_id"],
                title=row["title"],
                artist=row["artist"],
                library_root_path=row["library_root_path"],
                relative_path=row["relative_path"],
                duration_seconds=float(row["duration_seconds"] or 0.0),
                source=row["source"],
                plain_lyrics=row["plain_lyrics"],
                synced_lrc=synced_lrc,
            )
        )
        if limit is not None and len(candidates) >= limit:
            break

    return candidates


def detect_track_language(model: Any, audio_pcm: Any, sample_start_sec: float = 0.0) -> str:
    """Detect track language from a 30s audio window using faster-whisper's encoder."""
    start_idx = max(0, int(sample_start_sec * SAMPLE_RATE))
    segment = audio_pcm[start_idx : start_idx + 30 * SAMPLE_RATE]
    if len(segment) < SAMPLE_RATE:
        segment = audio_pcm[: 30 * SAMPLE_RATE]

    if hasattr(model, "detect_language"):
        detected = model.detect_language(segment)
        if isinstance(detected, tuple) and len(detected) >= 1 and isinstance(detected[0], str):
            return detected[0] or "en"
    return "en"


def extract_model_words(result: Any, offset_sec: float = 0.0) -> list[tuple[str, float, float]]:
    """Extract `(word_text, start_sec, end_sec)` tuples from a `stable-ts` WhisperResult."""
    if result is None:
        return []

    words: list[tuple[str, float, float]] = []
    for seg in result.segments:
        for w in seg.words:
            text = (w.word or "").strip()
            if not text:
                continue
            start_s = max(0.0, float(w.start) + offset_sec)
            end_s = max(start_s, float(w.end) + offset_sec)
            words.append((text, start_s, end_s))
    return words


def align_track(
    model: Any,
    track: CandidateTrack,
    *,
    language_override: str | None,
    max_drift_ms: int,
    fast_mode: bool,
) -> tuple[str | None, str, dict[str, Any]]:
    """Run forced alignment on a single track.

    Returns `(enhanced_lrc_or_none, status_tag, details)`.
    `status_tag` is one of `"aligned"`, `"rejected"`, `"skipped"`.
    """
    audio_path = resolve_contained_audio_path(track.library_root_path, track.relative_path)
    audio_pcm = decode_audio_readonly(audio_path)
    audio_duration_ms = int(round((len(audio_pcm) / SAMPLE_RATE) * 1000.0))

    # Path A: Existing line-synced LRC (chunked window-anchored forced alignment)
    if track.synced_lrc and track.synced_lrc.strip():
        parsed = parse_synced_lrc(track.synced_lrc)
        if not parsed.lines:
            return None, "skipped", {"reason": "no parseable synced lines"}

        first_vocal_sec = max(0.0, parsed.lines[0].start_ms / 1000.0)
        lang = language_override or detect_track_language(model, audio_pcm, first_vocal_sec)

        chunks = group_lines_into_chunks(parsed.lines, max(audio_duration_ms, int(track.duration_seconds * 1000)))
        aligned_lines_by_idx: dict[int, AlignedLine] = {}

        for chunk_indices in chunks:
            first_line = parsed.lines[chunk_indices[0]]
            last_line = parsed.lines[chunk_indices[-1]]

            chunk_start_sec = max(0.0, (first_line.start_ms / 1000.0) - 0.75)
            last_end_ms = (
                last_line.end_ms
                if last_line.end_ms is not None
                else min(audio_duration_ms, last_line.start_ms + 7_000)
            )
            chunk_end_sec = min(audio_duration_ms / 1000.0, (last_end_ms / 1000.0) + 1.5)
            if chunk_end_sec <= chunk_start_sec + 0.1:
                chunk_end_sec = min(audio_duration_ms / 1000.0, chunk_start_sec + 2.0)

            start_sample = max(0, int(chunk_start_sec * SAMPLE_RATE))
            end_sample = min(len(audio_pcm), int(chunk_end_sec * SAMPLE_RATE))
            slice_pcm = audio_pcm[start_sample:end_sample]

            chunk_lines_text = "\n".join(parsed.lines[i].text for i in chunk_indices)
            chunk_tokens: list[str] = []
            line_token_counts: list[int] = []
            for idx in chunk_indices:
                toks = tokenize_line_words(parsed.lines[idx].text)
                line_token_counts.append(len(toks))
                chunk_tokens.extend(toks)

            if len(slice_pcm) < int(0.1 * SAMPLE_RATE) or not chunk_tokens:
                model_words: list[tuple[str, float, float]] = []
            else:
                result = model.align(
                    slice_pcm,
                    chunk_lines_text,
                    language=lang,
                    original_split=True,
                    regroup=False,
                    verbose=None,
                    fast_mode=fast_mode,
                )
                model_words = extract_model_words(result, offset_sec=chunk_start_sec)

            mapped_chunk = map_aligned_words_to_tokens(
                chunk_tokens,
                model_words,
                window_start_ms=first_line.start_ms,
                window_end_ms=last_end_ms,
            )

            cursor = 0
            for idx, tok_count in zip(chunk_indices, line_token_counts):
                line_input = parsed.lines[idx]
                line_words = mapped_chunk[cursor : cursor + tok_count]
                cursor += tok_count

                next_line_start_ms = (
                    parsed.lines[idx + 1].start_ms
                    if idx + 1 < len(parsed.lines)
                    else audio_duration_ms
                )
                max_end_ms = (
                    min(line_input.end_ms, next_line_start_ms)
                    if line_input.end_ms is not None
                    else next_line_start_ms
                )
                aligned_lines_by_idx[idx] = build_aligned_line(
                    line_start_ms=line_input.start_ms,
                    line_max_end_ms=max_end_ms,
                    line_text=line_input.text,
                    raw_words=line_words,
                    preserve_line_anchor=True,
                )

        ordered_aligned = [aligned_lines_by_idx[i] for i in range(len(parsed.lines))]
        enhanced_lrc = format_enhanced_lrc(ordered_aligned, metadata_lines=parsed.metadata_lines)
        validation = validate_aligned_lrc(
            original_lines=parsed.lines,
            aligned_lines=ordered_aligned,
            enhanced_lrc=enhanced_lrc,
            max_drift_ms=max_drift_ms,
        )
        if not validation.ok:
            return None, "rejected", {
                "reason": validation.reason,
                "language": lang,
                "lines": len(ordered_aligned),
                "max_drift_ms": validation.max_drift_ms,
                "aligned_ratio": validation.aligned_word_ratio,
            }

        return enhanced_lrc, "aligned", {
            "language": lang,
            "lines": len(ordered_aligned),
            "words": sum(len(line.words) for line in ordered_aligned),
            "max_drift_ms": validation.max_drift_ms,
            "aligned_ratio": validation.aligned_word_ratio,
        }

    # Path B: Plain-only lyrics (full-track forced alignment)
    if track.plain_lyrics and track.plain_lyrics.strip():
        plain_lines = [ln.strip() for ln in track.plain_lyrics.splitlines() if ln.strip()]
        if not plain_lines:
            return None, "skipped", {"reason": "empty plain lyrics"}

        lang = language_override or detect_track_language(model, audio_pcm, 0.0)
        result = model.align(
            audio_pcm,
            "\n".join(plain_lines),
            language=lang,
            original_split=True,
            regroup=False,
            verbose=None,
            fast_mode=fast_mode,
        )
        model_words = extract_model_words(result, offset_sec=0.0)

        all_tokens: list[str] = []
        counts: list[int] = []
        for ln in plain_lines:
            toks = tokenize_line_words(ln)
            counts.append(len(toks))
            all_tokens.extend(toks)

        mapped_all = map_aligned_words_to_tokens(
            all_tokens,
            model_words,
            window_start_ms=0,
            window_end_ms=audio_duration_ms,
        )

        aligned_lines: list[AlignedLine] = []
        cursor = 0
        prev_start = 0
        for ln, tok_count in zip(plain_lines, counts):
            line_words = mapped_all[cursor : cursor + tok_count]
            cursor += tok_count
            start_ms = max(prev_start, line_words[0].start_ms if line_words else prev_start)
            built = build_aligned_line(
                line_start_ms=start_ms,
                line_max_end_ms=audio_duration_ms,
                line_text=ln,
                raw_words=line_words,
                preserve_line_anchor=True,
            )
            aligned_lines.append(built)
            prev_start = built.start_ms

        enhanced_lrc = format_enhanced_lrc(aligned_lines)
        validation = validate_aligned_lrc(
            original_lines=None,
            aligned_lines=aligned_lines,
            enhanced_lrc=enhanced_lrc,
            max_drift_ms=max_drift_ms,
        )
        if not validation.ok:
            return None, "rejected", {
                "reason": validation.reason,
                "language": lang,
                "lines": len(aligned_lines),
                "aligned_ratio": validation.aligned_word_ratio,
            }

        return enhanced_lrc, "aligned", {
            "language": lang,
            "lines": len(aligned_lines),
            "words": sum(len(line.words) for line in aligned_lines),
            "max_drift_ms": 0,
            "aligned_ratio": validation.aligned_word_ratio,
        }

    return None, "skipped", {"reason": "no lyrics text available"}


def persist_enhanced_lrc(conn: sqlite3.Connection, track_id: str, enhanced_lrc: str) -> None:
    """Write validated enhanced LRC to `track_lyrics.synced_lrc` inside an atomic WAL transaction."""
    with conn:
        conn.execute(
            """
            UPDATE track_lyrics
            SET synced_lrc = ?
            WHERE track_id = ? AND status = 'found'
            """,
            (enhanced_lrc, track_id),
        )


def format_eta(seconds: float) -> str:
    """Format ETA seconds as `Xh Ym` or `Xm Ys`."""
    total = max(0, int(round(seconds)))
    hours, rem = divmod(total, 3600)
    minutes, secs = divmod(rem, 60)
    if hours > 0:
        return f"{hours}h {minutes:02d}m"
    return f"{minutes}m {secs:02d}s"


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Local AI forced lyrics alignment for hum (writes word-synced LRC to hum.sqlite)."
    )
    parser.add_argument(
        "--db",
        type=Path,
        default=REPO_ROOT / "apps" / "server" / "hum.sqlite",
        help="Path to hum.sqlite (default: apps/server/hum.sqlite)",
    )
    parser.add_argument("--limit", type=int, default=None, help="Maximum number of tracks to process")
    parser.add_argument("--artist", type=str, default=None, help="Filter by artist name (case-insensitive substring)")
    parser.add_argument("--track-id", type=str, default=None, help="Align a single specific Track ID")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Run alignment and validation without writing changes to hum.sqlite",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Re-align tracks even if they already contain <mm:ss.xx> word timestamps",
    )
    parser.add_argument(
        "--model",
        type=str,
        default="base",
        choices=["tiny", "base", "small", "medium", "large-v3"],
        help="Whisper model size for forced alignment (default: base)",
    )
    parser.add_argument(
        "--device",
        type=str,
        default="auto",
        choices=["auto", "cuda", "cpu"],
        help="Compute device (default: auto -> CUDA if available, else CPU)",
    )
    parser.add_argument(
        "--language",
        type=str,
        default=None,
        help="Optional ISO-639-1 language override (default: auto-detect per track)",
    )
    parser.add_argument(
        "--max-drift-sec",
        type=float,
        default=DEFAULT_MAX_DRIFT_MS / 1000.0,
        help="Reject alignment if any line drifts more than this many seconds from original anchor (default: 10.0)",
    )
    parser.add_argument(
        "--fast",
        action="store_true",
        help="Enable stable-ts fast_mode for faster CPU throughput",
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    if args.limit is not None and args.limit <= 0:
        print("Error: --limit must be a positive integer.", file=sys.stderr)
        return 2

    controller = InterruptController()
    signal.signal(signal.SIGINT, controller.handle_sigint)

    conn = open_wal_database(args.db)
    try:
        candidates = query_candidate_tracks(
            conn,
            artist=args.artist,
            track_id=args.track_id,
            limit=args.limit,
            force=args.force,
        )
        total = len(candidates)
        if total == 0:
            print("No eligible tracks to align (all matching tracks already have word timings or no lyrics).")
            return 0

        # Defer heavy ML imports until we know there is actual work to do.
        os.environ.setdefault("TQDM_DISABLE", "1")
        warnings.filterwarnings("ignore", category=UserWarning)
        warnings.filterwarnings("ignore", category=FutureWarning)
        import stable_whisper
        import torch

        if args.device == "auto":
            device = "cuda" if torch.cuda.is_available() else "cpu"
        else:
            device = args.device
        compute_type = "float16" if device == "cuda" else "int8"

        print(
            f"hum Forced Lyrics Aligner | Device: {device} ({compute_type}, PyTorch {torch.__version__}) "
            f"| Model: {args.model} | Tracks: {total}"
            + (" | DRY RUN" if args.dry_run else ""),
            flush=True,
        )

        load_t0 = time.perf_counter()
        model = stable_whisper.load_faster_whisper(
            args.model,
            device=device,
            compute_type=compute_type,
        )
        print(f"Model loaded in {time.perf_counter() - load_t0:.1f}s.", flush=True)

        aligned_count = 0
        rejected_count = 0
        skipped_count = 0
        error_count = 0
        max_drift_ms = int(round(args.max_drift_sec * 1000.0))
        elapsed_per_track: list[float] = []

        for idx, track in enumerate(candidates, start=1):
            if controller.stop_requested:
                break

            t0 = time.perf_counter()
            label = f"{track.artist} - {track.title}"
            try:
                enhanced_lrc, status, details = align_track(
                    model,
                    track,
                    language_override=args.language,
                    max_drift_ms=max_drift_ms,
                    fast_mode=args.fast,
                )
            except KeyboardInterrupt:
                controller.stop_requested = True
                break
            except Exception as exc:  # noqa: BLE001
                elapsed = time.perf_counter() - t0
                elapsed_per_track.append(elapsed)
                error_count += 1
                avg_s = sum(elapsed_per_track) / len(elapsed_per_track)
                eta = format_eta(avg_s * (total - idx))
                print(
                    f"[{idx}/{total}] {avg_s:.1f}s/track · ETA {eta} · ERROR · {label} ({exc})",
                    file=sys.stderr,
                    flush=True,
                )
                continue

            elapsed = time.perf_counter() - t0
            elapsed_per_track.append(elapsed)
            avg_s = sum(elapsed_per_track) / len(elapsed_per_track)
            eta = format_eta(avg_s * (total - idx))

            if status == "aligned" and enhanced_lrc is not None:
                if not args.dry_run:
                    persist_enhanced_lrc(conn, track.track_id, enhanced_lrc)
                aligned_count += 1
                action_tag = "DRY-OK" if args.dry_run else "ALIGNED"
                print(
                    f"[{idx}/{total}] {avg_s:.1f}s/track · ETA {eta} · {action_tag} · {label} "
                    f"({details['lines']} lines, {details['words']} words, "
                    f"lang={details['language']}, acoustic={details['aligned_ratio']:.0%}, "
                    f"max_drift={details['max_drift_ms'] / 1000.0:.2f}s)",
                    flush=True,
                )
                if args.dry_run:
                    preview = enhanced_lrc.splitlines()[:3]
                    for pline in preview:
                        print(f"    {pline}", flush=True)
            elif status == "rejected":
                rejected_count += 1
                print(
                    f"[{idx}/{total}] {avg_s:.1f}s/track · ETA {eta} · REJECTED · {label} "
                    f"(kept existing lyrics: {details.get('reason')})",
                    flush=True,
                )
            else:
                skipped_count += 1
                print(
                    f"[{idx}/{total}] {avg_s:.1f}s/track · ETA {eta} · SKIPPED · {label} "
                    f"({details.get('reason')})",
                    flush=True,
                )

        print(
            f"\nSummary: aligned={aligned_count}, rejected={rejected_count}, "
            f"skipped={skipped_count}, errors={error_count}"
            + (" (dry-run: no DB writes)" if args.dry_run else ""),
            flush=True,
        )
        if controller.stop_requested:
            print(
                "Interrupted cleanly. Resume anytime with the same command — "
                "already-aligned tracks are skipped automatically.",
                flush=True,
            )
            return 130
        return 0
    finally:
        conn.close()


if __name__ == "__main__":
    raise SystemExit(main())
