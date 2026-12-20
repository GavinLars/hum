"""Unit tests for scripts/lyrics/lrc_format.py and path containment in align-lyrics.py.

Run with:
  .venv-lyrics\\Scripts\\python.exe -m unittest scripts/lyrics/test_lrc_format.py -v
"""

from __future__ import annotations

import importlib.util
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from lrc_format import (  # noqa: E402
    AlignedLine,
    AlignedWord,
    SyncedLineInput,
    build_aligned_line,
    format_enhanced_lrc,
    format_lrc_timestamp,
    group_lines_into_chunks,
    has_word_timings,
    map_aligned_words_to_tokens,
    parse_synced_lrc,
    validate_aligned_lrc,
)

# Load align-lyrics.py module (hyphenated filename) to test path containment helper.
_align_spec = importlib.util.spec_from_file_location("align_lyrics", SCRIPT_DIR / "align-lyrics.py")
assert _align_spec is not None and _align_spec.loader is not None
_align_mod = importlib.util.module_from_spec(_align_spec)
sys.modules["align_lyrics"] = _align_mod
_align_spec.loader.exec_module(_align_mod)


class LrcFormatTests(unittest.TestCase):
    def test_format_lrc_timestamp_centisecond_rounding(self) -> None:
        self.assertEqual(format_lrc_timestamp(0), "00:00.00")
        self.assertEqual(format_lrc_timestamp(10_504), "00:10.50")
        self.assertEqual(format_lrc_timestamp(10_506), "00:10.51")
        self.assertEqual(format_lrc_timestamp(65_999), "01:06.00")
        self.assertEqual(format_lrc_timestamp(-250), "00:00.00")

    def test_parse_synced_lrc_handles_offset_multitimestamp_and_breaks(self) -> None:
        raw = "\ufeff[ti:Test Track]\r\n[offset:500]\r\n[00:10.50][00:30.50]Repeated line\r\n[00:15.50]\r\n[00:20.50]Middle line\r\n"
        parsed = parse_synced_lrc(raw)
        self.assertFalse(parsed.has_word_timings)
        self.assertEqual(parsed.metadata_lines, ("[ti:Test Track]",))
        self.assertEqual(
            [(ln.start_ms, ln.end_ms, ln.text) for ln in parsed.lines],
            [
                (10_000, 15_000, "Repeated line"),
                (20_000, 30_000, "Middle line"),
                (30_000, None, "Repeated line"),
            ],
        )

    def test_group_lines_into_chunks_splits_on_duration_and_instrumental_gaps(self) -> None:
        lines = [
            SyncedLineInput(start_ms=10_000, end_ms=13_000, text="Line one"),
            SyncedLineInput(start_ms=13_500, end_ms=16_000, text="Line two"),
            # 14s instrumental gap -> forces new chunk
            SyncedLineInput(start_ms=30_000, end_ms=33_000, text="After solo"),
            SyncedLineInput(start_ms=34_000, end_ms=60_000, text="Long bridge"),
        ]
        chunks = group_lines_into_chunks(lines, track_duration_ms=180_000)
        self.assertEqual(chunks, [[0, 1], [2], [3]])

    def test_map_aligned_words_preserves_contractions_and_interpolates_unmatched(self) -> None:
        original = ["I", "don't", "stop,", "yeah!"]
        model_words = [
            ("I", 10.10, 10.25),
            ("don", 10.30, 10.45),
            ("'t", 10.45, 10.60),
            ("stop", 10.70, 11.10),
        ]
        mapped = map_aligned_words_to_tokens(original, model_words, 10_000, 12_000)
        self.assertEqual([w.text for w in mapped], original)
        self.assertEqual(mapped[1].start_ms, 10_300)
        self.assertEqual(mapped[1].end_ms, 10_600)
        self.assertTrue(mapped[1].acoustically_aligned)
        self.assertFalse(mapped[3].acoustically_aligned)
        self.assertGreaterEqual(mapped[3].start_ms, mapped[2].end_ms)

    def test_format_and_validate_enhanced_lrc_roundtrip(self) -> None:
        orig_lines = [
            SyncedLineInput(start_ms=10_000, end_ms=13_000, text="Back in black"),
            SyncedLineInput(start_ms=13_500, end_ms=16_500, text="I hit the sack"),
        ]
        line0 = build_aligned_line(
            line_start_ms=10_000,
            line_max_end_ms=13_000,
            line_text="Back in black",
            raw_words=[
                AlignedWord("Back", 10_120, 10_450, True),
                AlignedWord("in", 10_480, 10_700, True),
                AlignedWord("black", 10_750, 11_400, True),
            ],
        )
        line1 = build_aligned_line(
            line_start_ms=13_500,
            line_max_end_ms=16_500,
            line_text="I hit the sack",
            raw_words=[
                AlignedWord("I", 13_600, 13_750, True),
                AlignedWord("hit", 13_800, 14_100, True),
                AlignedWord("the", 14_120, 14_300, True),
                AlignedWord("sack", 14_350, 15_000, True),
            ],
        )

        enhanced = format_enhanced_lrc([line0, line1], metadata_lines=("[ar:AC/DC]",))
        self.assertEqual(
            enhanced,
            "\n".join(
                [
                    "[ar:AC/DC]",
                    "[00:10.00] <00:10.12>Back <00:10.48>in <00:10.75>black<00:11.40>",
                    "[00:13.50] <00:13.60>I <00:13.80>hit <00:14.12>the <00:14.35>sack<00:15.00>",
                ]
            ),
        )
        self.assertTrue(has_word_timings(enhanced))

        verdict = validate_aligned_lrc(orig_lines, [line0, line1], enhanced)
        self.assertTrue(verdict.ok, verdict.reason)
        self.assertEqual(verdict.max_drift_ms, 120)
        self.assertEqual(verdict.aligned_word_ratio, 1.0)

    def test_validate_rejects_excessive_drift_dropped_lines_and_non_monotonic(self) -> None:
        orig_lines = [SyncedLineInput(start_ms=10_000, end_ms=15_000, text="Hello world")]
        drifted = AlignedLine(
            start_ms=10_000,
            end_ms=12_000,
            text="Hello world",
            words=(
                AlignedWord("Hello", 10_000, 11_000, True),
                AlignedWord("world", 11_000, 12_000, True),
            ),
            raw_first_word_ms=25_000,  # 15s drift > 10s limit
        )
        enhanced = format_enhanced_lrc([drifted])
        verdict = validate_aligned_lrc(orig_lines, [drifted], enhanced, max_drift_ms=10_000)
        self.assertFalse(verdict.ok)
        self.assertIn("drifted", verdict.reason or "")

        # Dropped line
        verdict_drop = validate_aligned_lrc(
            orig_lines + [SyncedLineInput(start_ms=16_000, end_ms=20_000, text="Second")],
            [drifted],
            enhanced,
        )
        self.assertFalse(verdict_drop.ok)
        self.assertIn("line count mismatch", verdict_drop.reason or "")

        # Non-monotonic word timestamp
        bad_mono = AlignedLine(
            start_ms=10_000,
            end_ms=12_000,
            text="Hello world",
            words=(
                AlignedWord("Hello", 11_000, 11_500, True),
                AlignedWord("world", 10_500, 12_000, True),
            ),
            raw_first_word_ms=10_500,
        )
        verdict_mono = validate_aligned_lrc(orig_lines, [bad_mono], format_enhanced_lrc([bad_mono]))
        self.assertFalse(verdict_mono.ok)
        self.assertIn("non-monotonic", verdict_mono.reason or "")

    def test_resolve_contained_audio_path_blocks_traversal(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir) / "music"
            root.mkdir()
            valid = root / "track.opus"
            valid.write_bytes(b"fake")
            outside = Path(tmpdir) / "secret.opus"
            outside.write_bytes(b"secret")

            resolved = _align_mod.resolve_contained_audio_path(str(root), "track.opus")
            self.assertEqual(resolved, valid.resolve())

            with self.assertRaises(ValueError):
                _align_mod.resolve_contained_audio_path(str(root), "../secret.opus")


if __name__ == "__main__":
    unittest.main()
