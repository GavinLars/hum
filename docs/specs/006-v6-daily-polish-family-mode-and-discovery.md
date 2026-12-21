# Spec 006: `hum` v6 — Daily Polish, Smarter Queue & Discovery, Real-World Top Tracks, and Explicit/Clean Family Mode

- **Status**: In Progress (Last Completed Ticket: Ticket `047` — Batch Retro `004`)
- **Last Completed Milestone**: v5 (`Tickets 026–040` + Batch Retro `003`)
- **Glossary Updates**: Minted `ContentRating`, `CleanVariant`, `FamilyMode`, `ArtistTopTrack`, and `RadioSeed` in [docs/glossary.md](../glossary.md).
- **New ADR**: [ADR 005: Family Mode, Clean Variants, and Non-Destructive Instrumental-Stem Splicing](../adr/005-family-mode-clean-variants-and-non-destructive-stem-splicing.md).

## Context & Audit Inputs

Spec 006 synthesizes:
1. **Gavin's v6 goals**: Seamless Explicit / Clean `FamilyMode` (with `E` badges, linked clean-track swapping, clean-version discovery assistance, and non-destructive instrumental-stem splicing instead of dead-silence cuts) + Artist page **Top Tracks** ranked by real-world popularity.
2. **Unanimous 3-AI Live App Audit (Claude + Codex + Antigravity)** at `1440×900` and `390×844`: album track ordering, queue ergonomics & persistence, URL routing, Recap math, duplicate `Unheard Gems`, universal search, unified Settings, personalized Home, and Desktop/Mobile layout fixes.
3. **Batch Retro 003**: Proactive decomposition of `app.css` (`8,153 / 8,200`) and 6 TS files within 11 lines of the 700-line `arch:check` ceiling.

## Grilled Decisions & Scope

### 1. Proactive Codebase Decomposition (Ticket 041)
- Split `apps/web/src/styles/app.css` into focused domain stylesheets (`tokens.css`, `layout.css`, `player.css`, `playlists.css`, `mobile.css`, etc., each well under `1,500` lines) and lower the `app.css` shrink-only ceiling in `scripts/check-architecture.mjs`.
- Decompose the 6 near-cap TS files (`App.tsx`, `lyrics.ts`, `client.ts`, `offline-manager.ts`, `LibraryFoldersView.tsx`, `use-audio-player.ts`) with zero behavioral changes so all v6 feature tickets have clean headroom.

