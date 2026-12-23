# Ticket 059: Desktop Dual-Deck Crossfade (`use-equalizer.ts` Pre-Split & iOS Guardrails)

- **Packages**: `apps/web`
- **Door Type**: One-way door (dual-deck Web Audio playback engine; strictly Desktop-only per [ADR 006](../adr/006-multi-user-profiles-audio-features-and-cross-device-flow.md)) | **Blast Radius**: High
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Add seamless, studio-smooth **Desktop Crossfade** (equal-power dual-deck overlap + optional smart outro/intro cueing) while keeping iPhone PWA playback 100% untouched on single-element native `<audio>`, and pre-split `apps/web/src/hooks/use-equalizer.ts` (`678 / 700`).

## Scope

1. **Proactive `use-equalizer.ts` Headroom Split (`apps/web`)**:
   - Extract EQ profile API persistence / preset helpers out of `apps/web/src/hooks/use-equalizer.ts` (`678 → <500` lines) with zero behavioral changes before touching DSP playback controls.

2. **Desktop-Only Dual-Deck Equal-Power Crossfade Engine (`apps/web/src/player/`)**:
   - Strictly gated behind `!isIosWebKit()` (and persisted per `Profile` via `profile_settings.crossfade_seconds` (`0` = Off, `2`–`10`s) and `smart_crossfade: boolean`).
   - When crossfade is enabled on Desktop (`crossfadeSeconds > 0` and `!isIosWebKit()`):
     - Pre-stage the next queue track on Deck B using `resolveStreamVariantForPlayer` (preserving `FamilyMode` fail-closed stream safety!) and `OfflineBundle` cache fallback if offline.
     - Trigger smooth equal-power gain crossfade (`cos`/`sin` curve via Web Audio `GainNode`s routed into the shared EQ / Loudness graph so both decks stay loudness-matched and EQ'd) at `duration - effectiveCrossfadeSec` (or earlier when `smartCrossfade` trims trailing `outroSilenceMs` and skips leading `introSilenceMs` on Deck B).
     - Swap Deck B -> active Deck A cleanly once fade completes, updating Now Playing, `MediaSession`, `PlayEvent` completion logging, and `PlaybackQueue` index without double-counting plays or losing seek/pause control.
     - Manual skip (`Next`/`Prev`), seek, pause, `Repeat One`, or `SleepTimer` expiry cancels any in-flight crossfade immediately and cleanly tears down the staging deck.
   - **Zero iOS WebKit Regression**:
     - On iOS WebKit, crossfade engine is completely bypassed (stays on existing single `<audio>` synchronous `ended` handoff); Settings displays an honest consumer-friendly note that Crossfade is available on Desktop while Smart Flow works on all devices.
     - Keep `scripts/check-architecture.mjs` iOS Web Audio containment guardrail green (explicitly allowlisting only the guarded Desktop Web Audio module if extracted).

3. **Settings & Quick Controls UI (`apps/web`)**:
   - Add **Crossfade** slider (`Off`, `2s`–`10s`) + **Smart Intro/Outro Overlap** toggle inside `Settings -> Audio & Playback` (synced to `profile_settings` per `Profile`).

## Acceptance Criteria

1. `apps/web/src/hooks/use-equalizer.ts` is `< 520` lines.
2. Unit & boundary tests verify equal-power gain curves, smart silence-cue clamping (never overlapping short tracks past 35% duration), immediate cancellation on manual skip/pause/seek, `FamilyMode` clean-variant resolution on Deck B, and complete bypass when `isIosWebKit()` returns `true`.
3. `pnpm arch:check` verifies iOS WebKit Web Audio & `MediaSession` guardrails remain strictly intact.
4. `pnpm check` passes cleanly.
