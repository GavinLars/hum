# Ticket 013: Apple Music-Style Mobile Now Playing UI & PWA Manifest Polish

- **Spec**: [003-v3-ios-speed-apple-music-ui-and-lyrics.md](../specs/003-v3-ios-speed-apple-music-ui-and-lyrics.md)
- **Package**: `apps/web`
- **Door Type**: Two-way door | **Blast Radius**: Small

## Scope

1. **Apple Music-Style `MobileNowPlaying`**:
   - Eliminate left/right bars on album covers: render full-width 1:1 square artwork (`aspect-square w-full max-w-[360px] object-cover rounded-2xl shadow-2xl`) with smooth CSS scale transition (full scale while playing, slightly inset `scale-[0.88]` while paused, matching Apple Music).
   - Render a subtle, GPU-friendly blurred ambient backdrop behind the full-screen Now Playing sheet using the active track's artwork image (`blur-3xl opacity-35 saturate-150` layered over dark surface so text contrast stays high and accessible).
   - Polish spacing, typography hierarchy, scrubbing bar with timestamps, and touch targets (44px+ minimum) for one-handed iPhone use.
2. **PWA Manifest Identity Polish**:
   - Audit `apps/web/public/manifest.webmanifest` so `id`, `start_url`, `scope`, `name`, `short_name`, `theme_color`, `background_color`, and `display: "standalone"` are explicitly and cleanly configured for iOS Home Screen installation.

## Acceptance Criteria

1. Album art renders edge-to-edge 1:1 square with zero side letterboxing on iPhone viewports (390×844) and desktop.
2. Ambient blurred cover backdrop transitions smoothly between tracks while preserving high text contrast.
3. Verified with mobile-viewport screenshots in the running app.
4. `pnpm check` passes cleanly.