### 2. P0 Bug & Data Integrity Sweep (Ticket 042)
- **Canonical Album Track Order**: Fix album views and album playback queues sorting A–Z instead of by `(discNumber, trackNumber)` (verify default album sort + ensure existing `.opus` `TRACKNUMBER` metadata is populated/rescanned cleanly).
- **Recap Math & Play Duration Accuracy**: Fix daily average dividing by active listening days instead of the selected period (or clearly distinguish period average vs. active-day average), and investigate/guard against paused or background-tab time inflating single-day totals (e.g., Dec 20's `16h 18m`).
- **Duplicate `Unheard Gems` Cleanup**: Deduplicate identically named `Unheard Gems` smart playlists cleanly via idempotent migration/cleanup and ensure sidebar active highlights never light up multiple entries simultaneously.
- **Offline First-Load Readiness**: Ensure the Service Worker app shell + offline entry assets are verified cached before marking an `OfflineBundle` ready so first-time offline reloads never paint a blank white screen.

### 3. URL Routing, Session Persistence & Desktop/Mobile Layout Polish (Ticket 043)
- **Client-Side URL Routing**: Sync active view/entity (`#/` or History API routes for Home, Library, Album, Artist, Playlist, SmartPlaylist, Vibe, Recap, Offline, Settings) so browser Back/Forward, deep links, and reloads preserve location.
- **Playback Session Persistence**: Persist current `Track`, `PlaybackQueue`, position, shuffle/repeat state to `localStorage` so reloads restore the mini-player and resume position cleanly.
- **Unanimous Desktop & Mobile UI Fixes**:
  - Desktop mini-player: move secondary actions (`Edit Metadata`, `Assign Vibes`, `Add to Playlist`) into a `⋯` menu so track titles never truncate to 3–4 chars and long EQ pills (`Over-Ear Headphones`) never collide with `Repeat`.
  - Desktop Lyrics side panel: never occlude `Playback Queue` actions (`Save as Playlist`, `Clear Queue`, row actions).
  - Expanded Now Playing: remove duplicate `[Lyrics] [Queue]` tabs, add a solid opaque backdrop during open animation, collapse empty-lyrics panel gracefully, and clarify the lyric offset reset button (no duplicate `+0.25s` labels).
  - EQ Panel: prevent layout shift when toggling EQ on/off, never silently auto-enable Auto-EQ/Loudness when toggling master EQ, fix `Flat` profile non-zero readout, and truncate long profile names cleanly in mobile segmented tabs.
  - Dialogs & Overlays: proper focus trapping in modals/expanded player and single-layer `Escape` dismissal (closing only the topmost sheet/modal).
  - Mobile polish: add Next button to mini-player, fix `Clear Queue` / `Repeat` header wrapping, fix inverted `Albums | Artists | Tracks` above `Back` on detail views, pin mobile Lyrics offset/Fix controls, fix Recap subtitle truncation, and add artwork loading placeholders.

### 4. Universal Search (`Ctrl+K`) & Unified Settings (Ticket 044)
- **Universal Search**: Single search experience returning grouped results across `Track`s, Albums, Artists, `Playlist`s, `SmartPlaylist`s, and `Vibe`s (with typo/punctuation tolerance, recent searches, and quick `Play` / `Play Next` / `Add to Queue` actions). Desktop `Ctrl+K` shortcut; fix search-state leak across navigation and duplicate `×` clear button.
- **Unified Settings (Desktop + Mobile)**: Dedicated `Settings` view reachable from Desktop sidebar and Mobile header/navigation, consolidating Library Folders & Scanning, MusicBrainz Enrichment, `Hide Live Recordings`, `FamilyMode`, Audio/EQ defaults, and collapsed Diagnostics.

### 5. Smarter Queue & Owned-Library Autoplay / Radio (Tickets 045–046)
- **Queue Redesign (Ticket 045)**:
  - Separate **History**, **Now Playing**, and **Up Next** (showing remaining track count and remaining duration).
  - **Play-in-Context**: Clicking a track in an album/playlist/list queues the remaining context without nuking manually queued `Play Next` items.
  - **Undo Toast** for `Clear Queue` and accidental queue replacement.
  - **Shuffle State Consistency**: Reconcile Shuffle button vs. queue `In order` label.
  - **Mobile Queue Ergonomics**: Auto-scroll to active track, add `Save as Playlist`, and clean up header wrapping.
- **Autoplay & Start Radio (Ticket 046)**:
  - Seamless **Autoplay** toggle when the queue ends, plus **Start Radio** from any `Track`, artist, or album (`RadioSeed`).
  - Powered by owned-library genres, `Vibe` tags, `TrackAudioAnalysis`, and `Preference` signals, excluding `disliked` tracks and honoring `Hide Live Recordings` and `FamilyMode`.

### 6. Mid-Milestone Batch Retro (Ticket 047)
- Run Batch Retro `004` across Tickets `041–046` before landing the DB-migrating Artist Top Tracks and Family Mode tickets.

### 7. Real-World Artist "Top Tracks" & Clickable Navigation (Ticket 048)
- **Zero-Key Popularity Enrichment**: Fetch real-world top track rankings per artist via zero-key public APIs (Deezer / ListenBrainz with polite rate limiting, `AbortSignal` timeouts, and backoff), cached in SQLite (`artist_top_tracks`), matched to owned `Track`s (falling back to personal plays/likes only when an artist is not found externally).
- **Rich Artist Pages**: Display **Top Tracks** (ranked by real-world popularity, playable in context) above the artist's Discography (albums + appearances).
- **Clickable Artist & Album Links Everywhere**: Make artist and album names clickable in Mini Player, Expanded Now Playing, Recap, and Mobile `•••` `TrackActionSheet` (`Go to Album`, `Go to Artist`).

### 8. Explicit / Clean `FamilyMode` & Local AI Stem-Splice Cleaner (Tickets 049–050)
- **Domain, DB, Streaming & UI (Ticket 049 — One-Way Door)**:
  - `ContentRating` (`'explicit' | 'clean' | 'unknown'`) on `Track`s with embedded-tag + lyrics profanity detection and manual override; crisp `E` badge on explicit tracks.
  - `clean_variants` table supporting both `linked_track` (owned clean counterpart) and `generated_audio` (stem-spliced `.opus` in `data/clean-variants/`).
  - Clean-version helper: auto-suggest existing clean matches in your library + check iTunes/MusicBrainz for official clean releases.
  - Transparent stream & `OfflineBundle` swapping when `FamilyMode` is on; un-cleaned explicit tracks are hidden/skipped (never bleeped or silenced).
  - Global `FamilyMode` toggle + Review drawer in Settings/Library.
- **Local AI Instrumental-Stem Cleaner CLI (Ticket 050)**:
  - Isolated Python CLI (`scripts/clean-audio/` in gitignored `.venv-clean-audio/`) using Demucs + SQLite enhanced `.lrc` word timestamps to splice the instrumental stem across explicit words (`±30ms` with smooth crossfade) with zero dead silence and zero mutation of original files.
  - Resumable, incremental (`--limit`, `--artist`, `--track-id`, `--dry-run`), writing `.opus` to `data/clean-variants/` and registering `clean_variants` in SQLite.

### 9. Personalized Home Screen & Mobile Library Ergonomics (Ticket 051)
- Make **Home** the default landing view with library-native shelves: **Continue Listening**, **Recently Played**, **Rediscover** (liked tracks unplayed recently), **Recently Added**, and **Vibes** quick-launch cards.
- Streamline the **Mobile Library** fold (moving Quick-Access tiles to Home and collapsing secondary controls into menus so album art starts immediately above the fold).

### Deferred to Spec 007 (v7 Backlog)
- Metadata Cleanup Tools (artist alias merging e.g. `The Black Eyed Peas` / `Black Eyed Peas`, stripping `"Artist - "` title prefixes, release-year reissue normalization).
- Desktop-only Crossfade / Gapless Playback & cross-platform Sleep Timer.

## Smart-Zone Ticket Plan

| Ticket | Title | Door / Model |
| :--- | :--- | :--- |
| [041](../tickets/041-proactive-codebase-decomposition.md) | Proactive Codebase Decomposition (`app.css` & 6 Near-Cap TS Files) | Two-way (refactor) · Neon Medium |
| [042](../tickets/042-p0-bugs-album-order-recap-and-offline.md) | P0 Bugs: Album Track Order, Recap Math, Duplicate `Unheard Gems` & Offline First-Load | Two-way · Neon High |
| [043](../tickets/043-url-routing-session-persistence-and-ui-polish.md) | URL Routing, Session Persistence & Desktop/Mobile Layout Polish | Two-way · Neon Medium |
| [044](../tickets/044-universal-search-and-unified-settings.md) | Universal Search (`Ctrl+K`) & Unified Settings (Desktop + Mobile) | Two-way · Neon Medium |
| [045](../tickets/045-smarter-queue-history-context-and-undo.md) | Smarter Queue: History vs. Up Next, Play-in-Context, Undo & Shuffle Fix | Two-way · Neon High |
| [046](../tickets/046-autoplay-and-owned-library-radio.md) | Owned-Library Autoplay & Start Radio (`RadioSeed`) | Two-way · Neon Medium |
| [047](../tickets/047-batch-retro-tickets-041-to-046.md) | Batch Retro (Tickets 041–046) | Guardrail ratchet · Neon High |
| [048](../tickets/048-artist-top-tracks-and-clickable-links.md) | Artist Page "Top Tracks" (Real-World Popularity) & Clickable Artist/Album Links | One-way (DB migration) · Neon High |
| [049](../tickets/049-family-mode-clean-variants-and-badges.md) | Explicit / Clean `FamilyMode`: `ContentRating`, `CleanVariant` Swapping & UI | One-way (DB migration + streaming) · Neon High |
| [050](../tickets/050-local-ai-stem-splice-clean-audio-cli.md) | Local AI Instrumental-Stem Clean Audio CLI (`scripts/clean-audio/`) | Two-way (offline CLI) · Neon Medium |
| [051](../tickets/051-personalized-home-and-mobile-library-fold.md) | Personalized Home Screen & Streamlined Mobile Library Fold | Two-way · Neon Medium |
