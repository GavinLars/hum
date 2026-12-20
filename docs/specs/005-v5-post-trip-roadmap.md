# Spec 005: `hum` v5 — Post-Trip Roadmap (Playback Stability, Manual & Vibe Playlists, Desktop Expanded Player, Lyrics Polish, Revertible UI Overhaul)

- **Status**: Complete (Tickets `026`–`040` merged on `main`, last commit `46672c9`; pre-redesign rollback tag `v5-pre-redesign` preserved)
- **Last Completed Ticket**: Ticket 040 (`46672c9`)
- **Glossary Updates**: Minted `Playlist` (manual, duplicate-free, ordered) and `Vibe` (7 curated presets wrapped inside `SmartPlaylist`s, supporting multiple vibes per `Track` via `Tag`s).

## Grilled Decisions & Scope

### 1. iPhone / Airplane Mode Playback Stability (Priority #1 — Bug Fix)
- **Observed Symptom**: Between tracks in Airplane Mode (locked and awake), the next track appeared to start with no audio output; unlocking/reopening the app often resumed playback, sometimes jumping multiple tracks ahead or restarting the track that stopped.
- **Root Causes & Fixes**:
  1. **Synchronous `ended` handoff**: Advance the queue and assign `audio.src` + call `audio.play()` synchronously inside the `ended` handler (no React render/`useEffect` delay or async Blob swap when the Service Worker is active), preserving iOS WebKit's background audio continuity window.
  2. **SW & Range Hardening**: Verify cached AAC/MP4 responses serve clean `Content-Type`, `Accept-Ranges: bytes`, and `Content-Range` headers for iOS Safari, and prevent runaway `ended` cascades on `visibilitychange`.
  3. **Silent-Stall Watchdog & Offline Auto-Skip**: Detect when playback is supposedly active (`isPlaying`) but `currentTime` stalls or `stalled`/`waiting` hangs, attempt clean recovery, and auto-skip uncached tracks when offline (with a bounded consecutive-error guard + subtle notice).
  4. **In-App Playback Debug Log**: Lightweight ring buffer (~40 recent audio events: `ended`, `playing`, `pause`, `stalled`, `waiting`, `error`, `visibilitychange`, source type, `readyState`, `currentTime`) with a copy button tucked into Settings/Offline.

### 2. Batch Retro (Tickets 019–025)
- Run a focused batch retro across Tickets `019`–`025` before introducing new DB tables so any recurring patterns/review findings are ratcheted into `pnpm check` and `coding-standards.md`.

### 3. Manual Playlists (`Playlist`) — *One-Way Door: SQLite Schema*
- Distinct `Playlist` entity in `@hum/domain`, `@hum/db`, and `apps/server`:
  - Tables: `playlists` (`id`, `name`, `description`, `cover_style`, `cover_preset`, `cover_image_path`, `created_at`, `updated_at`) and `playlist_tracks` (`playlist_id`, `track_id`, `position`, `added_at`, with `UNIQUE(playlist_id, track_id)` enforcing zero duplicates).
  - Operations: create, rename/update, delete, add track(s) (deduped), remove track, reorder track positions, and snapshot any `SmartPlaylist`, `Vibe`, or current `PlaybackQueue` via **"Save as Playlist"**.
  - **Covers**: Auto 2×2 album artwork mosaic by default, plus curated Apple/Spotify-style gradient+icon presets (and optional custom cover upload).
  - **Unified Playlists Tab**: Manual `Playlist`s and `SmartPlaylist`s (including Vibes) live under one **Playlists** tab with a clear visual distinction between Manual and Smart.
  - **Offline Ready**: One-tap **Download for Offline** reusing `OfflineBundle`.

### 4. Vibes Wrapped Inside Smart Playlists
- **Starter Roster (exact 7; ask before adding more)**: **Car**, **Flight**, **Focus**, **Gym**, **Late Night**, **Chill**, **Hype**.
- **Multi-Vibe Support**: A single `Track` can belong to multiple `Vibe`s simultaneously using canonical lowercase `Tag`s (`car`, `flight`, `focus`, `gym`, `late-night`, `chill`, `hype`).
- **Day-1 Utility + Learning**: Surfaced inside the Smart Playlists section as curated Vibe cards. Each Vibe combines the user's explicit vibe `Tag` with smart genre/preference fallback rules (excluding `disliked` tracks) so it works immediately on day 1 and gets more personal as tracks are tagged via a quick multi-select Vibe picker on tracks and Now Playing.

### 5. Desktop In-Window Expanded Now Playing
- An in-window expanded player mode on Desktop (not OS browser fullscreen) showing large album artwork, previous/play-pause/next controls, interactive progress bar, synced lyrics, and the interactive Up Next queue side-by-side.

