#!/usr/bin/env python3
"""Prepare a compact muted looping MP4 hero video for a hum ArtistMedia entry (Ticket 074).

Reads any local source video strictly read-only via sandboxed FFmpeg
(`shell=False`, `-protocol_whitelist file`, explicit `-format_whitelist` allowlist),
trims a 6-8s segment, strips audio (`-an`), encodes compact H.264/HEVC <= 1080p
with `+faststart` for instant HTTP 206 byte-range looping on iOS and Desktop Web,
stores it safely under `data/artist-media/<artistSlug>/hero_video-<hash>.mp4`,
and optionally registers `hero_video_path` in SQLite `artist_media` with WAL + busy_timeout.

Usage:
  python scripts/artist-media/prepare-hero-video.py --artist "blink-182" --input clip.mp4
  python scripts/artist-media/prepare-hero-video.py --artist "Daft Punk" --input live.mkv --start 12.5 --duration 7 --codec hevc --update-db
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import math
import os
import re
import secrets
import sqlite3
import subprocess
import sys
import unicodedata
from pathlib import Path
from typing import Sequence

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent.parent
DEFAULT_MEDIA_DIR = REPO_ROOT / "data" / "artist-media"
DEFAULT_DB_PATH = REPO_ROOT / "apps" / "server" / "hum.sqlite"

# Restrict FFmpeg demuxers to explicit local video containers (coding-standards.md).
VIDEO_FORMAT_WHITELIST = (
    "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpeg,mpegts,flv,asf,ogg"
)
DEFAULT_START_SECONDS = 0.0
DEFAULT_DURATION_SECONDS = 7.0
MIN_DURATION_SECONDS = 1.0
MAX_DURATION_SECONDS = 15.0
DEFAULT_MAX_SIZE_MB = 25.0
DEFAULT_FFMPEG_TIMEOUT_S = 180.0

WINDOWS_RESERVED_NAMES = frozenset(
    {
        "CON",
        "PRN",
        "AUX",
        "NUL",
        *(f"COM{i}" for i in range(1, 10)),
        *(f"LPT{i}" for i in range(1, 10)),
    }
)


def normalize_artist_key(raw_artist: str) -> str:
    """Mirror @hum/domain normalizeArtistKey for deterministic SQLite & directory keys."""
    nfkd = unicodedata.normalize("NFKD", raw_artist)
    without_diacritics = "".join(ch for ch in nfkd if not unicodedata.combining(ch))
    folded = (
        without_diacritics.replace("\u2018", "'")
        .replace("\u2019", "'")
        .replace("\u2032", "'")
        .replace("`", "'")
        .replace("\u201c", '"')
        .replace("\u201d", '"')
        .replace("\u2013", "-")
        .replace("\u2014", "-")
        .lower()
        .replace("&", " and ")
        .replace("+", " and ")
        .replace("'", "")
    )
    cleaned = re.sub(r"[^\w]+", " ", folded, flags=re.UNICODE).replace("_", " ")
    return re.sub(r"\s+", " ", cleaned).strip()


def compute_artist_dir_slug(artist_key: str) -> str:
    if not artist_key:
        raise ValueError("Artist name must not normalize to empty.")
    return hashlib.sha256(artist_key.encode("utf-8")).hexdigest()[:24]


def assert_safe_path_segment(segment: str) -> None:
    if not segment or segment in {".", ".."} or "/" in segment or "\\" in segment or "\x00" in segment:
        raise ValueError(f"Unsafe path segment: {segment!r}")
    base = segment.rstrip(". ").split(".")[0].upper()
    if base in WINDOWS_RESERVED_NAMES:
        raise ValueError(f"Windows reserved filename segment: {segment!r}")


def assert_contained(root_dir: Path, target_path: Path) -> Path:
    root_resolved = root_dir.resolve()
    target_resolved = target_path.resolve()
    try:
        target_resolved.relative_to(root_resolved)
    except ValueError as exc:
        raise ValueError(f"Path escapes containment root {root_resolved}: {target_resolved}") from exc
    if target_resolved == root_resolved:
        raise ValueError("Target path must be strictly inside root directory.")
    return target_resolved


def build_ffmpeg_command(
    *,
    ffmpeg_path: str,
    input_path: Path,
    output_path: Path,
    start_seconds: float,
    duration_seconds: float,
    codec: str,
    crf: int,
    max_width: int,
    max_height: int,
) -> list[str]:
    scale_filter = (
        f"scale='min({max_width},iw)':'min({max_height},ih)':force_original_aspect_ratio=decrease,"
        "scale=trunc(iw/2)*2:trunc(ih/2)*2"
    )
    cmd = [
        ffmpeg_path,
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        VIDEO_FORMAT_WHITELIST,
        "-ss",
        f"{start_seconds:.3f}",
        "-i",
        str(input_path),
        "-t",
        f"{duration_seconds:.3f}",
        "-an",
        "-sn",
        "-dn",
        "-map_metadata",
        "-1",
        "-vf",
        scale_filter,
        "-pix_fmt",
        "yuv420p",
    ]
    if codec == "hevc":
        cmd.extend(["-c:v", "libx265", "-tag:v", "hvc1", "-preset", "medium", "-crf", str(crf)])
    else:
        cmd.extend(
            [
                "-c:v",
                "libx264",
                "-profile:v",
                "high",
                "-level:v",
                "4.1",
                "-preset",
                "medium",
                "-crf",
                str(crf),
            ]
        )
    cmd.extend(["-movflags", "+faststart", "-f", "mp4", str(output_path)])
    return cmd


def open_wal_database(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(str(db_path), timeout=5.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    return conn


def register_hero_video_in_db(
    db_path: Path,
    *,
    artist_key: str,
    display_name: str,
    relative_path: str,
) -> None:
    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
    conn = open_wal_database(db_path)
    try:
        conn.execute(
            """
            INSERT INTO artist_media (
              artist_key, display_name, hero_video_path, source, manual_override, updated_at
            ) VALUES (?, ?, ?, 'manual', 1, ?)
            ON CONFLICT(artist_key) DO UPDATE SET
              display_name = COALESCE(NULLIF(TRIM(artist_media.display_name), ''), excluded.display_name),
              hero_video_path = excluded.hero_video_path,
              source = 'manual',
              manual_override = 1,
              updated_at = excluded.updated_at
            """,
            (artist_key, display_name, relative_path, now_iso),
        )
        conn.commit()
    finally:
        conn.close()


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Trim & transcode a local video into a compact muted looping MP4 hero for hum."
    )
    parser.add_argument("--artist", required=True, help="Artist display name (e.g. 'blink-182')")
    parser.add_argument("--input", required=True, type=Path, help="Read-only source video path")
    parser.add_argument(
        "--media-dir",
        type=Path,
        default=DEFAULT_MEDIA_DIR,
        help="Destination ArtistMedia directory (default: data/artist-media)",
    )
    parser.add_argument(
        "--db",
        type=Path,
        default=DEFAULT_DB_PATH,
        help="Path to hum.sqlite (used when --update-db is set)",
    )
    parser.add_argument(
        "--update-db",
        action="store_true",
        help="Register the resulting hero_video_path in SQLite artist_media (manual_override = 1)",
    )
    parser.add_argument(
        "--start",
        type=float,
        default=DEFAULT_START_SECONDS,
        help="Start offset in seconds (default: 0.0)",
    )
    parser.add_argument(
        "--duration",
        type=float,
        default=DEFAULT_DURATION_SECONDS,
        help="Loop duration in seconds, 1.0..15.0 (default: 7.0)",
    )
    parser.add_argument(
        "--codec",
        choices=("h264", "hevc"),
        default="h264",
        help="Video codec (default: h264 for universal iOS & Desktop browser playback)",
    )
    parser.add_argument("--crf", type=int, default=24, help="FFmpeg CRF quality 16..34 (default: 24)")
    parser.add_argument("--max-width", type=int, default=1920, help="Maximum width (default: 1920)")
    parser.add_argument("--max-height", type=int, default=1080, help="Maximum height (default: 1080)")
    parser.add_argument(
        "--max-size-mb",
        type=float,
        default=DEFAULT_MAX_SIZE_MB,
        help="Maximum allowed output file size in MiB (default: 25.0)",
    )
    parser.add_argument("--ffmpeg", type=str, default="ffmpeg", help="FFmpeg binary path")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate inputs and print the FFmpeg command without encoding or modifying SQLite",
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)

    display_name = args.artist.strip()
    artist_key = normalize_artist_key(display_name)
    if not display_name or not artist_key:
        print("Error: --artist must be a non-empty artist name.", file=sys.stderr)
        return 2
    if not math.isfinite(args.start) or args.start < 0:
        print("Error: --start must be a finite number >= 0.", file=sys.stderr)
        return 2
    if not math.isfinite(args.duration) or not (
        MIN_DURATION_SECONDS <= args.duration <= MAX_DURATION_SECONDS
    ):
        print(
            f"Error: --duration must be between {MIN_DURATION_SECONDS} and {MAX_DURATION_SECONDS}s.",
            file=sys.stderr,
        )
        return 2
    if not (16 <= args.crf <= 34):
        print("Error: --crf must be between 16 and 34.", file=sys.stderr)
        return 2
    if args.max_width < 128 or args.max_height < 128:
        print("Error: --max-width and --max-height must be >= 128.", file=sys.stderr)
        return 2
    if not math.isfinite(args.max_size_mb) or args.max_size_mb <= 0:
        print("Error: --max-size-mb must be a finite number > 0.", file=sys.stderr)
        return 2

    input_path = args.input.resolve()
    if not input_path.is_file():
        print(f"Error: source video file not found: {input_path}", file=sys.stderr)
        return 2

    dir_slug = compute_artist_dir_slug(artist_key)
    assert_safe_path_segment(dir_slug)

    media_root = args.media_dir.resolve()
    artist_dir = media_root / dir_slug
    temp_name = f".hero_video.{secrets.token_hex(6)}.tmp.mp4"
    assert_safe_path_segment(temp_name)
    temp_path = artist_dir / temp_name

    if temp_path.resolve() == input_path:
        print("Error: output path must not overwrite source input file.", file=sys.stderr)
        return 2

    cmd = build_ffmpeg_command(
        ffmpeg_path=args.ffmpeg,
        input_path=input_path,
        output_path=temp_path,
        start_seconds=args.start,
        duration_seconds=args.duration,
        codec=args.codec,
        crf=args.crf,
        max_width=args.max_width,
        max_height=args.max_height,
    )

    if args.dry_run:
        print(f"[DRY RUN] artist_key={artist_key!r} dir_slug={dir_slug}")
        print(f"[DRY RUN] command: {' '.join(cmd)}")
        return 0

    if artist_dir.is_symlink():
        print("Error: destination artist directory must not be a symlink.", file=sys.stderr)
        return 2
    artist_dir.mkdir(parents=True, exist_ok=True)
    assert_contained(media_root, artist_dir)
    assert_contained(media_root, temp_path)

    try:
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            shell=False,
            check=False,
            timeout=DEFAULT_FFMPEG_TIMEOUT_S,
        )
        if proc.returncode != 0:
            err_msg = proc.stderr.decode("utf-8", errors="replace").strip()
            raise RuntimeError(f"FFmpeg transcode failed (code {proc.returncode}): {err_msg}")

        data = temp_path.read_bytes()
        max_bytes = int(args.max_size_mb * 1024 * 1024)
        if len(data) < 12 or data[4:8] != b"ftyp":
            raise RuntimeError("Encoded output failed MP4 ftyp header validation.")
        if len(data) > max_bytes:
            raise RuntimeError(
                f"Encoded hero video ({len(data) / (1024 * 1024):.2f} MiB) exceeds max size "
                f"({args.max_size_mb:.1f} MiB). Try increasing --crf or lowering --duration."
            )

        content_hash = hashlib.sha256(data).hexdigest()
        final_name = f"hero_video-{content_hash[:16]}.mp4"
        assert_safe_path_segment(final_name)
        final_path = artist_dir / final_name
        assert_contained(media_root, final_path)
        if final_path.resolve() == input_path:
            raise RuntimeError("Output path collides with read-only source input file.")

        os.replace(temp_path, final_path)
        relative_path = f"{dir_slug}/{final_name}"

        if args.update_db:
            register_hero_video_in_db(
                args.db.resolve(),
                artist_key=artist_key,
                display_name=display_name,
                relative_path=relative_path,
            )

        print(
            f"Prepared hero video for {display_name!r} -> {relative_path} "
            f"({len(data) / (1024 * 1024):.2f} MiB, {args.codec}, {args.duration:.1f}s)"
        )
        if args.update_db:
            print(f"Registered in SQLite ({args.db}) with manual_override = 1.")
        return 0
    except Exception as exc:  # noqa: BLE001
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    finally:
        if temp_path.exists():
            try:
                temp_path.unlink()
            except OSError:
                pass


if __name__ == "__main__":
    raise SystemExit(main())
