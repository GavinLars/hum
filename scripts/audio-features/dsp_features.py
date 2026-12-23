"""Pure DSP acoustic feature extraction and SQLite helpers for hum (Ticket 055, ADR 006).

Computes high-accuracy `AudioFeatures` from read-only mono float32 PCM:
- BPM (spectral-flux onset envelope + weighted autocorrelation with parabolic peak refinement)
- Musical key mapped to the 24-key Camelot Wheel (`1A`-`12A`, `1B`-`12B`) via Krumhansl-Schmuckler chroma correlation
- Active RMS + onset energy (`0..1`)
- Mode + spectral brightness + tempo valence (`0..1`)
- Intro and outro low-energy silence boundaries (`intro_silence_ms`, `outro_silence_ms`)
"""

from __future__ import annotations

import math
import os
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DEFAULT_SAMPLE_RATE = 22050
DEFAULT_N_FFT = 2048
DEFAULT_HOP_LENGTH = 512
MIN_BPM = 60.0
MAX_BPM = 190.0
MAX_VALID_BPM = 400.0
LOUDNESS_TARGET_LUFS = -11.0

# Pitch class indices: 0=C, 1=C#/Db, 2=D, 3=D#/Eb, 4=E, 5=F, 6=F#/Gb, 7=G, 8=G#/Ab, 9=A, 10=A#/Bb, 11=B
CAMELOT_MAJOR: tuple[str, ...] = (
    "8B",   # C major
    "3B",   # Db / C# major
    "10B",  # D major
    "5B",   # Eb major
    "12B",  # E major
    "7B",   # F major
    "2B",   # F# / Gb major
    "9B",   # G major
    "4B",   # Ab major
    "11B",  # A major
    "6B",   # Bb major
    "1B",   # B major
)

CAMELOT_MINOR: tuple[str, ...] = (
    "5A",   # C minor
    "12A",  # C# / Db minor
    "7A",   # D minor
    "2A",   # Eb / D# minor
    "9A",   # E minor
    "4A",   # F minor
    "11A",  # F# / Gb minor
    "6A",   # G minor
    "1A",   # Ab / G# minor
    "8A",   # A minor
    "3A",   # Bb / A# minor
    "10A",  # B minor
)

VALID_CAMELOT_KEYS: frozenset[str] = frozenset(CAMELOT_MAJOR) | frozenset(CAMELOT_MINOR)

# Krumhansl-Schmuckler perceptual key-finding profiles (C=0..B=11).
KS_MAJOR_PROFILE: tuple[float, ...] = (
    6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
)
KS_MINOR_PROFILE: tuple[float, ...] = (
    6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
)


@dataclass(frozen=True)
class AudioFeaturesResult:
    """Validated DSP acoustic descriptors ready for SQLite `track_audio_analysis` upsert."""

    bpm: float | None
    musical_key: str | None
    energy: float
    valence: float
    intro_silence_ms: int
    outro_silence_ms: int
    estimated_lufs: float


def pitch_mode_to_camelot(pitch_class: int, mode: str) -> str:
    """Map a pitch class (`0=C .. 11=B`) and mode (`'major' | 'minor'`) to Camelot notation."""
    pc = int(pitch_class) % 12
    normalized_mode = mode.strip().lower()
    if normalized_mode == "major":
        return CAMELOT_MAJOR[pc]
    if normalized_mode == "minor":
        return CAMELOT_MINOR[pc]
    raise ValueError(f"Unsupported musical mode: {mode!r} (expected 'major' or 'minor')")


def _clamp(value: float, low: float, high: float) -> float:
    if not math.isfinite(value):
        return low
    return max(low, min(high, value))


