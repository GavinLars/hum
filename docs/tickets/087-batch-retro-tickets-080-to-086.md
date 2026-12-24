# Ticket 087: Batch Retro 011 (Tickets 080–086 Adversarial Audit, Guardrail Ratchets & Spec 010 Closeout)

- **Packages**: Full monorepo (`packages/*`, `apps/server`, `apps/web`, `apps/ios`, `scripts`)
- **Door Type**: Guardrail ratchet & Spec 010 closeout | **Blast Radius**: High
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Run a comprehensive 3-axis adversarial review (**Spec Review**, **Standards Review**, **Security Review**) across Tickets `080`–`086`, fix every defect uncovered, ratchet v10 invariants deterministically into `scripts/check-architecture.mjs` and `coding-standards.md`, and close out **Spec 010 (`hum` v10)** in `docs/project-memory.md` and `docs/retros/011-tickets-080-to-086.md`.

## Scope

1. **Three-Axis Adversarial Audit (Tickets `080`–`086`)**:
   - **Spec Review**: Verify every acceptance criterion across Tickets `080`–`086` is met with zero missing requirements or unrequested scope creep.
   - **Standards Review**: Audit TypeScript strictness (zero `any`, zero unsafe casts), 700-line TS / 1,500-line CSS ceilings, `docs/glossary.md` ubiquitous language (`EditorialCollection`, `AudioRouteBinding`, zero forbidden synonyms), Swift 6 strict concurrency (`SWIFT_STRICT_CONCURRENCY = complete`, `nonisolated` pure helpers), and consumer-UI copy purity across Web JSX + SwiftUI + CarPlay.
   - **Security & Audio Lifecycle Review**:
     - `packages/media-streamer` live progressive FFmpeg streaming (`-protocol_whitelist file`, `-format_whitelist`, `shell: false`, prompt kill on HTTP abort, zero orphan FFmpeg processes, fail-closed `FamilyMode` isolation, `requireAdmin` on `TranscodePrewarmRunner` routes).
     - Migration `0024_personal_device_eq_profiles` strict scoping (only Gavin's `Profile` receives the 3 personal curves; `INSERT OR IGNORE` never overwrites existing curves; zero leak to `'member'` profiles; fresh + upgraded legacy DB 1:1 Drizzle parity).
     - `AVAudioEngineBackend` & `ProgressiveAudioStreamReader` security & lifecycle: Bearer token strictly in HTTP header (never URL/logs), temp spool files excluded from iCloud backup (`isExcludedFromBackup = true`) and cleaned up on stop/Sign Out, bounded memory ring buffer, safety peak limiter (`-0.3 dBFS`), clean `AVAudioSession` interruption / route-change / `mediaServicesWereReset` recovery, and fail-closed `FamilyMode`.
     - `NowPlayingLyricsView` `scenePhase != .active` pause, eager `VStack`, stable view identity, and `accessibilityReduceMotion`.
     - `HeroFocalPointDetector` off-main-thread execution, bounded `NSCache`, and stable quantized hero `baseHeight`.
     - `EditorialCollection` strict `Profile` isolation, `FamilyMode` + `Hide Live Recordings` enforcement, and `Cache-Control: no-store`.

2. **Deterministic Guardrail Ratchets**:
   - Extend `scripts/check-architecture.mjs` to enforce new v10 invariants deterministically on Windows CI (`pnpm check`):
     - Live FFmpeg streamer sandbox & abort-kill invariants + `TranscodePrewarmRunner` `requireAdmin` protection.
     - `AVAudioEngineBackend` / `ProgressiveAudioStreamReader` Keychain/header auth, iCloud backup exclusion on temp spool files, safety peak limiter, and Swift 6 concurrency invariants.
     - `HeroFocalPointDetector` off-main-thread + bounded cache guard.
   - Document v10 invariants concisely in `coding-standards.md`.

3. **Closeout Documentation & Real-Device Verification Checklist**:
   - Write `docs/retros/011-tickets-080-to-086.md` summarizing findings fixed, security/audio verification matrix, file-size & bundle headroom report, and a concrete **iPhone Air + CarPlay + 2009 SLK300 real-device smoke test checklist**.
   - Mark `docs/specs/010-v10-instant-avaudioengine-eq-lyrics-and-editorial-craft.md` Complete and update `docs/project-memory.md`.

## Acceptance Criteria

1. Every defect uncovered during the 3-axis audit is fixed with targeted Vitest and/or Swift XCTest regression tests.
2. `pnpm check` passes 100% on Windows with zero warnings/errors.
3. GitHub Actions macOS iOS workflow (`swift test` + `xcodebuild` Simulator build + TestFlight readiness) passes 100%.
4. `docs/retros/011-tickets-080-to-086.md`, `docs/specs/010-*.md`, `coding-standards.md`, and `docs/project-memory.md` are updated and accurate.
