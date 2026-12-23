# Ticket 055: `AudioFeatures` Schema, Heuristic Estimator & Local Python DSP CLI

- **Packages**: `packages/domain`, `packages/db`, `apps/server`, `scripts/audio-features/`
- **Door Type**: One-way door (SQLite migration extending `track_audio_analysis` + cross-runtime Python CLI) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Store musical **`AudioFeatures`** (`bpm`, Camelot `musicalKey`, `energy`, `valence`, `introSilenceMs`, `outroSilenceMs`) in SQLite for every `Track`—populated immediately via a fast server heuristic estimator and upgradeable to studio-accurate DSP measurements via an isolated local Python CLI (`scripts/audio-features/`).

## Scope

1. **Domain & SQLite Migration (`packages/domain`, `packages/db`)**:
   - Add `CamelotKeySchema` (`1A`–`12A`, `1B`–`12B`), `AudioFeaturesSourceSchema` (`'heuristic' | 'python_dsp'`), and `AudioFeaturesSchema` in `@hum/domain`.
   - Add SQLite migration extending `track_audio_analysis` with nullable columns: `bpm`, `musical_key`, `energy`, `valence`, `intro_silence_ms`, `outro_silence_ms`, `features_source` (with `CHECK` constraints for valid ranges: `bpm > 0`, `0 <= energy <= 1`, `0 <= valence <= 1`, `intro_silence_ms >= 0`, `outro_silence_ms >= 0`).
   - Update Drizzle `schema.ts` and verify fresh + upgraded legacy parity in `schema-parity.test.ts`.
   - Expose `AudioFeatures` through `TrackAudioAnalysis` repository reads/upserts (preserving existing `python_dsp` rows so heuristic passes never downgrade higher-precision DSP features).

2. **Server Heuristic Estimator (`packages/domain`, `apps/server`)**:
   - Add a pure deterministic estimator `estimateHeuristicAudioFeatures(track, analysis)` using `integratedLufs`, 5-band `autoEqBands`, `genres`, and `durationSeconds` to produce sensible baseline `bpm`, `energy`, and `valence` immediately for all tracks (and newly indexed/uploaded tracks).
   - Add `POST /api/audio-features/estimate-missing` + `GET /api/audio-features/status` (counts of `python_dsp`, `heuristic`, and unanalyzed tracks) covered by `web-client-contract.test.ts`.

3. **Isolated Local Python DSP CLI (`scripts/audio-features/`)**:
   - Mirror `scripts/lyrics/` and `scripts/clean-audio/` architecture in gitignored `.venv-audio-features/` (`requirements.txt`, `analyze_features.py`, `dsp_features.py`, `test_audio_features.py`, `README.md`).
   - Read-only audio decode via sandboxed FFmpeg (`-protocol_whitelist file`, `-format_whitelist` allowlist, zero `shell=True`) -> compute BPM (beat/onset tempo), musical key mapped to Camelot (`1A`–`12B`), RMS energy (`0..1`), spectral brightness/valence (`0..1`), and intro/outro low-energy silence boundaries (`intro_silence_ms`, `outro_silence_ms`).
   - Connect to `apps/server/hum.sqlite` with `WAL` + `busy_timeout`, supporting `--limit`, `--artist`, `--track-id`, `--force`, `--dry-run`, resumable progress logging, and never mutating audio files.
   - Extend `scripts/check-architecture.mjs` Python safety & `.gitignore` checks to cover `scripts/audio-features/` and `.venv-audio-features/`.

## Acceptance Criteria

1. `schema-parity.test.ts` passes 1:1 on fresh and upgraded legacy DBs including `CHECK` constraint assertions on `bpm`, `energy`, `valence`, and silence ms.
2. Heuristic estimator tests verify deterministic outputs across diverse genres/LUFS profiles and verify `python_dsp` rows are never overwritten by heuristic passes.
3. Python `unittest` suite (`scripts/audio-features/test_audio_features.py`) verifies synthetic sine/click-track BPM, Camelot key mapping, intro/outro silence detection, and dry-run DB safety.
4. `pnpm check` passes cleanly (including extended `arch:check` Python & `.gitignore` guardrails).
