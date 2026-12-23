# Ticket 069: iPhone Rich Now Playing (Synced Lyrics, Interactive Queue, `FlowOrder` & `SleepTimer`)

- **Packages**: `apps/ios` (`HumApp`, `HumKit`)
- **Door Type**: Two-way door (SwiftUI Now Playing modal and sub-sheets) | **Blast Radius**: Low
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Build the full-screen iPhone Air **Now Playing** experience with high-craft artwork presentation, live time-synced **Lyrics**, interactive **Queue** management with 1-tap **`FlowOrder`**, **`hum` DJ** chapter controls, and **`SleepTimer`**.

## Scope

1. **Full-Screen Now Playing Sheet**:
   - Large album artwork with subtle ambient color-tinted backdrop, track title, clickable Artist & Album navigation, `E` explicit badge when applicable, and `hum` DJ active chapter pill with 1-tap **"Switch Vibe / Next Set"** button.
   - Smooth interactive scrub slider (`currentTime` / `duration`), Play/Pause, Previous/Next, Shuffle, Repeat, Like/Dislike (`Preference`), and AirPlay route picker (`AVRoutePickerView`).

2. **Live Time-Synced Lyrics View**:
   - Fetches `GET /api/tracks/:id/lyrics` (or cached offline lyrics when offline).
   - Renders synced line-by-line (and enhanced word-level timestamps when available) with smooth `ScrollViewReader` auto-centering on the active line, tap-a-line-to-seek, and clean fallback for plain or instrumental tracks.

3. **Interactive Queue & `FlowOrder` Sheet**:
   - Displays **Now Playing**, **Next in Queue**, **Continue Playing From**, and **History** matching `hum`'s structured `PlaybackQueue`.
   - Supports tap-to-jump, swipe-to-remove, drag-to-reorder, and 1-tap **Smart Flow (`FlowOrder`)** button with Undo toast.

4. **`SleepTimer` Sheet**:
   - Quick presets (`15m`, `30m`, `45m`, `60m`, `End of current track`, `Off`) with live remaining countdown badge visible on Now Playing and Mini-Player.

## Acceptance Criteria

1. Now Playing sheet opens smoothly from the Mini-Player, keeps scrubber/playhead state synchronized without stutter, and supports AirPlay output switching.
2. Synced lyrics highlight and auto-scroll accurately against `HumAudioEngine` playback time, and tapping a lyric line seeks cleanly.
3. Queue reordering, swipe-to-remove, `FlowOrder` + Undo, and `SleepTimer` presets all work reliably and are covered by Swift unit tests for LRC parsing/active-line matching and queue mutations.
