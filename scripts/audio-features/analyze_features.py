#!/usr/bin/env python3
"""Local DSP AudioFeatures analyzer CLI for hum (Ticket 055, ADR 006).

Reads each Track's audio strictly read-only from `LibraryRoot` + `relative_path`
via sandboxed FFmpeg (`-protocol_whitelist file`, `-format_whitelist` allowlist,
`shell=False`), computes BPM, Camelot musical key (`1A`-`12B`), RMS energy (`0..1`),
spectral brightness/valence (`0..1`), and intro/outro low-energy silence boundaries
(`intro_silence_ms`, `outro_silence_ms`), and upserts `features_source = 'python_dsp'`
into SQLite `track_audio_analysis` (WAL + busy_timeout).

Usage:
  .venv-audio-features\\Scripts\\python.exe scripts\\audio-features\\analyze_features.py --limit 10 --dry-run
  .venv-audio-features\\Scripts\\python.exe scripts\\audio-features\\analyze_features.py --limit 50
  .venv-audio-features\\Scripts\\python.exe scripts\\audio-features\\analyze_features.py --artist "blink-182"
  .venv-audio-features\\Scripts\\python.exe scripts\\audio-features\\analyze_features.py --track-id <uuid> --force
"""

from __future__ import annotations

import argparse
import signal
import sqlite3
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

# Ensure sibling module `dsp_features.py` is importable regardless of working directory.
SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from dsp_features import (  # noqa: E402
    DEFAULT_SAMPLE_RATE,
    compute_audio_features,
    open_wal_database,
    resolve_contained_audio_path,
    upsert_python_dsp_features,
)

# Restrict FFmpeg demuxers to explicit audio containers (matches coding-standards.md).
AUDIO_FORMAT_WHITELIST = (
    "ogg,matroska,webm,mp3,flac,wav,mov,mp4,m4a,3gp,3g2,mj2,aac,asf,aiff,ape,wv,tta,caf"
)
MIN_SAMPLE_RATE = 8000
MAX_SAMPLE_RATE = 48000
DEFAULT_FFMPEG_TIMEOUT_S = 120.0


@dataclass(frozen=True)
class CandidateTrack:
    track_id: str
    title: str
    artist: str
    library_root_path: str
    relative_path: str
    duration_seconds: float
    existing_features_source: str | None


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
                "\n[Ctrl+C] Finishing current track cleanly before exiting "
                "(press Ctrl+C again to abort immediately)...",
                file=sys.stderr,
                flush=True,
            )
        else:
            print("\n[Ctrl+C] Aborting immediately.", file=sys.stderr, flush=True)
            raise KeyboardInterrupt


def query_candidate_tracks(
    conn: sqlite3.Connection,
    *,
    artist: str | None,
    track_id: str | None,
    limit: int | None,
    force: bool,
) -> list[CandidateTrack]:
    """Fetch non-missing tracks needing `python_dsp` AudioFeatures (or matching `--force`)."""
    clauses = ["t.missing = 0"]
    params: list[Any] = []

    if track_id is not None:
        clauses.append("t.id = ?")
        params.append(track_id)

    if not force:
        clauses.append("(taa.features_source IS NULL OR taa.features_source != 'python_dsp')")

    if artist is not None:
        escaped_artist = artist.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        clauses.append(
            "(LOWER(COALESCE(t.artist, '')) LIKE LOWER(?) ESCAPE '\\' "
            "OR LOWER(COALESCE(t.album_artist, '')) LIKE LOWER(?) ESCAPE '\\')"
        )
        pattern = f"%{escaped_artist}%"
        params.extend([pattern, pattern])

    sql = f"""
        SELECT
            t.id AS track_id,
            t.title AS title,
            COALESCE(t.artist, t.album_artist, 'Unknown Artist') AS artist,
            lr.path AS library_root_path,
            t.relative_path AS relative_path,
            t.duration_seconds AS duration_seconds,
            taa.features_source AS existing_features_source
        FROM tracks t
        JOIN library_roots lr ON t.library_root_id = lr.id
        LEFT JOIN track_audio_analysis taa ON taa.track_id = t.id
        WHERE {' AND '.join(clauses)}
        ORDER BY LOWER(COALESCE(t.artist, '')), LOWER(t.title), t.id
    """
    if limit is not None:
        sql += " LIMIT ?"
        params.append(limit)

    rows = conn.execute(sql, params).fetchall()
    return [
        CandidateTrack(
            track_id=row["track_id"],
            title=row["title"],
            artist=row["artist"],
            library_root_path=row["library_root_path"],
            relative_path=row["relative_path"],
            duration_seconds=float(row["duration_seconds"] or 0.0),
            existing_features_source=row["existing_features_source"],
        )
        for row in rows
    ]


