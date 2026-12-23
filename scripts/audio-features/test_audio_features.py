"""Unit tests for hum's local Python DSP AudioFeatures analyzer (Ticket 055).

Run with:
  .venv-audio-features\\Scripts\\python.exe -m unittest scripts/audio-features/test_audio_features.py
"""

from __future__ import annotations

import math
import sqlite3
import struct
import sys
import tempfile
import unittest
import wave
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from analyze_features import (  # noqa: E402
    decode_audio_mono_readonly,
    main as cli_main,
    query_candidate_tracks,
)
from dsp_features import (  # noqa: E402
    CAMELOT_MAJOR,
    CAMELOT_MINOR,
    VALID_CAMELOT_KEYS,
    AudioFeaturesResult,
    compute_audio_features,
    detect_intro_outro_silence_ms,
    estimate_bpm,
    estimate_camelot_key,
    open_wal_database,
    pitch_mode_to_camelot,
    resolve_contained_audio_path,
    upsert_python_dsp_features,
    validate_audio_features,
)


def _has_numpy() -> bool:
    try:
        import numpy  # noqa: F401

        return True
    except ImportError:
        return False


def _create_test_schema(conn: sqlite3.Connection) -> None:
    camelot_list = ", ".join(f"'{k}'" for k in sorted(VALID_CAMELOT_KEYS))
    conn.executescript(
        f"""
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
            missing INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE track_audio_analysis (
            track_id TEXT PRIMARY KEY NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
            integrated_lufs REAL NOT NULL,
            recommended_preamp_db REAL NOT NULL CHECK (recommended_preamp_db >= -6 AND recommended_preamp_db <= 6),
            hz60 REAL NOT NULL CHECK (hz60 >= -3.5 AND hz60 <= 3.5),
            hz230 REAL NOT NULL CHECK (hz230 >= -3.5 AND hz230 <= 3.5),
            hz910 REAL NOT NULL CHECK (hz910 >= -3.5 AND hz910 <= 3.5),
            hz3600 REAL NOT NULL CHECK (hz3600 >= -3.5 AND hz3600 <= 3.5),
            hz14000 REAL NOT NULL CHECK (hz14000 >= -3.5 AND hz14000 <= 3.5),
            analyzed_at TEXT NOT NULL,
            bpm REAL CHECK (bpm IS NULL OR bpm > 0),
            musical_key TEXT CHECK (musical_key IS NULL OR musical_key IN ({camelot_list})),
            energy REAL CHECK (energy IS NULL OR (energy >= 0 AND energy <= 1)),
            valence REAL CHECK (valence IS NULL OR (valence >= 0 AND valence <= 1)),
            intro_silence_ms INTEGER CHECK (intro_silence_ms IS NULL OR intro_silence_ms >= 0),
            outro_silence_ms INTEGER CHECK (outro_silence_ms IS NULL OR outro_silence_ms >= 0),
            features_source TEXT CHECK (features_source IS NULL OR features_source IN ('heuristic', 'python_dsp')),
            loudness_analyzed INTEGER NOT NULL DEFAULT 1 CHECK (loudness_analyzed IN (0, 1))
        );
        """
    )


def _synth_click_track(bpm: float, duration_s: float = 12.0, sample_rate: int = 22050):
    """Generate a synthetic rhythmic click track with crisp broadband impulses at exact BPM."""
    import numpy as np

    num_samples = int(round(duration_s * sample_rate))
    signal = np.zeros(num_samples, dtype=np.float32)
    beat_interval = 60.0 / bpm
    click_len = int(round(0.035 * sample_rate))
    t_click = np.arange(click_len, dtype=np.float32) / float(sample_rate)
    # Sharp percussive burst with harmonics (kick + click transient)
    envelope = np.exp(-t_click / 0.008)
    click = (
        0.55 * np.sin(2.0 * math.pi * 120.0 * t_click)
        + 0.30 * np.sin(2.0 * math.pi * 880.0 * t_click)
        + 0.15 * np.sin(2.0 * math.pi * 2400.0 * t_click)
    ) * envelope

    beat_time = 0.1
    while beat_time < duration_s - 0.1:
        start = int(round(beat_time * sample_rate))
        end = min(num_samples, start + click_len)
        signal[start:end] += click[: end - start].astype(np.float32)
        beat_time += beat_interval

    return np.clip(signal, -1.0, 1.0)


