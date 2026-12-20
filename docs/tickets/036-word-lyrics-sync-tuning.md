# Ticket 036: Snappier Word-by-Word Lyrics Sync & Timing Offset Nudge

- **Packages**: `packages/domain`, `apps/web`
- **Door Type**: Two-way door | **Blast Radius**: Small
- **Recommended Model**: Gemini 4 Neon (Medium)

## Problem Statement

On standard line-synced `.lrc` tracks (no native enhanced word timestamps), line switches happen on time, but the synthesized word-by-word highlight lags behind the vocalist—primarily because word durations are stretched across the full `[line.startTimeMs, nextLine.startTimeMs]` gap (including breath/instrumental pauses at the end of a line) and `displayTimeMs` relies on coarse `timeupdate` anchors.

## Scope

1. **Tighter Vocal-Pacing Word Synthesis (`packages/domain/src/lyrics.ts`)**:
   - Refine synthesized per-word timing for lines without native word timestamps:
     - Estimate realistic active singing duration based on syllable/character count (e.g., ~260–340ms per word baseline, bounded to a realistic fraction like `<= 82%` of the inter-line gap or `maxActiveDurationMs` scaled to word count) so words finish when the singer finishes rather than dragging through trailing breath pauses.
     - Keep native enhanced `.lrc` word timings untouched whenever present.
     - Preserve the invariant that clicking any line/word always seeks to `line.startTimeMs`.

2. **Live 60fps Audio Clock Polling (`apps/web/src/components/SyncedLyricsView.tsx`, `use-audio-player.ts`)**:
   - Pass a lightweight `getCurrentAudioTime: () => number` getter (reading `audio.currentTime` directly inside `requestAnimationFrame`) so 60fps word highlight tracks the exact audio playback head with zero `timeupdate` quantization lag.

3. **Quick Sync Offset Nudge (`apps/web/src/components/SyncedLyricsView.tsx`)**:
   - Add a subtle, unobtrusive **Sync Offset (`-0.25s` / `0.0s` / `+0.25s`)** control in the Lyrics footer (persisted per-track in `localStorage`, or resettable with one click) so if an individual LRCLIB file runs slightly early or late, the user can dial it in immediately.

## Acceptance Criteria

1. Unit tests in `packages/domain/src/lyrics.test.ts` verify:
   - Short lines followed by long gaps (e.g., 3 words with an 8-second gap before the next line) finish highlighting within a natural vocal duration instead of stretching across 8 seconds.
   - Native enhanced `.lrc` word timestamps remain authoritative.
2. Browser verification confirms smooth 60fps word-by-word progression locked to the audio clock, line-start seek on click, and working sync offset nudge.
3. `pnpm check` passes cleanly.
