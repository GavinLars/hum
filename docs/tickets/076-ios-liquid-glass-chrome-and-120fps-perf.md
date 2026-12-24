# Ticket 076: iOS Frontier Liquid Glass Chrome, Floating Mini-Player & 120fps Image/Scroll Overhaul

- **Packages**: `apps/ios` (`HumKit`, `HumApp`)
- **Door Type**: Two-way door (Native iOS visual shell, floating Liquid Glass chrome, and image/scroll performance overhaul) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Eliminate the clunky/sluggish feel across the native iOS app and bring **iOS 26 Liquid Glass** polish to the entire `HumApp` shell: a floating frosted-glass Mini-Player pill, airy glass navigation & buttons, locked **120fps scrolling** via downsampled image caching, and crisp typography/spacing across Home, Library, and Playlists.

## Scope

1. **120fps Downsampled Image Pipeline (`HumKit` / `HumApp`)**:
   - Upgrade `ArtworkCache` with `ImageIO` thumbnail downsampling (`CGImageSourceCreateThumbnailAtIndex` to exact display pixel size instead of decoding full-res images on the main thread), memory `NSCache` with cost limits, disk cache persistence, and in-flight task deduplication so scrolling 2,700+ tracks/albums/artists never drops frames or flashes blank placeholders.
   - Add a reusable `HumRemoteImage` SwiftUI view supporting smooth cross-fade transitions, authenticated Bearer requests, and instant synchronous hit rendering when already in memory cache.

2. **Floating Liquid Glass Mini-Player & Airy Chrome (`HumApp`)**:
   - Redesign `MiniPlayerBar` into a floating **Liquid Glass pill** (`ultraThinMaterial` + subtle top hairline highlight + soft elevation shadow + ambient tint from current artwork) hovering cleanly above the bottom chrome, inspired by Apple Music iOS 26.
   - Add smooth spring transitions, swipe-left/right on the Mini-Player pill to skip tracks (with subtle haptic tick), and clean progress hairline along the bottom edge.
   - Refine `HumTheme` dark-first color hierarchy, section headers (`Title2.bold()` + subtle `>` chevrons), card radii, and safe-area breathing room on iPhone Air.

3. **Home, Library & Playlists Frontier Polish (`HumApp`)**:
   - Polish **Home**: richer `hum` DJ hero card with ambient color gradient, crisp horizontal **Continue Listening** and **Quick Vibes** carousels, and faster parallel initial load (zero cascading spinners).
   - Polish **Library & Artists**: circular real artist portraits (consuming `GET /api/artists/:name/portrait` with smooth album-art fallback) in the Artists list, snappy search, and tight Apple Music-grade track row density with `↓` offline indicator + `E` badge + `•••`.
   - Polish **Playlists & Vibes**: bold cover grids and 1-tap Play / Smart Flow (`FlowOrder`) pills.

## Acceptance Criteria

1. `ArtworkCache` downsampling, memory-hit fast path, and in-flight deduplication are covered by Swift unit tests in `HumKit`.
2. Scrolling long Track, Album, and Artist lists feels locked at 120fps with zero main-thread image decode stalls or flicker.
3. Floating Liquid Glass Mini-Player supports tap-to-expand, play/pause, and horizontal swipe-to-skip cleanly without overlapping list content.
4. Both Windows `pnpm check` and GitHub Actions `swift test` + iOS Simulator build pass 100%.