def _synth_chord(
    midi_notes: tuple[int, ...],
    duration_s: float = 4.0,
    sample_rate: int = 22050,
    amplitude: float = 0.4,
):
    """Synthesize a clean multi-harmonic musical chord for key detection verification."""
    import numpy as np

    t = np.arange(int(round(duration_s * sample_rate)), dtype=np.float64) / float(sample_rate)
    wave_out = np.zeros_like(t)
    for note in midi_notes:
        freq = 440.0 * (2.0 ** ((note - 69.0) / 12.0))
        wave_out += 0.7 * np.sin(2.0 * math.pi * freq * t)
        wave_out += 0.25 * np.sin(2.0 * math.pi * (2.0 * freq) * t)
        wave_out += 0.10 * np.sin(2.0 * math.pi * (3.0 * freq) * t)

    peak = float(np.max(np.abs(wave_out))) or 1.0
    return ((wave_out / peak) * amplitude).astype(np.float32)


def _write_mono_wav(path: Path, samples: list[float], sample_rate: int = 22050) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        packed = b"".join(
            struct.pack("<h", max(-32767, min(32767, int(round(sample * 32767.0)))))
            for sample in samples
        )
        wf.writeframes(packed)


class CamelotMappingTests(unittest.TestCase):
    def test_camelot_wheel_covers_all_24_keys_and_relative_major_minor_pairs(self) -> None:
        self.assertEqual(len(VALID_CAMELOT_KEYS), 24)
        self.assertEqual(len(set(CAMELOT_MAJOR)), 12)
        self.assertEqual(len(set(CAMELOT_MINOR)), 12)

        # Canonical reference mappings
        self.assertEqual(pitch_mode_to_camelot(0, "major"), "8B")   # C major
        self.assertEqual(pitch_mode_to_camelot(9, "minor"), "8A")   # A minor (relative of C major)
        self.assertEqual(pitch_mode_to_camelot(7, "major"), "9B")   # G major
        self.assertEqual(pitch_mode_to_camelot(4, "minor"), "9A")   # E minor (relative of G major)
        self.assertEqual(pitch_mode_to_camelot(11, "major"), "1B")  # B major
        self.assertEqual(pitch_mode_to_camelot(8, "minor"), "1A")   # Ab minor (relative of B major)

        # Relative minor (-3 semitones) always shares the same Camelot number as its major
        for pc in range(12):
            major_key = pitch_mode_to_camelot(pc, "major")
            minor_key = pitch_mode_to_camelot((pc - 3) % 12, "minor")
            self.assertEqual(major_key[:-1], minor_key[:-1])
            self.assertTrue(major_key.endswith("B"))
            self.assertTrue(minor_key.endswith("A"))

        with self.assertRaises(ValueError):
            pitch_mode_to_camelot(0, "dorian")


