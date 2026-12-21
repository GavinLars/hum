"""Unit tests for hum's local AI instrumental-stem clean audio splicer (Ticket 050).

Run with:
  python -m unittest scripts/clean-audio/test_clean_audio.py
  .venv-clean-audio\\Scripts\\python.exe -m unittest scripts/clean-audio/test_clean_audio.py
"""

from __future__ import annotations

import math
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from clean_audio import query_candidate_tracks  # noqa: E402
from stem_splice import (  # noqa: E402
    ExplicitWordMatch,
    SpliceWindow,
    build_splice_mask,
    compute_splice_windows,
    find_explicit_word_matches,
    has_word_timings,
    load_explicit_wordlist,
    open_wal_database,
    parse_enhanced_lrc_words,
    resolve_contained_audio_path,
    splice_instrumental_stem,
    upsert_generated_clean_variant,
    validate_generated_audio_filename,
)


def _has_numpy() -> bool:
    try:
        import numpy  # noqa: F401

        return True
    except ImportError:
        return False


def _create_test_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE library_roots (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            path TEXT NOT NULL,
            kind TEXT NOT NULL,
            created_at TEXT NOT NULL
        );

        CREATE TABLE tracks (
            id TEXT PRIMARY KEY,
            library_root_id TEXT NOT NULL REFERENCES library_roots(id) ON DELETE CASCADE,
            relative_path TEXT NOT NULL,
            title TEXT NOT NULL,
            artist TEXT,
            album_artist TEXT,
            duration_seconds REAL NOT NULL DEFAULT 180.0,
            missing INTEGER NOT NULL DEFAULT 0,
            content_rating TEXT NOT NULL DEFAULT 'unknown'
        );

        CREATE TABLE track_lyrics (
            track_id TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
            status TEXT NOT NULL,
            synced_lrc TEXT
        );

        CREATE TABLE clean_variants (
            track_id TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
            kind TEXT NOT NULL CHECK (kind IN ('linked_track', 'generated_audio')),
            linked_track_id TEXT REFERENCES tracks(id) ON DELETE CASCADE,
            generated_audio_path TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            CHECK (
                (kind = 'linked_track' AND linked_track_id IS NOT NULL AND linked_track_id != track_id AND generated_audio_path IS NULL)
                OR
                (kind = 'generated_audio' AND generated_audio_path IS NOT NULL AND TRIM(generated_audio_path) != '' AND linked_track_id IS NULL)
            )
        );
        """
    )


class WordWindowExtractionTests(unittest.TestCase):
    def test_line_only_lrc_is_detected_as_lacking_word_timings(self) -> None:
        line_only = "[00:10.00] Hello world\n[00:14.50] This is fucking loud\n"
        self.assertFalse(has_word_timings(line_only))
        self.assertEqual(parse_enhanced_lrc_words(line_only), [])

    def test_parses_enhanced_lrc_words_and_offset(self) -> None:
        lrc = (
            "[ar:Test Artist]\n"
            "[offset:100]\n"
            "[00:10.10] <00:10.10>I <00:10.40>don't <00:10.80>give <00:11.10>a <00:11.30>fuck, <00:11.80>\n"
            "[00:12.50] <00:12.50>Classic <00:13.00>peacock <00:13.60>shit! <00:14.10>\n"
        )
        self.assertTrue(has_word_timings(lrc))
        words = parse_enhanced_lrc_words(lrc)
        self.assertEqual(len(words), 8)
        # Offset of +100ms shifts timestamps earlier by 100ms (matching lrc_format.py).
        self.assertEqual(words[0].text, "I")
        self.assertEqual(words[0].start_ms, 10_000)
        self.assertEqual(words[0].end_ms, 10_300)
        self.assertEqual(words[4].text, "fuck,")
        self.assertEqual(words[4].start_ms, 11_200)
        self.assertEqual(words[4].end_ms, 11_700)
        self.assertEqual(words[7].text, "shit!")
        self.assertEqual(words[7].start_ms, 13_500)
        self.assertEqual(words[7].end_ms, 14_000)

    def test_wordlist_matches_profanity_without_scunthorpe_false_positives(self) -> None:
        rules = load_explicit_wordlist(SCRIPT_DIR / "explicit_words.txt")
        lrc = (
            "[00:01.00] <00:01.00>Classic <00:01.40>assassin <00:01.80>cocktail <00:02.20>peacock "
            "<00:02.60>dickens <00:03.00>shutter <00:03.40>shirt <00:03.80>bass <00:04.20>\n"
            "[00:05.00] <00:05.00>What <00:05.20>the <00:05.40>fuckin\u2019 <00:05.90>bullshit, "
            "<00:06.50>motherfucker! <00:07.20>\n"
        )
        words = parse_enhanced_lrc_words(lrc)
        matches = find_explicit_word_matches(words, rules)
        self.assertEqual([m.text for m in matches], ["fuckin\u2019", "bullshit,", "motherfucker!"])
        self.assertEqual([(m.start_ms, m.end_ms) for m in matches], [(5400, 5900), (5900, 6500), (6500, 7200)])

    def test_overlapping_and_touching_windows_merge_cleanly(self) -> None:
        matches = [
            ExplicitWordMatch(text="fuck", start_ms=5_000, end_ms=5_400, matched_rule="fuck"),
            # Starts 40ms later -> with pad_ms=30, [4970, 5430] and [5410, 5830] overlap!
            ExplicitWordMatch(text="shit", start_ms=5_440, end_ms=5_800, matched_rule="shit"),
            # Distinct later word
            ExplicitWordMatch(text="bitch", start_ms=10_000, end_ms=10_500, matched_rule="bitch"),
        ]
        windows = compute_splice_windows(matches, pad_ms=30, duration_ms=10_510)
        self.assertEqual(len(windows), 2)
        self.assertEqual(
            windows[0],
            SpliceWindow(start_ms=4_970, end_ms=5_830, matched_words=("fuck", "shit")),
        )
        # Second window end is clamped to duration_ms=10510.
        self.assertEqual(
            windows[1],
            SpliceWindow(start_ms=9_970, end_ms=10_510, matched_words=("bitch",)),
        )


@unittest.skipUnless(_has_numpy(), "numpy is required for crossfade envelope tests")
class CrossfadeStemSpliceTests(unittest.TestCase):
    def test_crossfade_envelope_is_smooth_bounded_and_preserves_instrumental_continuity(self) -> None:
        import numpy as np

        sample_rate = 44_100
        duration_sec = 2.0
        num_samples = int(sample_rate * duration_sec)
        t = np.arange(num_samples, dtype=np.float32) / sample_rate

        # Instrumental beat: continuous 220 Hz sine at 0.45 amplitude (never silent).
        beat = 0.45 * np.sin(2.0 * math.pi * 220.0 * t)
        # Vocal: 880 Hz sine at 0.35 amplitude present in original mix.
        vocal = 0.35 * np.sin(2.0 * math.pi * 880.0 * t)
        original_mix = np.stack([beat + vocal, beat + vocal], axis=0).astype(np.float32)
        instrumental_stem = np.stack([beat, beat], axis=0).astype(np.float32)

        windows = [SpliceWindow(start_ms=800, end_ms=1200, matched_words=("fuck",))]
        mask = build_splice_mask(num_samples, sample_rate, windows, fade_ms=30)

        # Mask bounds: strictly in [0.0, 1.0].
        self.assertGreaterEqual(float(mask.min()), 0.0)
        self.assertLessEqual(float(mask.max()), 1.0)

        # Outside window + fade (e.g. 0..700ms and 1300..2000ms): mask is exactly 0.0.
        self.assertTrue(np.all(mask[: int(0.70 * sample_rate)] == 0.0))
        self.assertTrue(np.all(mask[int(1.30 * sample_rate) :] == 0.0))

        # Inside window [800ms, 1200ms]: mask is exactly 1.0 (100% instrumental).
        s_start = int(0.80 * sample_rate)
        s_end = int(1.20 * sample_rate)
        self.assertTrue(np.all(mask[s_start:s_end] == 1.0))

        # Continuity check: maximum sample-to-sample derivative across fade is tiny (no clicks).
        fade_samples = int(round(0.030 * sample_rate))
        expected_max_step = (math.pi / (2.0 * fade_samples)) * 1.15
        self.assertLessEqual(float(np.max(np.abs(np.diff(mask)))), expected_max_step)

        spliced = splice_instrumental_stem(
            original_mix, instrumental_stem, sample_rate, windows, fade_ms=30
        )
        self.assertEqual(spliced.shape, original_mix.shape)
        # Zero clipping.
        self.assertLessEqual(float(np.max(np.abs(spliced))), 1.0)
        # Outside edit window + fade, output is bit-for-bit identical to original_mix.
        np.testing.assert_array_equal(spliced[:, : int(0.70 * sample_rate)], original_mix[:, : int(0.70 * sample_rate)])
        # Inside edit window, output equals instrumental_stem (vocal dropped, beat 100% continuous, zero dead silence).
        np.testing.assert_allclose(spliced[:, s_start:s_end], instrumental_stem[:, s_start:s_end], atol=1e-6)
        rms_in_window = float(np.sqrt(np.mean(spliced[:, s_start:s_end] ** 2)))
        self.assertGreater(rms_in_window, 0.25)

    def test_handles_small_demucs_sample_length_rounding_difference(self) -> None:
        import numpy as np

        orig = np.full((2, 44_100), 0.5, dtype=np.float32)
        inst = np.full((2, 44_096), 0.25, dtype=np.float32)
        windows = [SpliceWindow(start_ms=200, end_ms=400, matched_words=("shit",))]
        out = splice_instrumental_stem(orig, inst, 44_100, windows, fade_ms=25)
        self.assertEqual(out.shape, orig.shape)
        self.assertAlmostEqual(float(out[0, int(0.30 * 44_100)]), 0.25, places=5)


class SqliteAndContainmentTests(unittest.TestCase):
    def test_sqlite_clean_variants_upsert_and_incremental_skip(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            db_path = Path(tmpdir) / "hum.sqlite"
            raw_conn = sqlite3.connect(str(db_path))
            _create_test_schema(raw_conn)
            raw_conn.execute(
                "INSERT INTO library_roots VALUES ('root-1', 'Music', ?, 'watched', '2026-01-01T00:00:00.000Z')",
                (tmpdir,),
            )
            raw_conn.execute(
                "INSERT INTO tracks VALUES ('trk-1', 'root-1', 'song.opus', 'Explicit Track', 'Artist A', NULL, 120.0, 0, 'explicit')"
            )
            raw_conn.execute(
                "INSERT INTO tracks VALUES ('trk-2', 'root-1', 'clean.opus', 'Clean Track', 'Artist A', NULL, 120.0, 0, 'clean')"
            )
            raw_conn.execute(
                "INSERT INTO track_lyrics VALUES ('trk-1', 'found', '[00:01.00] <00:01.00>fuck <00:01.50>')"
            )
            raw_conn.commit()
            raw_conn.close()

            conn = open_wal_database(db_path)
            try:
                mode = conn.execute("PRAGMA journal_mode;").fetchone()[0]
                self.assertEqual(str(mode).lower(), "wal")

                # Initially trk-1 is eligible.
                candidates = query_candidate_tracks(
                    conn, artist=None, track_id=None, limit=None, force=False
                )
                self.assertEqual([c.track_id for c in candidates], ["trk-1"])

                # Upsert generated_audio CleanVariant.
                upsert_generated_clean_variant(
                    conn, "trk-1", "trk-1.opus", now_iso="2026-12-21T10:00:00.000Z"
                )
                row = conn.execute(
                    "SELECT track_id, kind, linked_track_id, generated_audio_path, created_at, updated_at FROM clean_variants WHERE track_id = 'trk-1'"
                ).fetchone()
                self.assertEqual(row["kind"], "generated_audio")
                self.assertIsNone(row["linked_track_id"])
                self.assertEqual(row["generated_audio_path"], "trk-1.opus")
                self.assertEqual(row["created_at"], "2026-12-21T10:00:00.000Z")

                # Incremental run skips trk-1 now, unless --force is set.
                self.assertEqual(
                    query_candidate_tracks(conn, artist=None, track_id=None, limit=None, force=False),
                    [],
                )
                forced = query_candidate_tracks(
                    conn, artist=None, track_id=None, limit=None, force=True
                )
                self.assertEqual([c.track_id for c in forced], ["trk-1"])

                # Re-upserting preserves created_at and updates updated_at.
                upsert_generated_clean_variant(
                    conn, "trk-1", "trk-1.opus", now_iso="2026-12-21T11:00:00.000Z"
                )
                row2 = conn.execute(
                    "SELECT created_at, updated_at FROM clean_variants WHERE track_id = 'trk-1'"
                ).fetchone()
                self.assertEqual(row2["created_at"], "2026-12-21T10:00:00.000Z")
                self.assertEqual(row2["updated_at"], "2026-12-21T11:00:00.000Z")
            finally:
                conn.close()

    def test_rejects_path_traversal_and_unsafe_generated_filenames(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir) / "music"
            root.mkdir()
            secret = Path(tmpdir) / "secret.opus"
            secret.write_bytes(b"secret")
            with self.assertRaises(ValueError):
                resolve_contained_audio_path(str(root), "../secret.opus")

        for bad in (
            "../evil.opus",
            "sub/file.opus",
            "sub\\file.opus",
            ".hidden.opus",
            "",
            "CON.opus",
            "nul .opus",
            "LPT1.opus",
            "C:evil.opus",
            "bad\nname.opus",
            "bad\x00.opus",
            "trailing-dot.opus.",
        ):
            with self.assertRaises(ValueError, msg=f"Expected rejection for {bad!r}"):
                validate_generated_audio_filename(bad)


if __name__ == "__main__":
    unittest.main()
