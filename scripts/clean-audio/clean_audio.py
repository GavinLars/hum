#!/usr/bin/env python3
"""Local AI instrumental-stem clean audio CLI for hum (Ticket 050, ADR 005).

Reads each explicit Track's original audio strictly read-only from `LibraryRoot` +
`relative_path`, reads its enhanced word-level `.lrc` from SQLite `track_lyrics`,
separates vocals/instrumental with Demucs (`htdemucs`, auto-detecting NVIDIA CUDA GPU
with CPU fallback), splices the instrumental stem smoothly across explicit word windows
(zero dead silence), encodes `.opus` into `data/clean-variants/<trackId>.opus`, and
upserts `clean_variants` in SQLite (WAL + busy_timeout).

Usage:
  .venv-clean-audio\\Scripts\\python.exe scripts\\clean-audio\\clean_audio.py --limit 3 --dry-run
  .venv-clean-audio\\Scripts\\python.exe scripts\\clean-audio\\clean_audio.py --limit 3
  .venv-clean-audio\\Scripts\\python.exe scripts\\clean-audio\\clean_audio.py --artist "blink-182"
  .venv-clean-audio\\Scripts\\python.exe scripts\\clean-audio\\clean_audio.py --track-id <uuid>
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

# Ensure sibling module `stem_splice.py` is importable regardless of working directory.
SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from stem_splice import (  # noqa: E402
    DEFAULT_FADE_MS,
    DEFAULT_PAD_MS,
    ExplicitRule,
    SpliceWindow,
    compute_splice_windows,
    find_explicit_word_matches,
    format_timestamp_ms,
    has_word_timings,
    load_explicit_wordlist,
    open_wal_database,
    parse_enhanced_lrc_words,
    resolve_contained_audio_path,
    splice_instrumental_stem,
    upsert_generated_clean_variant,
    validate_generated_audio_filename,
)

# Restrict FFmpeg demuxers to explicit audio containers (matches coding-standards.md).
AUDIO_FORMAT_WHITELIST = (
    "ogg,matroska,webm,mp3,flac,wav,mov,mp4,m4a,3gp,3g2,mj2,aac,asf,aiff,ape,wv,tta,caf"
)
DEFAULT_OPUS_BITRATE = "160k"
DEFAULT_DEMUCS_MODEL = "htdemucs"


@dataclass(frozen=True)
class CandidateTrack:
    track_id: str
    title: str
    artist: str
    library_root_path: str
    relative_path: str
    duration_seconds: float
    synced_lrc: str | None
    existing_variant_kind: str | None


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
    """Fetch explicit tracks needing a CleanVariant (or a specific `--track-id`)."""
    clauses = ["t.missing = 0"]
    params: list[Any] = []

    if track_id is not None:
        clauses.append("t.id = ?")
        params.append(track_id)
    else:
        clauses.append("t.content_rating = 'explicit'")

    if not force:
        clauses.append("cv.track_id IS NULL")

    if artist is not None:
        clauses.append(
            "(LOWER(COALESCE(t.artist, '')) LIKE LOWER(?) OR LOWER(COALESCE(t.album_artist, '')) LIKE LOWER(?))"
        )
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
            tl.synced_lrc AS synced_lrc,
            cv.kind AS existing_variant_kind
        FROM tracks t
        JOIN library_roots lr ON t.library_root_id = lr.id
        LEFT JOIN track_lyrics tl ON tl.track_id = t.id AND tl.status = 'found'
        LEFT JOIN clean_variants cv ON cv.track_id = t.id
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
            synced_lrc=row["synced_lrc"],
            existing_variant_kind=row["existing_variant_kind"],
        )
        for row in rows
    ]


def decode_audio_stereo_readonly(audio_path: Path, sample_rate: int) -> Any:
    """Decode an audio file strictly read-only into `(2, samples)` float32 PCM in memory."""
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
        "2",
        "-ar",
        str(sample_rate),
        "-f",
        "f32le",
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

    interleaved = np.frombuffer(proc.stdout, dtype=np.float32)
    num_frames = len(interleaved) // 2
    if num_frames == 0:
        raise RuntimeError("FFmpeg produced zero audio frames")
    stereo = interleaved[: num_frames * 2].reshape(num_frames, 2).T.copy()
    return stereo


def encode_stereo_to_opus_atomic(
    audio_stereo: Any,
    sample_rate: int,
    output_path: Path,
    *,
    bitrate: str = DEFAULT_OPUS_BITRATE,
) -> int:
    """Encode `(2, samples)` float32 PCM to `.opus` atomically via temp file + `os.replace`."""
    import numpy as np

    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = output_path.with_name(f".{output_path.name}.{os.getpid()}.tmp.opus")

    interleaved = np.ascontiguousarray(
        np.clip(audio_stereo, -1.0, 1.0).T, dtype=np.float32
    ).tobytes()

    cmd = [
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "f32le",
        "-ar",
        str(sample_rate),
        "-ac",
        "2",
        "-i",
        "pipe:0",
        "-c:a",
        "libopus",
        "-b:a",
        bitrate,
        "-vbr",
        "on",
        "-application",
        "audio",
        str(tmp_path),
    ]

    try:
        proc = subprocess.run(
            cmd,
            input=interleaved,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            shell=False,
            check=False,
        )
        if proc.returncode != 0:
            err_msg = proc.stderr.decode("utf-8", errors="replace").strip()
            raise RuntimeError(f"FFmpeg Opus encode failed (code {proc.returncode}): {err_msg}")
        if not tmp_path.is_file() or tmp_path.stat().st_size == 0:
            raise RuntimeError("FFmpeg produced an empty .opus output file")

        os.replace(tmp_path, output_path)
        return output_path.stat().st_size
    except Exception:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
        raise


def separate_instrumental_stem(model: Any, original_stereo: Any, device: str) -> Any:
    """Run Demucs on `(2, samples)` float32 audio and return the `no_vocals` instrumental stem."""
    import numpy as np
    import torch
    from demucs.apply import apply_model

    if "vocals" not in model.sources:
        raise RuntimeError(f"Demucs model does not expose a 'vocals' source: {model.sources}")
    vocals_idx = model.sources.index("vocals")

    wav = torch.from_numpy(np.ascontiguousarray(original_stereo, dtype=np.float32))
    # Normalize per Demucs inference convention, then restore scale after separation.
    ref = wav.mean(0)
    ref_mean = ref.mean()
    ref_std = ref.std()
    if float(ref_std) > 1e-8:
        wav_norm = (wav - ref_mean) / ref_std
    else:
        wav_norm = wav

    with torch.no_grad():
        sources = apply_model(
            model,
            wav_norm.unsqueeze(0),
            device=device,
            shifts=1,
            split=True,
            overlap=0.25,
            progress=False,
        )[0]

    # Sum all normalized non-vocal stems (drums + bass + other), then restore scale + DC once
    # so DC bias is never tripled across the 3 summed stems.
    no_vocals = torch.zeros_like(sources[0])
    for idx in range(len(model.sources)):
        if idx != vocals_idx:
            no_vocals = no_vocals + sources[idx]

    if float(ref_std) > 1e-8:
        no_vocals = no_vocals * ref_std + ref_mean

    return no_vocals.detach().cpu().numpy().astype(np.float32)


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


def describe_windows(windows: Sequence[SpliceWindow]) -> str:
    """Format splice windows concisely for CLI progress / dry-run logs."""
    parts = [
        f"{format_timestamp_ms(w.start_ms)}-{format_timestamp_ms(w.end_ms)} ({', '.join(w.matched_words)})"
        for w in windows
    ]
    return "; ".join(parts)


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Generate non-destructive instrumental-stem clean audio variants for hum."
    )
    parser.add_argument(
        "--db",
        type=Path,
        default=REPO_ROOT / "apps" / "server" / "hum.sqlite",
        help="Path to hum.sqlite (default: apps/server/hum.sqlite)",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=REPO_ROOT / "data" / "clean-variants",
        help="Directory for generated .opus clean variants (default: data/clean-variants)",
    )
    parser.add_argument(
        "--wordlist",
        type=Path,
        default=SCRIPT_DIR / "explicit_words.txt",
        help="Path to explicit wordlist file (default: scripts/clean-audio/explicit_words.txt)",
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
        help="Regenerate clean audio even if a CleanVariant already exists",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Print detected explicit words and splice windows without running Demucs or writing files/DB",
    )
    parser.add_argument(
        "--pad-ms",
        type=int,
        default=DEFAULT_PAD_MS,
        help=f"Padding in milliseconds before/after each explicit word (default: {DEFAULT_PAD_MS})",
    )
    parser.add_argument(
        "--fade-ms",
        type=int,
        default=DEFAULT_FADE_MS,
        help=f"Smooth cosine crossfade duration in milliseconds (default: {DEFAULT_FADE_MS})",
    )
    parser.add_argument(
        "--bitrate",
        type=str,
        default=DEFAULT_OPUS_BITRATE,
        help=f"Opus output bitrate (default: {DEFAULT_OPUS_BITRATE})",
    )
    parser.add_argument(
        "--model",
        type=str,
        default=DEFAULT_DEMUCS_MODEL,
        help=f"Demucs model name (default: {DEFAULT_DEMUCS_MODEL})",
    )
    parser.add_argument(
        "--device",
        type=str,
        default="auto",
        choices=["auto", "cuda", "cpu"],
        help="Compute device (default: auto -> CUDA if available, else CPU)",
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    if args.limit is not None and args.limit <= 0:
        print("Error: --limit must be a positive integer.", file=sys.stderr)
        return 2
    if args.pad_ms < 0:
        print("Error: --pad-ms must be >= 0.", file=sys.stderr)
        return 2
    if args.fade_ms < 0:
        print("Error: --fade-ms must be >= 0.", file=sys.stderr)
        return 2

    rules: list[ExplicitRule] = load_explicit_wordlist(args.wordlist)
    if not rules:
        print(f"Error: wordlist {args.wordlist} contains no active rules.", file=sys.stderr)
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
                "No eligible explicit tracks to process "
                "(all matching tracks already have a CleanVariant or none match the filter)."
            )
            return 0

        # Pre-check lyrics & explicit word windows before loading Demucs weights.
        plan: list[tuple[CandidateTrack, list[SpliceWindow] | None, str | None]] = []
        actionable_count = 0
        for track in candidates:
            if not has_word_timings(track.synced_lrc):
                plan.append(
                    (
                        track,
                        None,
                        "missing word-level timestamps (run scripts/lyrics/align-lyrics.py first)",
                    )
                )
                continue

            words = parse_enhanced_lrc_words(track.synced_lrc or "")
            matches = find_explicit_word_matches(words, rules)
            if not matches:
                plan.append((track, None, "no explicit words matched wordlist in word-timed LRC"))
                continue

            duration_ms = (
                int(round(track.duration_seconds * 1000.0)) if track.duration_seconds > 0 else None
            )
            windows = compute_splice_windows(matches, pad_ms=args.pad_ms, duration_ms=duration_ms)
            if not windows:
                plan.append((track, None, "no non-empty splice windows computed"))
                continue

            plan.append((track, windows, None))
            actionable_count += 1

        if args.dry_run:
            print(
                f"hum Clean-Audio Stem Splicer | DRY RUN | Candidates: {total} "
                f"| Actionable: {actionable_count} | pad={args.pad_ms}ms | fade={args.fade_ms}ms",
                flush=True,
            )
            ready = 0
            skipped = 0
            for idx, (track, windows, skip_reason) in enumerate(plan, start=1):
                label = f"{track.artist} - {track.title}"
                if windows is None:
                    skipped += 1
                    print(f"[{idx}/{total}] SKIPPED · {label} ({skip_reason})", flush=True)
                    continue
                ready += 1
                total_words = sum(len(w.matched_words) for w in windows)
                print(
                    f"[{idx}/{total}] DRY-OK · {label} "
                    f"({total_words} explicit words in {len(windows)} splice windows)",
                    flush=True,
                )
                print(f"    {describe_windows(windows)}", flush=True)
            print(
                f"\nSummary: ready={ready}, skipped={skipped} (dry-run: Demucs not invoked, no files or DB written)",
                flush=True,
            )
            return 0

        if actionable_count == 0:
            for idx, (track, _windows, skip_reason) in enumerate(plan, start=1):
                print(
                    f"[{idx}/{total}] SKIPPED · {track.artist} - {track.title} ({skip_reason})",
                    flush=True,
                )
            print("\nSummary: generated=0, skipped=" + str(total) + ", errors=0", flush=True)
            return 0

        # Defer heavy PyTorch/Demucs imports until we know there is real separation work.
        os.environ.setdefault("TQDM_DISABLE", "1")
        warnings.filterwarnings("ignore", category=UserWarning)
        warnings.filterwarnings("ignore", category=FutureWarning)
        import torch
        from demucs.pretrained import get_model

        if args.device == "auto":
            device = "cuda" if torch.cuda.is_available() else "cpu"
        else:
            device = args.device

        print(
            f"hum Clean-Audio Stem Splicer | Device: {device} (PyTorch {torch.__version__}) "
            f"| Model: {args.model} | Tracks: {actionable_count}/{total} "
            f"| pad={args.pad_ms}ms | fade={args.fade_ms}ms | bitrate={args.bitrate}",
            flush=True,
        )

        load_t0 = time.perf_counter()
        model = get_model(args.model)
        model.to(device)
        model.eval()
        sample_rate = int(getattr(model, "samplerate", 44100))
        print(
            f"Demucs model '{args.model}' loaded in {time.perf_counter() - load_t0:.1f}s "
            f"(samplerate={sample_rate} Hz).",
            flush=True,
        )

        generated_count = 0
        skipped_count = 0
        error_count = 0
        elapsed_per_track: list[float] = []
        remaining_actionable = actionable_count

        for idx, (track, windows, skip_reason) in enumerate(plan, start=1):
            if controller.stop_requested:
                break

            label = f"{track.artist} - {track.title}"
            if windows is None:
                skipped_count += 1
                print(f"[{idx}/{total}] SKIPPED · {label} ({skip_reason})", flush=True)
                continue

            t0 = time.perf_counter()
            remaining_actionable -= 1
            try:
                audio_path = resolve_contained_audio_path(
                    track.library_root_path, track.relative_path
                )
                original_stereo = decode_audio_stereo_readonly(audio_path, sample_rate)
                actual_duration_ms = int(round((original_stereo.shape[1] / sample_rate) * 1000.0))

                # Re-clamp windows to exact decoded duration.
                clamped_windows = [
                    SpliceWindow(
                        start_ms=min(w.start_ms, actual_duration_ms),
                        end_ms=min(w.end_ms, actual_duration_ms),
                        matched_words=w.matched_words,
                    )
                    for w in windows
                    if min(w.end_ms, actual_duration_ms) > min(w.start_ms, actual_duration_ms)
                ]
                if not clamped_windows:
                    skipped_count += 1
                    print(
                        f"[{idx}/{total}] SKIPPED · {label} "
                        "(all explicit splice windows fell beyond decoded audio duration; refusing to write uncleaned copy)",
                        flush=True,
                    )
                    continue

                instrumental_stereo = separate_instrumental_stem(model, original_stereo, device)
                spliced_stereo = splice_instrumental_stem(
                    original_stereo,
                    instrumental_stereo,
                    sample_rate,
                    clamped_windows,
                    fade_ms=args.fade_ms,
                )

                out_filename = validate_generated_audio_filename(f"{track.track_id}.opus")
                out_path = args.output_dir / out_filename
                size_bytes = encode_stereo_to_opus_atomic(
                    spliced_stereo,
                    sample_rate,
                    out_path,
                    bitrate=args.bitrate,
                )
                upsert_generated_clean_variant(conn, track.track_id, out_filename)
                generated_count += 1

                elapsed = time.perf_counter() - t0
                elapsed_per_track.append(elapsed)
                avg_s = sum(elapsed_per_track) / len(elapsed_per_track)
                eta = format_eta(avg_s * remaining_actionable)
                total_words = sum(len(w.matched_words) for w in clamped_windows)
                print(
                    f"[{idx}/{total}] {elapsed:.1f}s · avg {avg_s:.1f}s/track · ETA {eta} · "
                    f"CLEANED · {label} ({total_words} words, {len(clamped_windows)} windows, "
                    f"{size_bytes / 1024:.0f} KB -> {out_filename})",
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
                eta = format_eta(avg_s * remaining_actionable)
                print(
                    f"[{idx}/{total}] {elapsed:.1f}s · ETA {eta} · ERROR · {label} ({exc})",
                    file=sys.stderr,
                    flush=True,
                )

        print(
            f"\nSummary: generated={generated_count}, skipped={skipped_count}, errors={error_count}",
            flush=True,
        )
        if controller.stop_requested:
            print(
                "Interrupted cleanly. Resume anytime with the same command — "
                "tracks with an existing CleanVariant are skipped automatically.",
                flush=True,
            )
            return 130
        return 0 if error_count == 0 else 1
    finally:
        conn.close()


if __name__ == "__main__":
    raise SystemExit(main())