def decode_audio_mono_readonly(
    audio_path: Path,
    sample_rate: int = DEFAULT_SAMPLE_RATE,
    *,
    timeout_s: float = DEFAULT_FFMPEG_TIMEOUT_S,
) -> Any:
    """Decode an audio file strictly read-only into 1D float32 mono PCM in memory."""
    import numpy as np

    if not (MIN_SAMPLE_RATE <= sample_rate <= MAX_SAMPLE_RATE):
        raise ValueError(
            f"sample_rate must be between {MIN_SAMPLE_RATE} and {MAX_SAMPLE_RATE} Hz, got {sample_rate}"
        )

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
        str(sample_rate),
        "-f",
        "f32le",
        "pipe:1",
    ]

    try:
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            shell=False,
            check=False,
            timeout=timeout_s,
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"FFmpeg decode timed out after {timeout_s:.0f}s") from exc
    if proc.returncode != 0:
        err_msg = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"FFmpeg decode failed (code {proc.returncode}): {err_msg}")
    if not proc.stdout:
        raise RuntimeError("FFmpeg produced empty PCM audio stream")

    mono = np.frombuffer(proc.stdout, dtype=np.float32).copy()
    if mono.size == 0:
        raise RuntimeError("FFmpeg produced zero audio samples")
    return mono


def format_eta(seconds: float) -> str:
    """Format remaining seconds as compact human-readable ETA."""
    total = max(0, int(round(seconds)))
    hours, rem = divmod(total, 3600)
    minutes, secs = divmod(rem, 60)
    if hours > 0:
        return f"{hours}h{minutes:02d}m"
    if minutes > 0:
        return f"{minutes}m{secs:02d}s"
    return f"{secs}s"


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Compute high-accuracy DSP AudioFeatures for hum tracks read-only."
    )
    parser.add_argument(
        "--db",
        type=Path,
        default=REPO_ROOT / "apps" / "server" / "hum.sqlite",
        help="Path to hum.sqlite (default: apps/server/hum.sqlite)",
    )
    parser.add_argument("--track-id", type=str, default=None, help="Process a single Track ID")
    parser.add_argument(
        "--artist",
        type=str,
        default=None,
        help="Filter by artist name (case-insensitive substring)",
    )
    parser.add_argument("--limit", type=int, default=None, help="Maximum number of tracks to process")
    parser.add_argument(
        "--force",
        action="store_true",
        help="Re-analyze tracks even if python_dsp AudioFeatures already exist",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Decode and print computed AudioFeatures without writing to SQLite",
    )
    parser.add_argument(
        "--sample-rate",
        type=int,
        default=DEFAULT_SAMPLE_RATE,
        help=f"Mono analysis sample rate in Hz (default: {DEFAULT_SAMPLE_RATE})",
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    if args.limit is not None and args.limit <= 0:
        print("Error: --limit must be a positive integer.", file=sys.stderr)
        return 2
    if not (MIN_SAMPLE_RATE <= args.sample_rate <= MAX_SAMPLE_RATE):
        print(
            f"Error: --sample-rate must be between {MIN_SAMPLE_RATE} and {MAX_SAMPLE_RATE} Hz.",
            file=sys.stderr,
        )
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
            print(
                "No eligible tracks to analyze "
                "(all matching tracks already have python_dsp AudioFeatures or none match the filter)."
            )
            return 0

        mode_label = "DRY RUN (no DB writes)" if args.dry_run else "WRITE (SQLite WAL)"
        print(
            f"hum DSP AudioFeatures Analyzer | {mode_label} | Tracks: {total} "
            f"| Sample rate: {args.sample_rate} Hz",
            flush=True,
        )

        analyzed_count = 0
        error_count = 0
        elapsed_per_track: list[float] = []

        for idx, track in enumerate(candidates, start=1):
            if controller.stop_requested:
                break

            label = f"{track.artist} - {track.title}"
            t0 = time.perf_counter()
            try:
                audio_path = resolve_contained_audio_path(
                    track.library_root_path,
                    track.relative_path,
                )
                mono = decode_audio_mono_readonly(audio_path, sample_rate=args.sample_rate)
                features = compute_audio_features(mono, args.sample_rate)

                if not args.dry_run:
                    upsert_python_dsp_features(conn, track.track_id, features)

                analyzed_count += 1
                elapsed = time.perf_counter() - t0
                elapsed_per_track.append(elapsed)
                avg_s = sum(elapsed_per_track) / len(elapsed_per_track)
                eta = format_eta(avg_s * (total - idx))

                status_tag = "DRY-OK" if args.dry_run else "DSP-OK"
                bpm_str = f"{features.bpm:.1f}" if features.bpm is not None else "n/a"
                key_str = features.musical_key or "n/a"
                print(
                    f"[{idx}/{total}] {elapsed:.2f}s · avg {avg_s:.2f}s/track · ETA {eta} · "
                    f"{status_tag} · {label} "
                    f"(bpm={bpm_str}, key={key_str}, energy={features.energy:.2f}, "
                    f"valence={features.valence:.2f}, intro={features.intro_silence_ms}ms, "
                    f"outro={features.outro_silence_ms}ms)",
                    flush=True,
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
                    f"[{idx}/{total}] {elapsed:.2f}s · ETA {eta} · ERROR · {label} ({exc})",
                    file=sys.stderr,
                    flush=True,
                )

        summary_suffix = " (dry-run: SQLite was not modified)" if args.dry_run else ""
        print(
            f"\nSummary: analyzed={analyzed_count}, errors={error_count}{summary_suffix}",
            flush=True,
        )
        if controller.stop_requested:
            print(
                "Interrupted cleanly. Resume anytime with the same command — "
                "tracks with python_dsp AudioFeatures are skipped automatically.",
                flush=True,
            )
            return 130
        return 0 if error_count == 0 else 1
    finally:
        conn.close()


if __name__ == "__main__":
    raise SystemExit(main())