### 6. Lyrics Accuracy & Word-by-Word Sync
- **Accuracy & Control**: Improve LRCLIB matching (duration tolerance + album/artist/title scoring to avoid wrong edits/parenthetical mismatches) and add a **"Fix Lyrics"** drawer to pick alternate LRCLIB candidates, paste/edit `.lrc` text, or clear/re-fetch.
- **Word-by-Word Highlighting**: Render word-by-word karaoke highlighting across all synced tracks—using native enhanced `.lrc` word timings when present, and syllable/character-weighted interpolation across each line's window when only line-level timestamps exist. Clicking any lyric line always seeks cleanly to the **beginning of that line** (`line.startTimeMs`).

### 7. MusicBrainz Retry Pass
- Retry the ~87 rate-limited/missed albums from the first enrichment pass using exponential backoff and cleaner title normalization.

### 8. Apple Music / Spotify / Hybrid UI Overhaul (100% Safely Revertible)
- **Step A (Preview First)**: Build an interactive Desktop + iPhone preview showcasing all **3 directions** (**Apple Music**, **Spotify**, and **Hybrid**) so Gavin can compare them side-by-side and choose the winner.
- **Step B (Safely Revertible Implementation)**: Once Tickets `026`–`033` are merged on `main`, tag `v5-pre-redesign` on `main`, branch `git checkout -b feat/ui-redesign`, and implement the chosen design for **iPhone + Desktop together**. Reverting takes 5 seconds (`git checkout main && pnpm build:web && manage-hum-service.ps1 -Action restart`).

### Deferred to v6 / Backlog
- Explicit / Clean "Family Mode" toggle.

## Smart-Zone Ticket Plan

| Ticket | Title | Door / Model |
| :--- | :--- | :--- |
| [026](../tickets/026-ios-offline-playback-stability.md) | Fix iPhone / Airplane Mode Playback Stops & Debug Log | One-way (iOS audio lifecycle) · Neon High |
| [027](../tickets/027-batch-retro-tickets-019-to-025.md) | Batch Retro (Tickets 019–025) | Guardrail ratchet · Neon High |
| [028](../tickets/028-manual-playlists-domain-db-api.md) | Manual Playlists (`Playlist`): Domain, SQLite & API | One-way (DB migration) · Neon High |
| [029](../tickets/029-manual-playlists-ui-and-covers.md) | Manual Playlists UI, Cover Picker & Offline Download | Two-way · Neon Medium |
| [030](../tickets/030-vibes-in-smart-playlists.md) | 7 Built-In Vibes (in Smart Playlists) & Multi-Vibe Tagging | Two-way · Neon Medium |
| [031](../tickets/031-desktop-expanded-now-playing.md) | Desktop In-Window Expanded Now Playing View | Two-way · Neon Medium |
| [032](../tickets/032-lyrics-accuracy-and-word-sync.md) | Lyrics Accuracy, Fix-Lyrics Picker & Word-by-Word Sync | Two-way · Neon Medium |
| [033](../tickets/033-musicbrainz-retry-pass.md) | MusicBrainz Retry Pass (Backoff & Title Normalization) | Two-way · Neon Medium |
| [034](../tickets/034-ui-redesign-preview-and-overhaul.md) | 3-Style UI Preview (Apple / Spotify / Hybrid) & `feat/ui-redesign` | Two-way (branch-isolated) · Neon Medium |
| [035](../tickets/035-expanded-player-toggles-and-tab-home.md) | Expanded Player Independent Toggles & Active-Tab Home Nav | Two-way · Neon Medium |
| [036](../tickets/036-word-lyrics-sync-tuning.md) | Snappier Word-by-Word Lyrics Sync & ±0.25s Offset Nudge | Two-way · Neon Medium |
| [037](../tickets/037-hide-live-recordings-toggle.md) | Global "Hide Live Recordings" Toggle (With `liked` Override) | Two-way · Neon Medium |
| [038](../tickets/038-ui-redesign-audit-polish.md) | Pre-Merge UI Polish (Unanimous 3-Model Audit Fixes) | Two-way · Neon Medium |
| [039](../tickets/039-recap-math-vibe-fallbacks-and-track-order.md) | Recap Play-Count Math, Vibe Fallbacks & Album Track Order | Two-way · Neon Medium |
| [040](../tickets/040-local-ai-forced-lyrics-alignment.md) | One-Time Local AI Forced Lyrics Alignment CLI (`scripts/lyrics/`) | Two-way · Neon Medium |
