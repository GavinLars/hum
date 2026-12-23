# Spec 007: `hum` v7 — Multi-User Profiles, Metadata Cleanup, Audio Flow & Crossfade, Auto-Vibes, and `hum` DJ

- **Status**: Complete (Tickets `052`–`061` merged on `main`, closed by [Batch Retro 007](../retros/007-tickets-058-to-060.md))
- **Last Completed Ticket**: Ticket `061` (Batch Retro 007)
- **Previous Milestone**: [Spec 006 (v6 Complete — Ticket 051)](006-v6-daily-polish-family-mode-and-discovery.md) & [Batch Retro 005](../retros/005-tickets-048-to-051.md)
- **Glossary Updates**: Minted `Profile`, `AudioFeatures`, `FlowOrder`, `SleepTimer`, `DjSession` / `DjSet`, and `MetadataCleanupPlan` in [docs/glossary.md](../glossary.md).
- **New ADR**: [ADR 006: Multi-User Profiles, Hybrid Audio Features, and Cross-Device Flow](../adr/006-multi-user-profiles-audio-features-and-cross-device-flow.md).

## Context & Goals

Spec 007 elevates `hum` from a single-user music player into a household-ready, intelligent listening system:
1. **Multi-User `Profile`s**: Let Gavin's brother (and any household member) use `hum` with completely separate `Playlist`s, `SmartPlaylist`s, `Preference`s, `PlayEvent` history, Recap, `FamilyMode`, EQ, and `hum` DJ taste—while sharing the same ~2,772-track library.
2. **Non-Destructive Metadata Cleanup Tools**: Clean up real-world library warts (duplicate artist aliases, `"Artist - "` / `(Official Audio)` title junk, inconsistent release years) safely in SQLite with dry-run previews and batch undo.
3. **`AudioFeatures` + Auto-Assigned `Vibe` Tags**: Compute BPM, Camelot musical key, energy, valence, and intro/outro silence envelopes (via instant server heuristics + optional high-precision local Python DSP CLI) and automatically populate all 7 `Vibe`s without manual per-track tagging—always honoring manual user overrides.
4. **Cross-Device `FlowOrder`, `SleepTimer` & Desktop Dual-Deck Crossfade**: Sequence queues, playlists, and DJ chapters so tracks naturally flow into each other on **all devices** (including iPhone PWA), add a cross-platform `SleepTimer`, and add smooth dual-deck equal-power Crossfade on Desktop (`!isIosWebKit()`).
5. **`hum` DJ (`DjSession` / `DjSet`)**: One-tap Spotify-DJ-style personal radio that plays themed 3–5 track chapters with live reason banners, smooth `FlowOrder` transitions, instant "Switch Vibe / Next Set" pivoting, and ongoing per-`Profile` taste learning from day 1.

## Grilled Decisions & Scope

### 1. Multi-User `Profile`s (Tickets 052–053 — One-Way Door)
- **Data Model (Ticket 052)**:
  - `profiles` table + zero-data-loss migration migrating all existing personal state (`Preference`s, `Playlist`s, `SmartPlaylist`s, `PlayEvent`s, `ListeningProfile`s, `TrackEqOverride`s, `FamilyMode` & `Hide Live Recordings` settings) to the default `Gavin` profile.
  - Shared library entities (`LibraryRoot`, `Track`, `Artwork`, `Lyrics`, `CleanVariant`, `TrackAudioAnalysis`, `ArtistTopTrack`, `ScanRun`, canonical `Vibe` tags) stay global.
  - Creating a new `Profile` seeds starter `SmartPlaylist`s and built-in `ListeningProfile`s automatically.
- **Session, PIN & Picker UI (Ticket 053)**:
  - Pre-split `apps/web/src/App.tsx` (`678 → <500` lines) per Retro `005` headroom guidance.
  - Netflix-style **Profile Picker** with avatar color/initials, optional 4-digit PIN (`scrypt` + `timingSafeEqual`), cookie persistence (`hum_profile_id`), Switch Profile menu, Manage Profiles in Settings, and profile-namespaced `localStorage` playback session.

### 2. Non-Destructive Metadata Cleanup Tools (Ticket 054)
- Strictly SQLite-only per ADR 002 (original audio files on disk are never touched).
- Three focused cleanup analyzers producing a previewable `MetadataCleanupPlan`:
  1. **Artist Alias Merging**: Cluster case/punctuation/`The ` prefix variants (e.g., `The Black Eyed Peas` ↔ `Black Eyed Peas`) + custom alias merge picker.
  2. **Title Prefix & Junk Stripping**: Strip `"Artist - "` prefixes and common clutter suffixes (`(Official Audio)`, `[Lyrics]`, `(Official Video)`, `(Remastered YYYY)`).
  3. **Release-Year Normalization**: Detect missing years on albums with known peer years and flag obvious reissue year outliers within an album.
- Dry-run before/after diff table with per-item checkboxes + transactional batch apply + 1-click **Undo Last Cleanup Batch** snapshot.
- Lazy-loaded UI reachable from Settings so `index-*.js` stays lean.

### 3. Hybrid `AudioFeatures` & Auto-Assigned `Vibe` Tags (Tickets 055–056)
- **`AudioFeatures` (Ticket 055 — One-Way Door)**:
  - Extend `track_audio_analysis` with `bpm`, `musical_key` (Camelot `1A`–`12B`), `energy` (`0..1`), `valence` (`0..1`), `intro_silence_ms`, `outro_silence_ms`, and `features_source` (`'heuristic' | 'python_dsp'`).
  - Built-in server heuristic estimator computes baseline features immediately from LUFS, 5-band EQ, genres, and duration.
  - Isolated local Python CLI (`scripts/audio-features/` in gitignored `.venv-audio-features/`) computes high-accuracy DSP BPM, Camelot key, energy, valence, and intro/outro fade points read-only against `C:\Users\gavin\Music` and upserts into SQLite (`WAL` + `busy_timeout`), resumable with `--limit`, `--force`, `--dry-run`.
