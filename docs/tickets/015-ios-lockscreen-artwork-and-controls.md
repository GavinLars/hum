# Ticket 015: iOS Lock Screen Parity — Square Artwork Crop & Track Skip Controls

- **Spec**: [004-v4-lockscreen-browse-eq-and-stats.md](../specs/004-v4-lockscreen-browse-eq-and-stats.md)
- **Packages**: `apps/server`, `apps/web` (plus `packages/media-streamer` if reusing FFmpeg helper)
- **Door Type**: Two-way door | **Blast Radius**: Small

## Scope

1. **Fix iOS Lock Screen `<<` / `>>` Buttons (`apps/web`)**:
   - In `apps/web/src/player/use-audio-player.ts`, remove `seekbackward` and `seekforward` `MediaSession` action handlers (keep `play`, `pause`, `nexttrack`, `previoustrack`, and `seekto`) so iOS displays Previous/Next Track buttons matching Apple Music and Spotify instead of `↺10`/`↻10`.
2. **1:1 Square Artwork Derivative (`apps/server` + `apps/web`)**:
   - Support `?square=1` on `GET /api/artwork/:hash`: generate and cache a 512×512 center-cropped JPEG (`<hash>.square.jpg` in the artwork cache dir) that crops non-square/16:9 widescreen covers cleanly to 1:1 (`crop=min(iw\,ih):min(iw\,ih),scale=512:512`) so iOS Lock Screen never shows dark side pillarboxes.
   - Respect `scripts/check-subprocess-safety.mjs` (keep any FFmpeg spawn inside `packages/media-streamer` or use a pure JS/Node image helper—never import `child_process` inside `apps/server`!).
   - In `apps/web/src/player/media-session.ts`, point `MediaSession` artwork to `/api/artwork/:hash?square=1` with `sizes: "512x512"` and `type: "image/jpeg"` (and cache the square URL in `OfflineBundle` too).

## Acceptance Criteria

1. Unit test verifies `useAudioPlayer` registers `play`, `pause`, `nexttrack`, `previoustrack`, `seekto` and does NOT register `seekbackward` or `seekforward`.
2. Server test verifies `GET /api/artwork/:hash?square=1` returns a valid 512×512 square `image/jpeg` for a 16:9 input image and caches it on disk.
3. `pnpm check` passes cleanly (including `subprocess:check`).
