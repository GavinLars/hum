# Ticket 026: Fix iPhone / Airplane Mode Playback Stops & Add Playback Debug Log

- **Packages**: `apps/web`
- **Door Type**: One-way door (iOS WebKit audio lifecycle) | **Blast Radius**: High
- **Recommended Model**: Gemini 4 Neon (High)

## Problem Statement

During offline / Airplane Mode listening on iPhone PWA (both locked and awake), playback randomly stops **between tracks**: the next track appears to start with no audio output, and reopening the app often resumes playback either multiple tracks ahead, on the next track, or restarting the stopped track.

## Scope

1. **Synchronous `ended` Track Handoff (`apps/web/src/player/audio-events.ts`, `use-audio-player.ts`)**:
   - Eliminate the React render + `useEffect` round-trip between `ended` and setting `audio.src` / calling `audio.play()`.
   - When `ended` fires and `advancePlaybackQueue(current, "ended")` yields a next track:
     - Synchronously update `loadedTrackIdRef`, increment `loadNonceRef`, flush listening tracker, update `MediaSession` metadata/state, assign `audio.src = apiClient.getTrackStreamUrl(nextTrackId)` (when online or when a Service Worker controller is active), call `audio.load()` and `audio.play()`, and *then* sync React state via `setQueueState(next)`.
     - Only fall back to async `resolveOfflineAudioUrl` (`Blob` URL) if `!navigator.onLine && !navigator.serviceWorker?.controller` (no SW controller).
   - Guard against duplicate/cascading `ended` events firing within a short window or on stale `loadNonce` / already-advanced tracks (prevents jumping multiple tracks ahead when iOS wakes up).

2. **Silent-Stall Watchdog & Offline Auto-Skip (`apps/web/src/player/audio-events.ts`, `use-audio-player.ts`)**:
   - Add `stalled`, `suspend`, and `emptied` diagnostics plus a lightweight playback-progress watchdog while `isPlaying && !audio.paused && !audio.ended`: if `currentTime` fails to advance across consecutive ticks while supposedly playing (e.g., iOS silent-start / suspended audio session), attempt one clean recovery (`load()` + seek to `lastKnownTime` + `play()`).
   - In `handleError`, if offline and the track is not in Cache Storage (or recovery fails), **auto-skip** to the next track in `PlaybackQueue` with a bounded consecutive-skip guard (e.g., stop after skipping `min(queueLength, 5)` consecutive uncached/errored tracks so we never infinite-loop) and surface a subtle non-blocking status notice (`Skipped uncached track`).

3. **Service Worker Offline Stream Verification (`apps/web/src/offline/sw-handler.ts`, `range-response.ts`)**:
   - Audit cached audio responses served by the SW for iOS WebKit compatibility: ensure `Accept-Ranges: bytes`, accurate `Content-Length`, `Content-Range`, and non-empty `Content-Type` (`audio/mp4` for Compact AAC, etc.) on both `200` and `206` responses.

4. **In-App Playback Debug Log (`apps/web/src/player/playback-log.ts`, `OfflineBundlesView.tsx` or Settings drawer)**:
   - Maintain a small in-memory ring buffer (last 40 events) recording timestamp, event type (`ended`, `play`, `playing`, `pause`, `stalled`, `waiting`, `error`, `visibilitychange`, `watchdog-recover`, `offline-skip`), `trackId`, `source` (`sw-or-network` | `blob`), `currentTime`, `readyState`, `networkState`, and `document.visibilityState`.
   - Expose a collapsible **"Playback Debug Log"** panel with a **Copy Log** button inside the Offline tab (so it is accessible even in Airplane Mode).

## Acceptance Criteria

1. Unit tests verify:
   - `ended` synchronously assigns `audio.src` and calls `audio.play()` before React state flush, and suppresses duplicate `ended` cascades.
   - Offline `handleError` auto-skips uncached tracks and stops cleanly once the consecutive-error guard is hit.
   - Silent-stall watchdog triggers bounded recovery when `currentTime` freezes while `isPlaying`.
   - SW range/header tests pass for `200`/`206`/`416`/`HEAD` with explicit `Content-Type` and `Accept-Ranges`.
   - Playback Debug Log ring buffer caps at 40 entries and formats cleanly for copy.
2. Live verification on desktop + mobile build (and iOS PWA deploy via `pnpm build:web` + `manage-hum-service.ps1 -Action restart`).
3. `pnpm check` passes cleanly (including `arch:check` file-size cap <= 700 lines).
