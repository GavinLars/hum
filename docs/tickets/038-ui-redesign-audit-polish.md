# Ticket 038: Pre-Merge UI Redesign Polish (Unanimous 3-Model UX Audit Fixes)

- **Packages**: `apps/web`
- **Branch**: `feat/ui-redesign` *(commit on `feat/ui-redesign` before merging to `main`)*
- **Door Type**: Two-way door | **Blast Radius**: Medium (UI/CSS/layout)
- **Recommended Model**: Gemini 4 Neon (Medium)

## Scope

Address the unanimous P0/P1 findings from the 3-way UX audit (Claude, Codex, Antigravity) on `feat/ui-redesign` before merging to `main`:

### 1. Mobile Track Rows, Touch Targets & Mini-Player Safety (P0)
- **Mobile Track Rows (`TrackList.tsx`, `app.css`)**:
  - Make the entire track row tap-to-play on mobile.
  - Keep only **Artwork + Title + Artist + a single `44×44px` `•••` overflow button** inline on mobile (instantly restoring full readable track titles instead of 3–5 character truncation).
  - Tapping `•••` opens a clean bottom action sheet with `Like`, `Dislike`, `Play Next`, `Add to Queue`, `Add to Playlist`, `Vibes`, and `Edit Track Metadata` (all `>= 44px` tap targets).
  - On Desktop, keep primary action visible and reveal secondary row actions on row hover/focus-within so track lists breathe.
- **Mobile Mini-Player & Tap Targets**:
  - Remove the `Dislike` button from the mobile mini-player (preventing accidental Dislikes next to Pause).
  - Ensure mobile segmented tabs (`Albums/Artists/Tracks`, `All/My Playlists/Smart`), back buttons, and primary action buttons (`Play`, `Shuffle`, `Download`, `Save as Playlist`) meet `>= 44px` minimum touch target height.
  - Reserve a fixed-width spacer in Queue rows when `Move to play next` is omitted on the current/next track so duration timestamps stay column-aligned.

### 2. Mobile Queue Inside Now Playing + Header & Playlists Cleanup (P0)
- **Keep Queue Inside Mobile Now Playing (`MobileNowPlaying.tsx`)**:
  - Tapping `Queue` inside Mobile Now Playing must open the Queue view **in place inside the Now Playing sheet** (matching how `Lyrics` already works), never dismissing Now Playing into a dead-end standalone page.
- **De-Clutter Mobile Headers (`AppHeader.tsx`, `LibraryBrowseView.tsx`, `SmartPlaylistsView.tsx`)**:
  - Only show the `Upload` button on views where uploading belongs (e.g., Library root / Folders)—remove the orphaned full-width `Upload` second header row on Playlists, Offline, Queue, Vibe detail, and Album detail on mobile.
  - On mobile Album/Artist detail views, hide the pinned `Library` header + `Albums / Artists / Tracks` segmented bar so `← Back to Albums` and the album artwork start cleanly near the top (respecting `env(safe-area-inset-top)`).
- **Playlists & Vibes Layout (`SmartPlaylistsView.tsx`, `app.css`)**:
  - Place the **7 Vibes** prominently without forcing users to scroll past empty-state manual-playlist walls on mobile (collapse empty manual-playlist state into a single compact creation row; eliminate redundant duplicate "Create Playlist" buttons).
  - Fix the desktop 6+1 Vibes orphan row (use a balanced 7-column or clean 4+3 grid so `Hype` is never stranded alone).
  - Clarify filter counts (don't silently sum `Smart Playlists (5) + Vibes (7)` into an unexplained `Smart (12)` without clear labeling).

### 3. Dark Scrollbars, Contrast/Typography, EQ & Offline Polish (P1)
- **Dark Scrollbars & Clean Mobile Carousel (`app.css`)**:
  - Add subtle dark-theme `scrollbar-color` / `::-webkit-scrollbar` styling across the sidebar, main pane, and drawers, and hide the horizontal scrollbar cleanly under the mobile Vibes carousel.
- **Typography, Contrast & Now Playing Room (`app.css`, `MobileNowPlaying.tsx`, `DesktopExpandedPlayer.tsx`)**:
  - Brighten dim secondary text tokens to meet `>= 4.5:1` contrast and bump tiny `10–11.5px` body/metadata labels up to `12–14px`.
  - Stop using monospace for consumer descriptions/vibe subtitles (reserve monospace for numeric timestamps/dB readouts).
  - Give track titles in Desktop Expanded Now Playing and Mobile Now Playing breathing room (allow 2 lines / full width before truncating), and add a subtle right-edge fade mask on the horizontal Vibe chips in Mobile Now Playing.
- **Remove Leaked Dev Copy & Fix Icons**:
  - Remove consumer-facing dev copy: `"Synced to SQLite"`, literal `"<audio>"` in EQ copy, and button-styled static `OPUS` badges in the Now Playing utility bar; tuck `Playback Debug Log` inside a collapsed `"Diagnostics"` disclosure at the bottom of Offline.
  - Fix the swapped icons in Mobile Now Playing (`Edit Metadata` should use a pencil/tag icon, not EQ sliders; `EQ` can use sliders/equalizer).
- **EQ & Offline Visual Fixes (`EqualizerDrawer.tsx`, `OfflineBundlesView.tsx`)**:
  - When EQ is bypassed/off, visibly dim/disable Auto-EQ, Loudness Normalization, and active crimson slider/curve highlights so the UI never contradicts itself; simplify `Bypass` + `Enable EQ` into a clear single `EQ On / Off` control.
  - In Offline: fix the misaligned empty-state subtitle (center it cleanly under the heading), use a connected `Wifi` icon (not slashed `WifiOff`) when `Online`, and shorten `"Compact AAC (iOS/Mobile)"` to `"Compact AAC"` (with helper subtext) so it never clips on mobile.

## Acceptance Criteria

1. Desktop (`1440×900`) and iPhone (`390×844`) browser verification confirms:
   - Mobile track rows in Vibes, Playlists, and Albums show full readable titles with a single `44×44px` `•••` bottom sheet.
   - Tapping `Queue` in Mobile Now Playing opens in place inside the sheet.
   - Zero bright-gray Windows scrollbars, balanced desktop Vibes grid, aligned Offline empty state & `Online` icon, and dimmed EQ controls when bypassed.
   - All iOS PWA guardrails (`env(safe-area-inset-top)`, `16px` inputs, eager offline shell, <= 700 lines/file, <= 500 kB chunks) remain intact.
2. `pnpm check` passes cleanly.
