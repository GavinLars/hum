# Ticket 031: Desktop In-Window Expanded Now Playing View

- **Packages**: `apps/web`
- **Door Type**: Two-way door | **Blast Radius**: Small
- **Recommended Model**: Gemini 4 Neon (Medium)

## Scope

Add a dedicated **in-window Expanded Now Playing** view on Desktop (filling the browser viewport—*not* OS/browser fullscreen API) so listening at the desk feels focused and immersive:

1. **Trigger & Dismissal (`PlayerBar.tsx`, `PlaybackChrome.tsx`)**:
   - Add an **Expand** button on the Desktop `PlayerBar` (and allow clicking the mini album art on desktop to toggle it).
   - Pressing `Escape` or clicking the top-right Collapse button closes the expanded view smoothly without interrupting audio playback.

2. **Expanded Desktop Layout (`apps/web/src/components/DesktopExpandedPlayer.tsx`)**:
   - Adaptive ambient backdrop derived from the current track's album artwork (subtle blurred/gradient wash with high text contrast).
   - **Left / Center-Left Stage**:
     - Large, crisp square `TrackArtwork`
     - Track title, artist, album, `Preference` (Like/Dislike), quick Vibes/Add-to-Playlist actions
     - Interactive seek progress bar with elapsed/remaining timestamps
     - Full transport controls: Shuffle, Previous, Play/Pause, Next, Repeat, plus Volume & EQ drawer trigger
   - **Right Stage (Synced Lyrics + Queue)**:
     - Clean segmented switch or side-by-side layout (on wide viewports `>= 1280px` show **Lyrics** and **Up Next Queue** together or toggleable cleanly on narrower desktop widths) featuring:
       - `SyncedLyricsView` (with tap-to-seek to line start)
       - Interactive **Up Next** `PlaybackQueue` (click to jump, drag-to-reorder, remove)
   - Keep `DesktopExpandedPlayer` lazy-safe or lightweight within the 500 kB chunk budget and <= 700 lines per file.

## Acceptance Criteria

1. Browser verification (desktop screenshots at 1280×800 and 1600×900) confirms expanding/collapsing never interrupts audio playback and cleanly displays album art, prev/play-pause/next, progress bar, synced lyrics, and interactive queue.
2. Keyboard shortcut (`Escape`) closes the overlay cleanly.
3. `pnpm check` passes cleanly.
