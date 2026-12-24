# Ticket 078: iOS Frontier Now Playing & Lyrics Polish (Ambient Backdrop, Line Emphasis & Haptics)

- **Packages**: `apps/ios` (`HumApp`, `HumKit`)
- **Door Type**: Two-way door (Now Playing visual craft, lyrics ergonomics, and tactile haptics) | **Blast Radius**: Low
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Bring the same Apple Music-grade frontier polish to **`NowPlayingSheet`** and **`NowPlayingLyricsView`**: animated ambient artwork color wash, expressive active-line scale & gentle blur emphasis on synced lyrics, in-sheet `±0.25s` lyrics offset nudging, and crisp tactile haptics on playback controls.

## Scope

1. **Animated Ambient Artwork Backdrop (`NowPlayingSheet`)**:
   - Smoothly cross-fade multi-stop ambient color gradients extracted from the active track's artwork (cached per `artworkHash` so track switches are instantaneous and GPU-light).
   - Subtle spring scale animation on the main album cover between playing (expanded, rich shadow) and paused (gently recessed), matching Apple Music's tactile feel.
2. **Frontier Synced Lyrics Polish (`NowPlayingLyricsView`)**:
   - Expressive active-line typography (bold, crisp white, gentle spring scale) with softly dimmed/blurred upcoming & past lines for effortless readability at a glance.
   - Clean in-sheet **Sync Offset (`-0.25s` / `Reset` / `+0.25s`)** popover pill so Gavin can fine-tune any track's lyrics timing directly from iPhone Air and persist it to `hum`'s server (`PATCH /api/tracks/:id/lyrics/offset` or existing lyrics offset endpoint).
3. **Tactile Haptics & Scrubber Polish**:
   - Subtle `UIImpactFeedbackGenerator` / `UISelectionFeedbackGenerator` feedback on Play/Pause, Next/Previous, Like/Dislike, DJ Switch Set, and lyric line tap-to-seek.
   - Responsive Apple Music-style scrub bar that expands slightly while dragging with live time readout.

## Acceptance Criteria

1. Now Playing artwork transitions, ambient backdrop cross-fades, and 120Hz synced lyrics run smoothly without frame drops or layout jumps.
2. Lyrics offset nudges update active-line timing immediately and persist cleanly to the server (with Swift unit test coverage for offset clamping/application).
3. Both Windows `pnpm check` and GitHub Actions `swift test` + iOS Simulator build pass 100%.
