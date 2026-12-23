# Ticket 061a: Fix Desktop Crossfade `pause → ended` Track Restart Bug

- **Spec**: [Spec 007.5](../specs/007.5-v7-5-crossfade-recap-and-notes.md)
- **Packages**: `apps/web`
- **Door Type**: Two-way door | **Blast Radius**: Low (Desktop crossfade promotion path only; iOS WebKit remains 100% bypassed)
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Ensure Desktop dual-deck crossfade seamlessly promotes Deck B from its active crossfade playback position when Track A finishes, instead of cancelling Deck B and restarting Track B from `0:00`.

## Root Cause

Per the HTML5 Media Element specification, when an `<audio>` element reaches the end of its media resource, the browser sets `audio.ended = true` and fires a **`pause`** event *before* firing **`ended`**.
- Currently, `handlePause` in `apps/web/src/player/audio-events.ts` unconditionally invokes `ctx.onAudioPaused?.()` → `crossfade.cancel()`.
- That cancels the in-flight crossfade and tears down Deck B milliseconds before `handleEnded` runs, causing `handleEnded` to see `phase === "idle"` and fall back to loading Track B from `0:00` on Deck A.

## Scope

1. **Guard `handlePause` against end-of-track `pause` (`apps/web/src/player/audio-events.ts`)**:
   - In `handlePause`, check `audio.ended`: when `audio.ended` is true, do **not** call `ctx.onAudioPaused?.()` (manual pauses still cancel crossfade immediately as before).
2. **Finalize instead of cancel on `activeAudio.ended` (`apps/web/src/player/crossfade-engine.ts`)**:
   - In `onTimeUpdate`, if `phase === "crossfading"` and `activeAudio.ended` is true (e.g., final `timeupdate` arriving at end-of-track before `ended` or `completionTimer`), call `finalizeCrossfade()` rather than `cancel()`.
   - Verify `completionTimer` and `completeIfInFlight()` remain idempotent (only one promotion and one `PlayEvent` flush ever occur).
3. **Regression Tests (`apps/web/src/player/crossfade-engine.test.ts` & `audio-events.test.ts`)**:
   - Add a boundary test simulating the real browser event sequence during an active crossfade: `activeAudio.ended = true` → dispatch `pause` → dispatch `ended`.
   - Assert Deck B is promoted at its in-flight `currentTime` (e.g., `4.8s`, NOT reset to `0`), `clearAudioElement` is called on old Deck A (not Deck B), and outgoing `PlayEvent` is emitted exactly once.
   - Assert a *manual* `pause` (`audio.ended === false`) during crossfade still cancels Deck B immediately.
   - Verify `use-audio-player.ts` remains under the 700-line ceiling (no additions needed there).

## Acceptance Criteria

1. On Desktop with Crossfade enabled (e.g., `4s` or `6s`), Track B starts fading in as Track A ends and continues seamlessly past Track A's end without restarting from `0:00`.
2. Manual pause, seek, skip, Repeat One, `FamilyMode` toggle, and `SleepTimer` fade/expiry still cancel an in-flight crossfade immediately.
3. All iOS WebKit guardrails (`pnpm arch:check`) and `pnpm check` pass cleanly.
