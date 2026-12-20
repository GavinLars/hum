# Ticket 035: Expanded Player Toggles & Tab-Home Navigation Polish

- **Packages**: `apps/web`
- **Branch**: `feat/ui-redesign` (before merging to `main`)
- **Door Type**: Two-way door | **Blast Radius**: Small
- **Recommended Model**: Gemini 4 Neon (Medium)

## Scope

Polish two high-frequency desktop & mobile navigation ergonomics on `feat/ui-redesign`:

1. **Independent Lyrics & Queue Toggles in Desktop Expanded Now Playing (`DesktopExpandedPlayer.tsx`, `app.css`)**:
   - Add two explicit toggle buttons in the Expanded Now Playing header/controls: **Lyrics** (on/off) and **Queue** (on/off).
   - Support all 4 states cleanly:
     - **Both OFF**: Centered hero album artwork + title/artist + progress bar + transport controls (clean, distraction-free).
     - **Lyrics ON, Queue OFF**: Artwork/controls on the left, Synced Lyrics on the right.
     - **Queue ON, Lyrics OFF**: Artwork/controls on the left, interactive Up Next Queue on the right.
     - **Both ON**: Artwork/controls on the left, Lyrics + Queue on the right (side-by-side on wide screens or cleanly split).
   - Persist the user's preferred toggle state in `localStorage` so reopening Expanded Now Playing remembers their layout.

2. **Re-Click Active Tab → Return to Tab Home (`App.tsx`, `Sidebar.tsx`, `MobileTabBar.tsx`, `LibraryBrowseView.tsx`, `SmartPlaylistsView.tsx`)**:
   - Clicking an already-active top-level tab (**Playlists**, **Library / Albums**, **Offline**, **Recap**, **Folders**) in either the Desktop Sidebar or Mobile Tab Bar resets any nested detail view back to that tab's root/home view (e.g., viewing a specific Manual Playlist, Smart Playlist, Vibe, Album, or Artist → clicking **Playlists** or **Library** jumps straight back to the root list and scrolls to top).

## Acceptance Criteria

1. Browser verification (Desktop + Mobile) confirms:
   - All 4 Lyrics/Queue toggle combinations render cleanly in Desktop Expanded Now Playing without clipping or interrupting playback.
   - Re-clicking **Playlists** from inside a Playlist/Vibe returns to Playlists home; re-clicking **Library** from inside an Album/Artist returns to Library home.
2. `pnpm check` passes cleanly.