def _frame_stft_magnitude(
    mono: Any,
    *,
    n_fft: int = DEFAULT_N_FFT,
    hop_length: int = DEFAULT_HOP_LENGTH,
) -> Any:
    """Compute magnitude STFT `(num_frames, n_fft // 2 + 1)` using a Hann window."""
    import numpy as np

    samples = np.asarray(mono, dtype=np.float32).reshape(-1)
    if samples.size == 0:
        return np.zeros((0, n_fft // 2 + 1), dtype=np.float32)
    if not np.all(np.isfinite(samples)):
        samples = np.nan_to_num(samples, nan=0.0, posinf=0.0, neginf=0.0)

    if samples.size < n_fft:
        padded = np.zeros(n_fft, dtype=np.float32)
        padded[: samples.size] = samples
        samples = padded

    num_frames = 1 + (samples.size - n_fft) // hop_length
    stride = samples.strides[0]
    frames = np.lib.stride_tricks.as_strided(
        samples,
        shape=(num_frames, n_fft),
        strides=(hop_length * stride, stride),
    )
    window = np.hanning(n_fft).astype(np.float32)
    spectrum = np.fft.rfft(frames * window[np.newaxis, :], axis=1)
    return np.abs(spectrum).astype(np.float32)


def detect_intro_outro_silence_ms(
    mono: Any,
    sample_rate: int,
    *,
    frame_ms: float = 40.0,
    hop_ms: float = 20.0,
    relative_threshold_db: float = 40.0,
) -> tuple[int, int]:
    """Detect leading and trailing low-energy silence durations in integer milliseconds."""
    import numpy as np

    if sample_rate <= 0:
        raise ValueError(f"sample_rate must be positive, got {sample_rate}")

    samples = np.asarray(mono, dtype=np.float32).reshape(-1)
    total_ms = int(round((samples.size / float(sample_rate)) * 1000.0))
    if samples.size == 0 or total_ms <= 0:
        return 0, 0
    if not np.all(np.isfinite(samples)):
        samples = np.nan_to_num(samples, nan=0.0, posinf=0.0, neginf=0.0)

    frame_len = max(1, int(round(sample_rate * (frame_ms / 1000.0))))
    hop_len = max(1, int(round(sample_rate * (hop_ms / 1000.0))))

    if samples.size < frame_len:
        rms = float(np.sqrt(np.mean(samples.astype(np.float64) ** 2)))
        if rms <= 1e-5:
            return total_ms, 0
        return 0, 0

    num_frames = 1 + (samples.size - frame_len) // hop_len
    stride = samples.strides[0]
    frames = np.lib.stride_tricks.as_strided(
        samples,
        shape=(num_frames, frame_len),
        strides=(hop_len * stride, stride),
    )
    frame_rms = np.sqrt(np.mean(frames.astype(np.float64) ** 2, axis=1))
    frame_db = 20.0 * np.log10(np.maximum(frame_rms, 1e-9))

    peak_db = float(np.max(frame_db))
    if peak_db < -60.0:
        return total_ms, 0

    threshold_db = _clamp(peak_db - relative_threshold_db, -55.0, -30.0)
    active_indices = np.flatnonzero(frame_db >= threshold_db)
    if active_indices.size == 0:
        return total_ms, 0

    first_active_frame = int(active_indices[0])
    last_active_frame = int(active_indices[-1])

    # Frame center/start boundaries converted to ms and clamped cleanly inside total_ms.
    intro_samples = first_active_frame * hop_len
    active_end_samples = min(samples.size, last_active_frame * hop_len + frame_len)
    outro_samples = max(0, samples.size - active_end_samples)

    intro_ms = max(0, int(round((intro_samples / float(sample_rate)) * 1000.0)))
    outro_ms = max(0, int(round((outro_samples / float(sample_rate)) * 1000.0)))

    # Snap negligible single-frame edge rounding to 0ms when signal starts/ends immediately.
    if first_active_frame == 0:
        intro_ms = 0
    if last_active_frame >= num_frames - 1:
        outro_ms = 0

    if intro_ms + outro_ms > total_ms:
        outro_ms = max(0, total_ms - intro_ms)
    return intro_ms, outro_ms


def _compute_onset_envelope(mag: Any) -> Any:
    """Compute half-wave rectified log-spectral-flux onset strength envelope."""
    import numpy as np

    if mag.shape[0] < 4:
        return np.zeros(mag.shape[0], dtype=np.float64)

    log_mag = np.log1p(10.0 * mag.astype(np.float64))
    diff = np.diff(log_mag, axis=0)
    flux = np.sum(np.maximum(diff, 0.0), axis=1)
    flux = np.concatenate(([0.0], flux))

    # Subtract local moving average (~0.5s) to isolate rhythmic attacks from steady energy.
    win = min(21, max(3, flux.size // 4))
    if win % 2 == 0:
        win += 1
    kernel = np.ones(win, dtype=np.float64) / float(win)
    local_mean = np.convolve(flux, kernel, mode="same")
    onset = np.maximum(0.0, flux - local_mean)
    return onset


def estimate_bpm_from_onset(
    onset: Any,
    sample_rate: int,
    *,
    hop_length: int = DEFAULT_HOP_LENGTH,
    min_bpm: float = MIN_BPM,
    max_bpm: float = MAX_BPM,
) -> float | None:
    """Estimate tempo in BPM from an onset strength envelope via weighted autocorrelation."""
    import numpy as np

    env = np.asarray(onset, dtype=np.float64).reshape(-1)
    if env.size < 32:
        return None

    env_std = float(np.std(env))
    if env_std <= 1e-7:
        return None

    centered = env - float(np.mean(env))
    fft_size = 1 << int(math.ceil(math.log2(env.size * 2)))
    spec = np.fft.rfft(centered, n=fft_size)
    ac = np.fft.irfft(spec * np.conj(spec), n=fft_size)[: env.size]

    # Normalize by overlap length to avoid favoring ultra-short lags.
    overlap = np.arange(env.size, 0, -1, dtype=np.float64)
    ac = ac / overlap
    if ac[0] <= 0:
        return None
    ac = ac / ac[0]

    frames_per_sec = float(sample_rate) / float(hop_length)
    min_lag = max(2, int(math.floor((60.0 * frames_per_sec) / max_bpm)))
    max_lag = min(env.size - 2, int(math.ceil((60.0 * frames_per_sec) / min_bpm)))
    if max_lag <= min_lag:
        return None

    lags = np.arange(min_lag, max_lag + 1, dtype=np.float64)
    candidate_bpms = (60.0 * frames_per_sec) / lags

    # Gentle log-normal prior centered at 120 BPM reduces octave/sub-harmonic confusion
    # while allowing genuine slow (65-80 BPM) and fast (160-185 BPM) tracks to win cleanly.
    log_dist = np.log2(candidate_bpms / 120.0)
    prior = np.exp(-0.5 * (log_dist / 0.55) ** 2)

    # Combine fundamental autocorrelation with subtle 2x harmonic reinforcement (beat + bar).
    scores = np.zeros_like(lags)
    for idx, lag_int in enumerate(range(min_lag, max_lag + 1)):
        base = max(0.0, float(ac[lag_int]))
        double_lag = lag_int * 2
        harmonic_bonus = (
            0.25 * max(0.0, float(ac[double_lag])) if double_lag < env.size else 0.0
        )
        scores[idx] = (base + harmonic_bonus) * float(prior[idx])

    best_idx = int(np.argmax(scores))
    best_score = float(scores[best_idx])
    if best_score <= 0.02:
        return None

    best_lag = float(min_lag + best_idx)
    # Parabolic interpolation around peak lag in raw autocorrelation for sub-frame precision.
    peak_i = min_lag + best_idx
    if 1 <= peak_i < env.size - 1:
        y_prev = float(ac[peak_i - 1])
        y_curr = float(ac[peak_i])
        y_next = float(ac[peak_i + 1])
        denom = y_prev - 2.0 * y_curr + y_next
        if abs(denom) > 1e-12:
            delta = _clamp(0.5 * (y_prev - y_next) / denom, -0.5, 0.5)
            best_lag += delta

    bpm = (60.0 * frames_per_sec) / best_lag
    while bpm < min_bpm:
        bpm *= 2.0
    while bpm > max_bpm:
        bpm *= 0.5
    return round(float(_clamp(bpm, min_bpm, max_bpm)), 1)


def estimate_bpm(mono: Any, sample_rate: int) -> float | None:
    """Estimate BPM directly from mono float32 audio samples."""
    mag = _frame_stft_magnitude(mono, n_fft=DEFAULT_N_FFT, hop_length=DEFAULT_HOP_LENGTH)
    onset = _compute_onset_envelope(mag)
    return estimate_bpm_from_onset(onset, sample_rate, hop_length=DEFAULT_HOP_LENGTH)


def estimate_camelot_key_from_magnitude(
    mag: Any,
    sample_rate: int,
    *,
    n_fft: int = DEFAULT_N_FFT,
) -> tuple[str | None, str | None]:
    """Estimate musical key as `(camelot_key, mode)` from STFT magnitude spectrum."""
    import numpy as np

    if mag.shape[0] == 0:
        return None, None

    freqs = np.fft.rfftfreq(n_fft, d=1.0 / float(sample_rate))
    # Musical pitch range C2 (65.4 Hz) through C7 (2093 Hz) avoids sub-rumble and cymbal hiss.
    valid_mask = (freqs >= 65.0) & (freqs <= 2100.0)
    if not np.any(valid_mask):
        return None, None

    valid_freqs = freqs[valid_mask]
    # Weight each frame by spectral power so harmonic sustain dominates brief percussive noise.
    power_mean = np.mean(mag[:, valid_mask].astype(np.float64) ** 2, axis=0)
    total_power = float(np.sum(power_mean))
    if total_power <= 1e-10:
        return None, None

    midi_notes = 69.0 + 12.0 * np.log2(valid_freqs / 440.0)
    nearest_semitone = np.round(midi_notes)
    tuning_offset = midi_notes - nearest_semitone
    tuning_weight = np.exp(-0.5 * (tuning_offset / 0.25) ** 2)
    pitch_classes = np.mod(nearest_semitone.astype(np.int64), 12)

    chroma = np.zeros(12, dtype=np.float64)
    np.add.at(chroma, pitch_classes, power_mean * tuning_weight)

    chroma_norm = float(np.linalg.norm(chroma))
    if chroma_norm <= 1e-10:
        return None, None

    chroma_centered = chroma - float(np.mean(chroma))
    chroma_denom = float(np.linalg.norm(chroma_centered))
    if chroma_denom <= 1e-10:
        return None, None

    major_vec = np.asarray(KS_MAJOR_PROFILE, dtype=np.float64)
    minor_vec = np.asarray(KS_MINOR_PROFILE, dtype=np.float64)

    best_corr = -2.0
    best_pc = 0
    best_mode = "major"

    for pc in range(12):
        for mode_name, base_profile in (("major", major_vec), ("minor", minor_vec)):
            rotated = np.roll(base_profile, pc)
            prof_centered = rotated - float(np.mean(rotated))
            prof_denom = float(np.linalg.norm(prof_centered))
            if prof_denom <= 1e-10:
                continue
            corr = float(np.dot(chroma_centered, prof_centered) / (chroma_denom * prof_denom))
            if corr > best_corr:
                best_corr = corr
                best_pc = pc
                best_mode = mode_name

    return pitch_mode_to_camelot(best_pc, best_mode), best_mode


def estimate_camelot_key(mono: Any, sample_rate: int) -> tuple[str | None, str | None]:
    """Estimate musical key as `(camelot_key, mode)` directly from mono float32 samples."""
    mag = _frame_stft_magnitude(mono, n_fft=DEFAULT_N_FFT, hop_length=DEFAULT_HOP_LENGTH)
    return estimate_camelot_key_from_magnitude(mag, sample_rate, n_fft=DEFAULT_N_FFT)


def compute_audio_features(mono: Any, sample_rate: int) -> AudioFeaturesResult:
    """Compute complete DSP `AudioFeatures` from mono float32 PCM samples."""
    import numpy as np

    if sample_rate <= 0:
        raise ValueError(f"sample_rate must be positive, got {sample_rate}")

    samples = np.asarray(mono, dtype=np.float32).reshape(-1)
    if samples.size == 0:
        return AudioFeaturesResult(
            bpm=None,
            musical_key=None,
            energy=0.0,
            valence=0.5,
            intro_silence_ms=0,
            outro_silence_ms=0,
            estimated_lufs=LOUDNESS_TARGET_LUFS,
        )
    if not np.all(np.isfinite(samples)):
        samples = np.nan_to_num(samples, nan=0.0, posinf=0.0, neginf=0.0)

    intro_silence_ms, outro_silence_ms = detect_intro_outro_silence_ms(samples, sample_rate)

    # Slice to active audio segment (excluding leading/trailing silence) for loudness & mood metrics.
    start_idx = min(samples.size, int(round((intro_silence_ms / 1000.0) * sample_rate)))
    end_idx = max(start_idx, samples.size - int(round((outro_silence_ms / 1000.0) * sample_rate)))
    active_samples = samples[start_idx:end_idx] if end_idx > start_idx else samples

    active_rms = float(np.sqrt(np.mean(active_samples.astype(np.float64) ** 2)))
    rms_db = 20.0 * math.log10(max(active_rms, 1e-9))
    # Approximate integrated LUFS from active mono RMS (clamped to hum's schema bounds [-120, 24]).
    estimated_lufs = round(_clamp(rms_db - 0.691, -120.0, 24.0), 1)

    mag = _frame_stft_magnitude(
        active_samples,
        n_fft=DEFAULT_N_FFT,
        hop_length=DEFAULT_HOP_LENGTH,
    )
    onset = _compute_onset_envelope(mag)
    bpm = estimate_bpm_from_onset(onset, sample_rate, hop_length=DEFAULT_HOP_LENGTH)
    camelot_key, mode = estimate_camelot_key_from_magnitude(
        mag,
        sample_rate,
        n_fft=DEFAULT_N_FFT,
    )

    # Energy (0..1): blend active RMS loudness, onset percussiveness, and upper-band activity.
    if active_rms <= 1e-6:
        energy = 0.0
        brightness_norm = 0.0
    else:
        rms_norm = _clamp((rms_db + 32.0) / 26.0, 0.0, 1.0)
        mean_onset = float(np.mean(onset)) if onset.size > 0 else 0.0
        onset_norm = _clamp(mean_onset / 35.0, 0.0, 1.0)

        freqs = np.fft.rfftfreq(DEFAULT_N_FFT, d=1.0 / float(sample_rate))
        mean_mag = np.mean(mag.astype(np.float64), axis=0)
        mag_sum = float(np.sum(mean_mag))
        if mag_sum > 1e-10:
            centroid_hz = float(np.sum(freqs * mean_mag) / mag_sum)
            high_band_ratio = float(np.sum(mean_mag[freqs >= 1500.0]) / mag_sum)
        else:
            centroid_hz = 0.0
            high_band_ratio = 0.0

        # Perceptual log-frequency brightness across [250 Hz .. 3200 Hz] (~3.68 octaves).
        brightness_norm = (
            _clamp(math.log2(max(centroid_hz, 250.0) / 250.0) / math.log2(3200.0 / 250.0), 0.0, 1.0)
            if centroid_hz > 0.0
            else 0.0
        )
        high_activity_norm = _clamp(high_band_ratio / 0.45, 0.0, 1.0)
        energy = _clamp(
            0.65 * rms_norm + 0.20 * onset_norm + 0.15 * high_activity_norm,
            0.0,
            1.0,
        )

    # Valence (0..1): blend major/minor mode, perceptual brightness, and tempo buoyancy.
    mode_score = 0.68 if mode == "major" else 0.34 if mode == "minor" else 0.5
    tempo_norm = _clamp((bpm - 70.0) / 75.0, 0.0, 1.0) if bpm is not None else 0.25
    valence = _clamp(
        0.42 * mode_score + 0.38 * brightness_norm + 0.20 * tempo_norm,
        0.0,
        1.0,
    )

    result = AudioFeaturesResult(
        bpm=bpm,
        musical_key=camelot_key,
        energy=round(energy, 3),
        valence=round(valence, 3),
        intro_silence_ms=intro_silence_ms,
        outro_silence_ms=outro_silence_ms,
        estimated_lufs=estimated_lufs,
    )
    validate_audio_features(result)
    return result


def validate_audio_features(features: AudioFeaturesResult) -> None:
    """Validate DSP features against hum's SQLite CHECK and domain schema bounds before persisting."""
    if features.bpm is not None and (
        not math.isfinite(features.bpm) or features.bpm <= 0.0 or features.bpm > MAX_VALID_BPM
    ):
        raise ValueError(f"Invalid BPM (must be in (0, {MAX_VALID_BPM:g}]): {features.bpm!r}")
    if features.musical_key is not None and features.musical_key not in VALID_CAMELOT_KEYS:
        raise ValueError(f"Invalid Camelot musical_key: {features.musical_key!r}")
    if not math.isfinite(features.energy) or not (0.0 <= features.energy <= 1.0):
        raise ValueError(f"Invalid energy (must be in [0, 1]): {features.energy!r}")
    if not math.isfinite(features.valence) or not (0.0 <= features.valence <= 1.0):
        raise ValueError(f"Invalid valence (must be in [0, 1]): {features.valence!r}")
    if features.intro_silence_ms < 0:
        raise ValueError(f"Invalid intro_silence_ms (must be >= 0): {features.intro_silence_ms!r}")
    if features.outro_silence_ms < 0:
        raise ValueError(f"Invalid outro_silence_ms (must be >= 0): {features.outro_silence_ms!r}")


def resolve_contained_audio_path(library_root_path: str, relative_path: str) -> Path:
    """Resolve track audio path and verify canonical realpath containment inside LibraryRoot."""
    if "\x00" in library_root_path or "\x00" in relative_path:
        raise ValueError(f"Audio path contains NUL byte: {relative_path!r}")

    root_real = os.path.realpath(library_root_path)
    joined = os.path.join(root_real, relative_path)
    target_real = os.path.realpath(joined)

    root_norm = os.path.normcase(root_real)
    target_norm = os.path.normcase(target_real)

    try:
        common = os.path.commonpath([root_norm, target_norm])
    except ValueError as exc:
        raise ValueError(f"Audio path escapes library root: {relative_path!r}") from exc

    if common != root_norm or target_norm == root_norm:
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


def _has_loudness_analyzed_column(conn: sqlite3.Connection) -> bool:
    rows = conn.execute("PRAGMA table_info('track_audio_analysis')").fetchall()
    return any(str(row[1]) == "loudness_analyzed" for row in rows)


def upsert_python_dsp_features(
    conn: sqlite3.Connection,
    track_id: str,
    features: AudioFeaturesResult,
    *,
    now_iso: str | None = None,
) -> None:
    """Upsert `python_dsp` AudioFeatures into `track_audio_analysis`, preserving existing loudness/EQ."""
    validate_audio_features(features)
    timestamp = now_iso or utc_now_iso()
    fallback_lufs = _clamp(features.estimated_lufs, -120.0, 24.0)
    fallback_preamp = round(_clamp(LOUDNESS_TARGET_LUFS - fallback_lufs, -4.0, 6.0), 1)
    include_loudness_flag = _has_loudness_analyzed_column(conn)

    with conn:
        if include_loudness_flag:
            conn.execute(
                """
                INSERT INTO track_audio_analysis (
                    track_id,
                    integrated_lufs,
                    recommended_preamp_db,
                    hz60,
                    hz230,
                    hz910,
                    hz3600,
                    hz14000,
                    analyzed_at,
                    bpm,
                    musical_key,
                    energy,
                    valence,
                    intro_silence_ms,
                    outro_silence_ms,
                    features_source,
                    loudness_analyzed
                )
                VALUES (?, ?, ?, 0, 0, 0, 0, 0, ?, ?, ?, ?, ?, ?, ?, 'python_dsp', 0)
                ON CONFLICT(track_id) DO UPDATE SET
                    bpm = excluded.bpm,
                    musical_key = excluded.musical_key,
                    energy = excluded.energy,
                    valence = excluded.valence,
                    intro_silence_ms = excluded.intro_silence_ms,
                    outro_silence_ms = excluded.outro_silence_ms,
                    features_source = 'python_dsp'
                """,
                (
                    track_id,
                    fallback_lufs,
                    fallback_preamp,
                    timestamp,
                    features.bpm,
                    features.musical_key,
                    features.energy,
                    features.valence,
                    features.intro_silence_ms,
                    features.outro_silence_ms,
                ),
            )
            return

        conn.execute(
            """
            INSERT INTO track_audio_analysis (
                track_id,
                integrated_lufs,
                recommended_preamp_db,
                hz60,
                hz230,
                hz910,
                hz3600,
                hz14000,
                analyzed_at,
                bpm,
                musical_key,
                energy,
                valence,
                intro_silence_ms,
                outro_silence_ms,
                features_source
            )
            VALUES (?, ?, ?, 0, 0, 0, 0, 0, ?, ?, ?, ?, ?, ?, ?, 'python_dsp')
            ON CONFLICT(track_id) DO UPDATE SET
                bpm = excluded.bpm,
                musical_key = excluded.musical_key,
                energy = excluded.energy,
                valence = excluded.valence,
                intro_silence_ms = excluded.intro_silence_ms,
                outro_silence_ms = excluded.outro_silence_ms,
                features_source = 'python_dsp'
            """,
            (
                track_id,
                fallback_lufs,
                fallback_preamp,
                timestamp,
                features.bpm,
                features.musical_key,
                features.energy,
                features.valence,
                features.intro_silence_ms,
                features.outro_silence_ms,
            ),
        )
