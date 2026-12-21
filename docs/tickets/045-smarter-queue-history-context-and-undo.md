# Ticket 045: Smarter Queue — History vs. Up Next, Play-in-Context, Undo & Shuffle Fix

- **Packages**: `packages/domain`, `apps/web`
- **Door Type**: Two-way door (client-side `PlaybackQueue` state model & Queue UI) | **Blast Radius**: High (core playback ergonomics; preserve iOS synchronous `ended` handoff!)
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Upgrade `PlaybackQueue` from a flat array into an intentional, Apple-Music/Spotify-grade queue that respects listening context, separates history from upcoming tracks, never silently destroys a queue without undo, and keeps shuffle state honest.

## Scope

1. **Structured `PlaybackQueue` Sections**:
   - Clearly separate **History** (already-played tracks, collapsible), **Now Playing** (pinned current track), **Next in Queue** (manually inserted `Play Next` / `Add to Queue` items), and **Continue Playing From `<Context>`** (remaining tracks from the current album/playlist/Vibe/search).
   - Display accurate remaining track count and total remaining playback duration for `Up Next` (never counting already-played History tracks).

2. **Play-in-Context & Queue Preservation**:
   - Clicking/double-clicking a track inside an Album, Playlist, SmartPlaylist, Vibe, or Track list starts that track and queues the remaining items in that context—while preserving any explicit `Play Next` items unless the user chooses to replace.
   - Fix the double-click start-then-pause bug on track rows.
   - Add an **Undo toast** (5–8s window) whenever `Clear Queue` or a destructive queue replacement occurs so accidental wipes are 1-tap reversible.

3. **Shuffle State Consistency**:
   - Reconcile the `Shuffle` button on Album/Playlist/Vibe headers with the Queue's shuffle toggle so starting shuffled playback actually activates Shuffle mode (or clearly reflects active shuffle state rather than displaying `"In order"`).
   - Toggling Shuffle off restores original context order for remaining unplayed tracks cleanly.

4. **Desktop & Mobile Queue Ergonomics**:
   - Auto-scroll to keep the active playing track visible when advancing tracks (unless the user is actively scrolling the queue).
   - Bring **Save as Playlist** to Mobile's in-sheet Queue (matching Desktop).
   - Fix `Clear Queue` and `Repeat: off` header wrapping on `390×844` mobile viewports.
   - **iOS Guardrail**: Preserve synchronous `ended` handoff in `use-audio-player.ts` so advancing between `Next in Queue` → `Continue Playing From` stays inside iOS WebKit's background audio continuity window.

## Acceptance Criteria

1. Pure domain unit tests cover `PlaybackQueue` transitions: Play-in-Context, `Play Next` insertion & preservation, `Add to Queue`, History separation, Shuffle on/off restoration, and Undo snapshot restore.
2. Advancing tracks on Desktop and Mobile updates `History` / `Now Playing` / `Up Next` counts accurately and keeps the active track scrolled into view.
3. Tapping `Shuffle` on any Album/Playlist/Vibe keeps Shuffle state consistent in both the player bar and Queue panel.
4. `Clear Queue` shows a working `Undo` toast that restores the exact prior queue and playback index.
5. `pnpm check` passes cleanly.
