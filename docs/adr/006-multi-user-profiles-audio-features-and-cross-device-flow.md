# ADR 006: Multi-User Profiles, Hybrid Audio Features, and Cross-Device Flow

- **Status**: Accepted
- **Date**: 2026-12-22
- **Related**: [ADR 002](002-sqlite-wal-and-non-destructive-metadata.md), [ADR 003](003-ios-playback-and-ffmpeg-transcoding.md), [ADR 005](005-family-mode-clean-variants-and-non-destructive-stem-splicing.md), [Spec 007](../specs/007-v7-profiles-cleanup-audio-flow-and-dj.md)

## Context

`hum` v7 introduces four tightly linked capabilities:
1. **Household Multi-User `Profile`s** (so Gavin and his brother can share the same host music library without sharing playlists, likes, listening history, Recap, or DJ taste).
2. **Automatic `Vibe` tagging** and **transition-aware `FlowOrder` sequencing** (putting tracks together that blend well by BPM, musical key, and energy across both Desktop and iPhone).
3. **Desktop Crossfade** alongside a cross-platform **`SleepTimer`**.
4. **Personal `hum` DJ (`DjSession` / `DjSet`)** that learns each listener's habits over time.

Three architectural boundaries are one-way doors that must be decided upfront before schema migrations or audio engine changes begin.

## Decision

### 1. Household `Profile` Scoping Model (Shared Library, Per-Profile Taste)
- Introduce a `profiles` table (`id`, `name`, `avatar_color`, `pin_hash`, `is_default`, `created_at`, `updated_at`) with a zero-data-loss migration that creates the default `Gavin` profile and assigns all pre-existing personal rows to it.
- **Shared across all `Profile`s**: `library_roots`, `tracks` (including `TrackMetadata` and Metadata Cleanup edits), `artwork`, `lyrics`, `clean_variants`, `track_audio_analysis` (including `AudioFeatures`), `artist_top_tracks`, `scan_runs`, and canonical `Vibe` tags (so Auto-Vibes enrich the whole library once).
- **Scoped per `Profile`**:
  - `Preference`s (`profile_track_preferences` keyed by `(profile_id, track_id)`)
  - Manual `Playlist`s and `SmartPlaylist`s (`profile_id` FK; new profiles receive fresh built-in starter Smart Playlists)
  - `PlayEvent`s (`play_events.profile_id` powering per-profile Recap, Continue Listening, and DJ history)
  - `ListeningProfile`s and `TrackEqOverride`s (`profile_id` FK; new profiles receive built-in EQ presets)
  - Per-profile settings (`profile_settings`: `family_mode`, `hide_live_recordings`, `dj_enabled`, `crossfade_seconds`, `smart_crossfade`)
  - `DjSession` feedback (`dj_feedback`: completions, early skips, and chapter pivots per `profile_id`)
  - Client `localStorage` playback session & queue persistence namespaced by `profileId`.
- **Selection & Auth**: Netflix-style Profile Picker remembered per browser/device via an `HttpOnly`, `SameSite=Lax` cookie (`hum_profile_id`, `Secure` on HTTPS), with optional 4-digit PIN verified via `scrypt` + `timingSafeEqual`. Existing single-passphrase server auth (if configured) remains the outer gate.

### 2. Cross-Device `FlowOrder` + Strictly Desktop-Only Dual-Deck Crossfade
- iOS WebKit makes `<audio>.volume` read-only, restricts background playback to a single native `<audio>` element, and suspends `AudioContext` on app switch/screen lock (ADR 003).
- Therefore:
  - **All devices (Desktop + iPhone PWA)** get `FlowOrder` (BPM + Camelot key + energy progression ordering), tight synchronous `ended` handoffs, and `SleepTimer` (`15m / 30m / 45m / 60m / end_of_track`).
  - **Desktop (`!isIosWebKit()`)** layers real-time dual-deck equal-power Web Audio **Crossfade** (2–10s configurable overlap + optional `introSilenceMs`/`outroSilenceMs` cueing) strictly gated behind `!isIosWebKit()` and resolving tracks through `resolveStreamVariantForPlayer` so `FamilyMode` remains fail-closed.
  - iOS WebKit MUST never instantiate `AudioContext` or dual overlapping `<audio>` decks.

### 3. Hybrid `AudioFeatures` & Non-Overwriting Auto-Vibe Provenance
- Extend `track_audio_analysis` with `AudioFeatures` (`bpm`, `musical_key`, `energy`, `valence`, `intro_silence_ms`, `outro_silence_ms`, `features_source`).
- **Hybrid population**:
  - A fast pure-TypeScript heuristic estimator runs on the server using existing LUFS, 5-band EQ spectral shape, genres, and duration so every track (and newly uploaded tracks) immediately has usable `AudioFeatures`.
  - An optional isolated local Python CLI (`scripts/audio-features/` in gitignored `.venv-audio-features/`, mirroring `scripts/lyrics/` and `scripts/clean-audio/`) computes high-accuracy DSP BPM, Camelot key, energy, valence, and intro/outro silence boundaries read-only on the host PC and upserts into SQLite (`WAL` + `busy_timeout`).
- **Manual-Override-Safe Auto-Vibes**: Auto-assigned `Vibe` tags record provenance (`source = 'auto' | 'manual'`) plus a suppression table (`track_vibe_overrides`) so if a user manually removes a `Vibe` from a `Track`, subsequent auto-tagging runs never re-add it.

## Consequences

- **Pros**: Clean multi-person household separation with zero library duplication; smooth musical flow on iPhone without compromising rock-solid iOS background playback; instant Auto-Vibes and DJ readiness on day 1 with optional high-precision local DSP upgrades.
- **Cons**: Adding `profile_id` across personal tables is a broad SQLite migration requiring thorough fresh + legacy-upgrade `schema-parity.test.ts` coverage; Desktop Crossfade requires careful dual-deck coordination with Web Audio EQ and `FamilyMode`.
