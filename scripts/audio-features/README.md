# Local Python DSP `AudioFeatures` Analyzer (`scripts/audio-features/`)

Isolated local Python CLI that computes high-accuracy DSP `AudioFeatures` for your `hum` library strictly read-only and upserts them into `apps/server/hum.sqlite` (`track_audio_analysis`, `features_source = 'python_dsp'`).

## What It Computes

- **`bpm`**: Spectral-flux onset tempo estimation with parabolic autocorrelation refinement
- **`musical_key`**: 12-bin harmonic chroma correlated against Krumhansl-Schmuckler major/minor profiles, mapped to canonical **Camelot Wheel** notation (`1A`–`12A`, `1B`–`12B`)
- **`energy`** (`0..1`): Active-segment RMS loudness, percussive onset density, and upper-band activity
- **`valence`** (`0..1`): Major/minor mode, spectral brightness centroid, and tempo buoyancy
- **`intro_silence_ms` / `outro_silence_ms`**: Leading and trailing low-energy silence envelopes for smooth Desktop Crossfade cueing

## Safety Guarantees

- **Strictly read-only**: Original audio files in `LibraryRoot` are never modified; FFmpeg decodes to memory with `-protocol_whitelist file`, an explicit audio `-format_whitelist`, and `shell=False`.
- **Canonical path containment**: Every track path is `realpath`-verified inside its `LibraryRoot`.
- **SQLite WAL + `busy_timeout`**: Safe to run alongside the live `hum` server; existing FFmpeg loudness (`integrated_lufs`) and 5-band Auto-EQ values are preserved on conflict, and server heuristic passes never downgrade `python_dsp` rows.

## Setup (`.venv-audio-features/`, gitignored)

With `uv` (recommended):

```powershell
uv venv --python 3.12 .venv-audio-features
uv pip install --python .venv-audio-features\Scripts\python.exe -r scripts\audio-features\requirements.txt
```

Or with standard Python:

```powershell
py -3 -m venv .venv-audio-features
.venv-audio-features\Scripts\python.exe -m pip install -r scripts\audio-features\requirements.txt
```

## Usage

```powershell
# Preview 10 tracks without modifying SQLite
.venv-audio-features\Scripts\python.exe scripts\audio-features\analyze_features.py --limit 10 --dry-run

# Analyze 50 tracks (resumable: skips tracks already marked python_dsp)
.venv-audio-features\Scripts\python.exe scripts\audio-features\analyze_features.py --limit 50

# Analyze a specific artist or Track ID
.venv-audio-features\Scripts\python.exe scripts\audio-features\analyze_features.py --artist "blink-182"
.venv-audio-features\Scripts\python.exe scripts\audio-features\analyze_features.py --track-id <uuid> --force

# Analyze the entire library (press Ctrl+C anytime to stop cleanly and resume later)
.venv-audio-features\Scripts\python.exe scripts\audio-features\analyze_features.py
```

## Running Unit Tests

```powershell
.venv-audio-features\Scripts\python.exe -m unittest scripts/audio-features/test_audio_features.py
```
