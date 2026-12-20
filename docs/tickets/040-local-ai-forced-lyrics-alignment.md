# Ticket 040: One-Time Local AI Forced Lyrics Alignment (True Word-by-Word Karaoke)

- **Packages**: `scripts/lyrics/` (isolated Python venv + CLI runner), optional lightweight status/docs in `docs/`
- **Door Type**: Two-way door (offline batch script; non-destructive on audio files; writes only to SQLite `lyrics`) | **Blast Radius**: Low
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Provide a resumable, incremental **one-time local AI forced-alignment tool** on the host Windows PC that takes each `Track`'s audio file + its existing cached LRCLIB/sidecar lyrics in SQLite, aligns every word to the vocal audio using a local GPU/CPU model, and writes **enhanced word-synced `.lrc`** (`[mm:ss.xx] <mm:ss.xx>Word1 <mm:ss.xx>Word2 ...`) back into `apps/server/hum.sqlite`—giving Desktop and iPhone (including Airplane Mode Offline Bundles) true Apple-Music-grade word-by-word karaoke with **zero AI overhead during playback**.

## Scope

1. **Isolated Local Python Aligner (`scripts/lyrics/`)**:
   - Add `scripts/lyrics/requirements.txt`, `scripts/lyrics/setup-aligner.ps1` (creates an isolated `.venv-lyrics` outside `node_modules` / gitignored), and `scripts/lyrics/align-lyrics.py`.
   - Use **forced alignment** (e.g., `stable-ts` / `faster-whisper` align or `ctc-forced-aligner` / `whisperx`—auto-detecting NVIDIA CUDA GPU with clean CPU fallback) against the track's existing lyric lines so it aligns the *exact known words* rather than re-transcribing from scratch.
   - **Never modify original audio files on disk** (ADR 002): read audio strictly read-only from `LibraryRoot` + `relative_path`, and write enhanced `.lrc` strictly to SQLite `lyrics` (WAL-safe connection with `busy_timeout`).

2. **Enhanced `.lrc` Output & Validation**:
   - Preserve line-level `[mm:ss.xx]` anchors and exact lyric text while injecting monotonic `<mm:ss.xx>` word timestamps inside each line, matching `@hum/domain`'s `parseLrc` enhanced-LRC format (so `hasWordTimings` becomes `true` natively and clicking any line still seeks to `line.startTimeMs`).
   - Sanity-check each aligned result before writing: reject corrupted outputs (dropped lines, non-monotonic timestamps, >10s drift from original line start) and fall back cleanly without overwriting good line-synced lyrics.

3. **Incremental, Resumable CLI Ergonomics**:
   - Skip tracks that already have word-level timestamps (`<mm:ss.xx>`) or `status = 'not_found'` (with optional `--fetch-missing` or `--force` flags).
   - Support `--limit N`, `--artist "Name"`, `--track-id <id>`, `--dry-run`, and live progress + ETA (`[42/2772] 1.8s/track · ETA 1h 20m`).
   - Safe to `Ctrl+C` at any point and resume later right where it left off.
   - Add `.venv-lyrics/` to `.gitignore` so `pnpm check` and `git status` stay completely clean.

## Acceptance Criteria

1. Unit test (or Python pytest/node verification test) verifies enhanced `.lrc` formatting round-trips cleanly through `@hum/domain`'s `parseLrc` with `hasWordTimings === true` and monotonic word/line timestamps.
2. Live test on 3–5 real tracks in `hum.sqlite` (`--limit 5`) verifies true word-by-word karaoke highlighting plays in `hum` (Desktop & iPhone) with zero audio file modifications and line-start seek preserved.
3. `pnpm check` passes cleanly (`.venv-lyrics/` gitignored, zero unused JS deps).