@unittest.skipUnless(_has_numpy(), "numpy required for DSP signal tests")
class DspSignalTests(unittest.TestCase):
    def test_detects_synthetic_click_track_bpm_accurately(self) -> None:
        sr = 22050
        for expected_bpm in (90.0, 120.0, 140.0):
            click = _synth_click_track(expected_bpm, duration_s=12.0, sample_rate=sr)
            detected = estimate_bpm(click, sr)
            self.assertIsNotNone(detected, f"Expected non-null BPM for {expected_bpm} BPM click track")
            assert detected is not None
            self.assertAlmostEqual(
                detected,
                expected_bpm,
                delta=2.5,
                msg=f"Expected ~{expected_bpm} BPM, detected {detected}",
            )

    def test_detects_camelot_keys_on_synthetic_chords(self) -> None:
        sr = 22050
        # C major triad + root octave (C4, E4, G4, C5) -> 8B
        c_major = _synth_chord((60, 64, 67, 72), sample_rate=sr)
        key_cmaj, mode_cmaj = estimate_camelot_key(c_major, sr)
        self.assertEqual(mode_cmaj, "major")
        self.assertEqual(key_cmaj, "8B")

        # A minor triad + root octave (A3, C4, E4, A4) -> 8A
        a_minor = _synth_chord((57, 60, 64, 69), sample_rate=sr)
        key_amin, mode_amin = estimate_camelot_key(a_minor, sr)
        self.assertEqual(mode_amin, "minor")
        self.assertEqual(key_amin, "8A")

        # G major triad + root octave (G3, B3, D4, G4) -> 9B
        g_major = _synth_chord((55, 59, 62, 67), sample_rate=sr)
        key_gmaj, mode_gmaj = estimate_camelot_key(g_major, sr)
        self.assertEqual(mode_gmaj, "major")
        self.assertEqual(key_gmaj, "9B")

    def test_detects_intro_and_outro_silence_boundaries(self) -> None:
        import numpy as np

        sr = 22050
        intro_zeros = np.zeros(int(round(1.5 * sr)), dtype=np.float32)
        t = np.arange(int(round(3.0 * sr)), dtype=np.float32) / float(sr)
        tone = (0.45 * np.sin(2.0 * math.pi * 440.0 * t)).astype(np.float32)
        outro_zeros = np.zeros(int(round(2.0 * sr)), dtype=np.float32)

        padded = np.concatenate([intro_zeros, tone, outro_zeros])
        intro_ms, outro_ms = detect_intro_outro_silence_ms(padded, sr)
        self.assertAlmostEqual(intro_ms, 1500, delta=80)
        self.assertAlmostEqual(outro_ms, 2000, delta=80)

        # Full-length tone with zero silence reports 0ms intro and 0ms outro
        no_silence_intro, no_silence_outro = detect_intro_outro_silence_ms(tone, sr)
        self.assertEqual(no_silence_intro, 0)
        self.assertEqual(no_silence_outro, 0)

        # Pure silence returns non-negative bounds without crashing
        pure_silence = np.zeros(sr, dtype=np.float32)
        sil_intro, sil_outro = detect_intro_outro_silence_ms(pure_silence, sr)
        self.assertGreaterEqual(sil_intro, 0)
        self.assertGreaterEqual(sil_outro, 0)

    def test_compute_audio_features_separates_energetic_major_from_quiet_minor(self) -> None:
        sr = 22050
        upbeat_clicks = _synth_click_track(132.0, duration_s=8.0, sample_rate=sr)
        bright_chord = _synth_chord((60, 64, 67, 72, 76), duration_s=8.0, sample_rate=sr, amplitude=0.55)
        energetic_mix = (0.55 * upbeat_clicks + 0.45 * bright_chord).astype("float32")

        quiet_minor = _synth_chord((45, 48, 52), duration_s=8.0, sample_rate=sr, amplitude=0.05)

        high_features = compute_audio_features(energetic_mix, sr)
        low_features = compute_audio_features(quiet_minor, sr)

        self.assertGreater(high_features.energy, low_features.energy + 0.35)
        self.assertGreater(high_features.valence, low_features.valence + 0.15)
        self.assertIn(high_features.musical_key, VALID_CAMELOT_KEYS)
        self.assertGreaterEqual(high_features.intro_silence_ms, 0)
        self.assertGreaterEqual(high_features.outro_silence_ms, 0)

    def test_compute_audio_features_sanitizes_non_finite_pcm_samples(self) -> None:
        import numpy as np

        sr = 22050
        t = np.arange(sr * 2, dtype=np.float32) / float(sr)
        samples = (0.3 * np.sin(2.0 * math.pi * 440.0 * t)).astype(np.float32)
        samples[10] = np.nan
        samples[20] = np.inf
        samples[30] = -np.inf

        features = compute_audio_features(samples, sr)
        self.assertTrue(math.isfinite(features.energy))
        self.assertTrue(math.isfinite(features.valence))
        self.assertTrue(math.isfinite(features.estimated_lufs))
        self.assertGreaterEqual(features.intro_silence_ms, 0)
        self.assertGreaterEqual(features.outro_silence_ms, 0)


