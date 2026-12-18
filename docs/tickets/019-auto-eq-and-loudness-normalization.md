# Ticket 019: Automatic Per-Song EQ & Loudness Normalization (`TrackAudioAnalysis`)

- **Packages**: `packages/domain`, `packages/db`, `packages/media-streamer`, `apps/server`, `apps/web`
- **Door Type**: One-way door (additive `track_audio_analysis` SQLite table) | **Blast Radius**: Medium

## Scope

Automatically analyze audio files (read-only via FFmpeg) so `hum` normalizes volume across eras/masters and applies subtle, musical per-song EQ without requiring manual slider adjustments—layered cleanly with the user's active `ListeningProfile` (`Car`, `Headphones`, `Bluetooth Speaker`, `Desktop`, `Flat`).

1. **Domain & Pure Auto-EQ Math (`packages/domain`)**:
   - Add `TrackAudioAnalysis` schema (`trackId`, `integratedLufs`, `recommendedPreampDb`, `autoEqBands: EqBands`, `analyzedAt`).
   - Add pure helper `computeAutoEqFromMeasurements({ integratedLufs, bandLevelsDb })`:
     - Loudness normalization targeting `-14 LUFS`, clamped safely to `[-6, +6]` dB `recommendedPreampDb`.
     - 5-band spectral balance (`60Hz`, `230Hz`, `910Hz`, `3.6kHz`, `14kHz`) compared against a gentle warm reference curve, scaled conservatively (`0.45x`) and clamped to `[-3.5, +3.5]` dB so every song sounds balanced without sounding artificial.
   - Update effective EQ combiner: `ListeningProfile` + (`TrackEqOverride` if manually set, otherwise `autoEqBands` when `autoEqEnabled` is ON) + (`recommendedPreampDb` when `loudnessNormalizationEnabled` is ON), safely clamped to `[-12, +12]` dB.

2. **Read-Only FFmpeg Analyzer (`packages/media-streamer`)**:
   - Keep all `node:child_process` / FFmpeg spawns strictly inside `packages/media-streamer/src` (`shell: false`, explicit argv array) to satisfy `scripts/check-subprocess-safety.mjs`.
   - Implement `analyzeTrackAudio(filePath)` running a fast read-only FFmpeg pass (`-f null -`) that measures integrated loudness (EBU R128 `ebur128` / `loudnorm`) and 5-band spectral energy (`60Hz`, `230Hz`, `910Hz`, `3.6kHz`, `14kHz`) and returns a validated `TrackAudioAnalysis` measurement.

3. **SQLite Cache & API (`packages/db`, `apps/server`)**:
   - Add idempotent migration creating `track_audio_analysis` (`track_id TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE`, `integrated_lufs REAL NOT NULL`, `recommended_preamp_db REAL NOT NULL`, `hz60 REAL NOT NULL`, `hz230 REAL NOT NULL`, `hz910 REAL NOT NULL`, `hz3600 REAL NOT NULL`, `hz14000 REAL NOT NULL`, `analyzed_at TEXT NOT NULL`).
   - Add endpoints:
     - `GET /api/tracks/:id/audio-analysis` (returns cached `TrackAudioAnalysis` or `null`)
     - `POST /api/tracks/:id/audio-analysis` (computes once via `packages/media-streamer`, caches in SQLite, returns result)
     - `POST /api/eq/analyze-library` + `GET /api/eq/analyze-library/status` (bounded background batch analyzer with concurrency 2 so the user can warm their library without pegging CPU).

4. **Auto-EQ & Loudness Controls (`apps/web`)**:
   - Add two clean toggles in the EQ & Output Mode drawer (persisted per device in `localStorage`, defaulting to **Auto-EQ: ON** and **Volume Normalization: ON** when EQ is active):
     - **Auto-EQ (Per-Song)** — automatically applies analyzed `autoEqBands` for each song (showing a subtle "Auto" badge and the computed curve; manual slider edits still override per song with a one-tap "Back to Auto" reset).
     - **Loudness Normalization** — applies `recommendedPreampDb` so quiet 80s rock and loud 2024 pop play at consistent volume.
   - When a track starts playing online without cached analysis, lazily trigger `POST /api/tracks/:id/audio-analysis` in the background and smoothly apply the curve once ready.
   - Include a small "Analyze Unanalyzed Tracks" button + progress counter in the EQ drawer (or Library Folders view).

## Acceptance Criteria

1. Pure domain tests verify LUFS-to-preamp clamping, 5-band Auto-EQ clamping (`±3.5 dB`), and precedence (`manual override > auto-EQ > flat`) layered with `ListeningProfile`.
2. Real FFmpeg integration test in `packages/media-streamer` analyzes a generated fixture audio file read-only without modifying it and returns finite LUFS + 5-band measurements.
3. Server API tests verify SQLite caching, idempotency, and batch status reporting.
4. `pnpm check` passes cleanly (including `subprocess:check` and `boot:check`).
