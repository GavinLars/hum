# Ticket 050: Local AI Instrumental-Stem Clean Audio CLI (`scripts/clean-audio/`)

- **Packages**: `scripts/clean-audio/` (isolated Python venv + CLI runner)
- **Door Type**: Two-way door (offline batch script; strictly non-destructive on original audio files; writes cached `.opus` into `data/clean-variants/` + registers in SQLite) | **Blast Radius**: Low
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Provide a resumable, incremental **local AI clean-audio generator** on the host Windows PC so explicit tracks without an official clean version can be turned into studio-grade radio edits—dropping **only the vocal** on explicit words while keeping the beat and instrumentation 100% continuous (never cutting to dead silence), working identically on Desktop, iPhone Lock Screen, and Airplane Mode Offline Bundles.

## Scope

1. **Isolated Python Environment (`scripts/clean-audio/`)**:
   - Mirror Ticket `040`'s `scripts/lyrics/` pattern: `requirements.txt`, `setup-cleaner.ps1` (creates gitignored `.venv-clean-audio/`), `clean_audio.py`, and unit tests (`test_clean_audio.py`).
   - Add `.venv-clean-audio/` and `data/clean-variants/` to `.gitignore`.

2. **Non-Destructive Instrumental-Stem Splicing Pipeline**:
   - Read each target explicit `Track`'s original audio strictly **read-only** from `LibraryRoot` + `relative_path` (ADR 002 & ADR 005).
   - Read the track's enhanced word-level `.lrc` from SQLite `track_lyrics` (requiring word timestamps from Ticket `040` or native enhanced LRC; gracefully skip with a clear message if a track lacks word timings).
   - Match explicit words using a shared, editable profanity wordlist (`scripts/clean-audio/explicit_words.txt` aligned with `@hum/domain`'s detector) to compute exact `[startMs - 30ms, endMs + 30ms]` edit windows (merging overlapping windows cleanly).
   - Run **Demucs** (`htdemucs`, auto-detecting NVIDIA CUDA GPU with CPU fallback) to separate `vocals` and `no_vocals` (instrumental) stems.
   - Splice `no_vocals` smoothly into the original mix strictly across the explicit word windows using a short cosine/linear crossfade (~25–40ms) so there are zero clicks, zero phase pops, and **zero dead silence**.
   - Encode the resulting clean track to `.opus` (128–160 kbps) at `data/clean-variants/<trackId>.opus` and upsert `(track_id, kind='generated_audio', generated_audio_path='<trackId>.opus')` into SQLite `clean_variants` using WAL + `busy_timeout`.

3. **Incremental, Resumable CLI Ergonomics**:
   - Skip tracks that already have a `CleanVariant` (`linked_track` or `generated_audio`) unless `--force` is passed.
   - Support `--track-id <id>`, `--artist "Name"`, `--limit N`, `--dry-run` (prints detected explicit words + timestamps without running Demucs), `--pad-ms`, `--fade-ms`, and live progress + ETA.
   - Safe to `Ctrl+C` and resume cleanly.

## Acceptance Criteria

1. `python -m unittest scripts/clean-audio/test_clean_audio.py` verifies word-window extraction, overlapping-window merging, crossfade envelope math (zero clipping, smooth continuity), and SQLite `clean_variants` registration.
2. Live test on 2–3 real explicit tracks (`--limit 3`) produces smooth radio-edit `.opus` files in `data/clean-variants/` with original files untouched (`mtime`/hash unchanged), and plays seamlessly in `hum` when `FamilyMode` is toggled ON (Desktop & iPhone).
3. `pnpm check` passes cleanly (`.venv-clean-audio/` and `data/clean-variants/` gitignored, zero unused JS deps).