class DatabaseAndSafetyTests(unittest.TestCase):
    def test_validation_rejects_out_of_bounds_values(self) -> None:
        valid = AudioFeaturesResult(
            bpm=120.0,
            musical_key="8A",
            energy=0.5,
            valence=0.5,
            intro_silence_ms=0,
            outro_silence_ms=0,
            estimated_lufs=-12.0,
        )
        validate_audio_features(valid)

        for bad in (
            AudioFeaturesResult(0.0, "8A", 0.5, 0.5, 0, 0, -12.0),
            AudioFeaturesResult(-90.0, "8A", 0.5, 0.5, 0, 0, -12.0),
            AudioFeaturesResult(400.1, "8A", 0.5, 0.5, 0, 0, -12.0),
            AudioFeaturesResult(120.0, "13A", 0.5, 0.5, 0, 0, -12.0),
            AudioFeaturesResult(120.0, "8A", -0.1, 0.5, 0, 0, -12.0),
            AudioFeaturesResult(120.0, "8A", 1.1, 0.5, 0, 0, -12.0),
            AudioFeaturesResult(120.0, "8A", 0.5, 1.5, 0, 0, -12.0),
            AudioFeaturesResult(120.0, "8A", 0.5, 0.5, -1, 0, -12.0),
            AudioFeaturesResult(120.0, "8A", 0.5, 0.5, 0, -5, -12.0),
        ):
            with self.assertRaises(ValueError):
                validate_audio_features(bad)

    def test_path_containment_blocks_directory_traversal(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "music"
            root.mkdir()
            inside = root / "track.wav"
            inside.write_bytes(b"RIFF")
            outside = Path(tmp) / "secret.wav"
            outside.write_bytes(b"RIFF")

            resolved = resolve_contained_audio_path(str(root), "track.wav")
            self.assertEqual(resolved, inside.resolve())

            with self.assertRaises(ValueError):
                resolve_contained_audio_path(str(root), "../secret.wav")

            with self.assertRaises(ValueError):
                resolve_contained_audio_path(str(root), "track.wav\x00.mp3")

    @unittest.skipUnless(_has_numpy(), "numpy required for FFmpeg decode test")
    def test_sandboxed_ffmpeg_rejects_ffconcat_polyglot_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            polyglot = Path(tmp) / "evil.mp3"
            polyglot.write_text("ffconcat version 1.0\nfile 'http://127.0.0.1/secret'\n", encoding="utf-8")
            with self.assertRaises(RuntimeError):
                decode_audio_mono_readonly(polyglot, sample_rate=22050)

    def test_upsert_preserves_existing_lufs_and_dry_run_never_mutates_db(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            music_dir = tmp_path / "music"
            wav_path = music_dir / "tone.wav"
            # Generate 2 seconds of 440 Hz tone in pure Python stdlib so test works anywhere
            sr = 22050
            tone_samples = [0.35 * math.sin(2.0 * math.pi * 440.0 * i / sr) for i in range(sr * 2)]
            _write_mono_wav(wav_path, tone_samples, sample_rate=sr)

            db_path = tmp_path / "hum.sqlite"
            conn = sqlite3.connect(str(db_path))
            _create_test_schema(conn)
            conn.executescript(
                f"""
                INSERT INTO library_roots (id, name, path, kind, created_at)
                VALUES ('root-1', 'Music', '{str(music_dir).replace("'", "''")}', 'watched', '2026-12-22T00:00:00.000Z');

                INSERT INTO tracks (id, library_root_id, relative_path, title, artist, duration_seconds, missing)
                VALUES
                  ('trk-heuristic', 'root-1', 'tone.wav', 'Heuristic Track', 'Alpha', 2.0, 0),
                  ('trk-fresh', 'root-1', 'tone.wav', 'Fresh Track', '100% Real_Band', 2.0, 0),
                  ('trk-dsp', 'root-1', 'tone.wav', 'Already DSP Track', 'Beta', 2.0, 0);

                INSERT INTO track_audio_analysis (
                    track_id, integrated_lufs, recommended_preamp_db,
                    hz60, hz230, hz910, hz3600, hz14000, analyzed_at,
                    bpm, energy, valence, features_source
                ) VALUES
                  ('trk-heuristic', -16.4, 5.4, 1.2, 0.2, 0.0, -0.5, -0.8, '2026-12-20T00:00:00.000Z',
                   118.0, 0.65, 0.55, 'heuristic'),
                  ('trk-dsp', -10.0, -1.0, -0.5, 0.0, 0.0, 0.2, 0.4, '2026-12-20T00:00:00.000Z',
                   128.0, 0.85, 0.72, 'python_dsp');
                """
            )
            conn.commit()
            conn.close()

            wal_conn = open_wal_database(db_path)
            try:
                # Default candidate query selects heuristic/unanalyzed tracks and skips python_dsp
                candidates = query_candidate_tracks(
                    wal_conn, artist=None, track_id=None, limit=None, force=False
                )
                self.assertEqual([c.track_id for c in candidates], ["trk-fresh", "trk-heuristic"])

                # --artist escapes SQLite LIKE wildcards (% and _) literally
                wildcard_only = query_candidate_tracks(
                    wal_conn, artist="100% Real_", track_id=None, limit=None, force=False
                )
                self.assertEqual([c.track_id for c in wildcard_only], ["trk-fresh"])

                # --force includes already-python_dsp tracks
                forced = query_candidate_tracks(
                    wal_conn, artist=None, track_id=None, limit=None, force=True
                )
                self.assertEqual([c.track_id for c in forced], ["trk-fresh", "trk-heuristic", "trk-dsp"])
            finally:
                wal_conn.close()

            # Dry-run CLI execution MUST NOT modify SQLite rows
            if _has_numpy():
                exit_code = cli_main(["--db", str(db_path), "--dry-run"])
                self.assertEqual(exit_code, 0)

                check_conn = open_wal_database(db_path)
                try:
                    row = check_conn.execute(
                        "SELECT features_source, bpm, integrated_lufs FROM track_audio_analysis WHERE track_id = 'trk-heuristic'"
                    ).fetchone()
                    self.assertEqual(row["features_source"], "heuristic")
                    self.assertEqual(row["bpm"], 118.0)
                    self.assertEqual(row["integrated_lufs"], -16.4)
                finally:
                    check_conn.close()

            # Upsert upgrades heuristic -> python_dsp while preserving existing FFmpeg LUFS/Auto-EQ
            wal_conn = open_wal_database(db_path)
            try:
                upsert_python_dsp_features(
                    wal_conn,
                    "trk-heuristic",
                    AudioFeaturesResult(
                        bpm=124.5,
                        musical_key="9B",
                        energy=0.78,
                        valence=0.66,
                        intro_silence_ms=120,
                        outro_silence_ms=850,
                        estimated_lufs=-12.0,
                    ),
                )
                updated = wal_conn.execute(
                    """
                    SELECT integrated_lufs, recommended_preamp_db, hz60,
                           bpm, musical_key, energy, valence, intro_silence_ms, outro_silence_ms,
                           features_source, loudness_analyzed
                    FROM track_audio_analysis
                    WHERE track_id = 'trk-heuristic'
                    """
                ).fetchone()
                self.assertEqual(updated["integrated_lufs"], -16.4)
                self.assertEqual(updated["recommended_preamp_db"], 5.4)
                self.assertEqual(updated["hz60"], 1.2)
                self.assertEqual(updated["bpm"], 124.5)
                self.assertEqual(updated["musical_key"], "9B")
                self.assertEqual(updated["energy"], 0.78)
                self.assertEqual(updated["valence"], 0.66)
                self.assertEqual(updated["intro_silence_ms"], 120)
                self.assertEqual(updated["outro_silence_ms"], 850)
                self.assertEqual(updated["features_source"], "python_dsp")
                self.assertEqual(updated["loudness_analyzed"], 1)

                # Brand-new track_audio_analysis row inserted by python_dsp marks loudness_analyzed = 0
                # so FFmpeg loudness/Auto-EQ analysis is not skipped later.
                upsert_python_dsp_features(
                    wal_conn,
                    "trk-fresh",
                    AudioFeaturesResult(
                        bpm=112.0,
                        musical_key="8A",
                        energy=0.62,
                        valence=0.51,
                        intro_silence_ms=0,
                        outro_silence_ms=0,
                        estimated_lufs=-13.0,
                    ),
                )
                fresh_row = wal_conn.execute(
                    "SELECT features_source, loudness_analyzed FROM track_audio_analysis WHERE track_id = 'trk-fresh'"
                ).fetchone()
                self.assertEqual(fresh_row["features_source"], "python_dsp")
                self.assertEqual(fresh_row["loudness_analyzed"], 0)
            finally:
                wal_conn.close()


if __name__ == "__main__":
    unittest.main()