- **Auto-Vibes (Ticket 056)**:
  - Score and assign all 7 canonical `Vibe`s (`car`, `flight`, `focus`, `gym`, `late-night`, `chill`, `hype`) across the library from `AudioFeatures` + `TrackAudioAnalysis` + genre/duration/live/lyrics cues.
  - Track tag provenance (`auto` vs `manual`) and explicit user suppressions (`track_vibe_overrides`) so removing a Vibe from a track is permanently respected.
  - Settings trigger (**Auto-Tag Library Vibes**) + automatic tagging for newly analyzed tracks.

### 4. Mid-Milestone Batch Retro (Ticket 057)
- Run Batch Retro `006` across Tickets `052–056` to audit multi-profile data isolation, PIN security, SQLite parity, and Python CLI guardrails before building the audio-engine and DJ tickets.

### 5. `FlowOrder` Smart Transitions, `SleepTimer` & Desktop Crossfade (Tickets 058–059)
- **`FlowOrder` & `SleepTimer` (Ticket 058)**:
  - Pure transition-scoring & sequencing engine in `@hum/playlist-engine` combining BPM proximity (±8% / half-double time), Camelot harmonic key distance, and smooth energy progression.
  - One-click **Smart Flow** ordering on `PlaybackQueue`, `Playlist`s, `SmartPlaylist`s, and `Vibe`s (with Undo support) — works identically on Desktop and iPhone PWA.
  - Cross-platform **`SleepTimer`** (`15m`, `30m`, `45m`, `60m`, `End of current track`) with live countdown badge in Mini-Player & Now Playing, 5s volume fade-out on Desktop, and clean pause on iOS WebKit.
- **Desktop Dual-Deck Crossfade (Ticket 059 — One-Way Door)**:
  - Pre-split `apps/web/src/hooks/use-equalizer.ts` (`678 → <500` lines) per Retro `005` headroom guidance.
  - Desktop-only (`!isIosWebKit()`) dual-deck equal-power Web Audio Crossfade (`Off`, `2s`–`10s`) with optional **Smart Overlap** using `introSilenceMs` / `outroSilenceMs`.
  - Integrates seamlessly with EQ, Loudness Normalization, `FlowOrder`, and fail-closed `FamilyMode` stream resolution.
  - Strictly preserves all iOS WebKit guardrails (`pnpm arch:check`).

### 6. `hum` DJ — Personal Adaptive Radio (Ticket 060)
- `DjSession` & `DjSet` chapter generator scoped to active `Profile`, respecting `FamilyMode` and `Hide Live Recordings`.
- Curates themed 3–5 track chapters (*Heavy Rotation*, *Time-of-Day Vibe Flow*, *Rediscover Liked Gems*, *High-Energy Lift*, *Artist/Genre Deep Dive*, *Fresh Additions*) sequenced with `FlowOrder`.
- Visual chapter banner explaining *why* the current set was chosen + prominent **"Switch Vibe / Next Set"** button to pivot immediately.
- Learns from existing per-profile `PlayEvent`s & `Preference`s on day 1, and records ongoing DJ completions, early skips (`<30s`), and chapter pivots in `dj_feedback` so recommendations sharpen over time.
- One-tap **"Start DJ"** hero card on `Home` + quick controls in Now Playing & Queue.

### 7. Final Batch Retro (Ticket 061)
- Run Batch Retro `007` across Tickets `058–060` to close out Spec `007` cleanly.

## Smart-Zone Ticket Plan

| Ticket | Title | Door / Model |
| :--- | :--- | :--- |
| [052](../tickets/052-multi-user-profiles-domain-and-db.md) | Multi-User `Profile`s — Domain, SQLite Migration & Profile-Scoped Repositories | One-way (DB migration) · Neon High |
| [053](../tickets/053-multi-user-profiles-api-and-picker-ui.md) | Multi-User `Profile`s — Session/PIN API, `App.tsx` Pre-Split & Profile Picker UI | One-way (session/PIN) · Neon High |
| [054](../tickets/054-metadata-cleanup-tools.md) | Non-Destructive Metadata Cleanup Tools (`MetadataCleanupPlan` & Undo) | Two-way · Neon Medium |
| [055](../tickets/055-audio-features-schema-and-analyzer-cli.md) | `AudioFeatures` Schema, Heuristic Estimator & Local Python DSP CLI | One-way (DB migration) · Neon High |
| [056](../tickets/056-auto-assigned-vibe-tags.md) | Auto-Assigned `Vibe` Tags with Manual Override Protection | Two-way · Neon Medium |
| [057](../tickets/057-batch-retro-tickets-052-to-056.md) | Batch Retro 006 (Tickets 052–056) | Guardrail ratchet · Neon High |
| [058](../tickets/058-flow-order-transitions-and-sleep-timer.md) | `FlowOrder` Smart Transitions & Cross-Platform `SleepTimer` | Two-way · Neon Medium |
| [059](../tickets/059-desktop-dual-deck-crossfade.md) | Desktop Dual-Deck Crossfade (`use-equalizer.ts` Pre-Split & iOS Guardrails) | One-way (audio engine) · Neon High |
| [060](../tickets/060-hum-dj-personal-adaptive-radio.md) | `hum` DJ — Profile-Aware Adaptive Chapter Radio (`DjSession` / `DjSet`) | Two-way · Neon High |
| [061](../tickets/061-batch-retro-tickets-058-to-060.md) | Batch Retro 007 (Tickets 058–060 & Spec 007 Closeout) | Guardrail ratchet · Neon High |
