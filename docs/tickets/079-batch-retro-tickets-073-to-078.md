# Ticket 079: Batch Retro 010 (Tickets 073–078 & Spec 009 Closeout)

- **Packages**: `packages/domain`, `packages/db`, `packages/media-streamer`, `packages/library-indexer`, `apps/server`, `apps/web`, `apps/ios`, `scripts`, `docs`
- **Door Type**: Guardrail ratchet & Spec 009 closeout audit | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Run an adversarial **Spec + Standards + Security** audit across Tickets `073–078`, fix any concrete defects uncovered, ratchet deterministic guardrails into `pnpm check`, verify both Windows `pnpm check` and GitHub Actions macOS `swift test` + TestFlight release, and close out **Spec 009 (`hum` v9)** cleanly.

## Scope

1. **Adversarial Audit**:
   - **Security & Safety**: Verify `TranscodeCache` keys include `variant` (`original` vs `clean`) so `FamilyMode` can never serve cached explicit audio; verify `ArtistMedia` downloads & manual uploads enforce path containment, MIME/magic-byte checks, size caps, and `requireAdmin`; verify `scripts/artist-media/prepare-hero-video.py` obeys `coding-standards.md` Python/FFmpeg invariants (`shell=False`, `-protocol_whitelist file`, `-format_whitelist`); verify `data/transcode-cache/` and `data/artist-media/` are gitignored.
   - **iOS Audio & UI**: Verify muted artist hero video playback NEVER interrupts, ducks, or steals audio focus from `HumAudioEngine` (including CarPlay & Bluetooth); verify `ArtworkCache` downsampling memory bounds; verify 120Hz `TimelineView` pauses cleanly when playback pauses or view disappears (zero background battery drain).
   - **Headroom & Guardrails**: Audit TS file sizes (700-line cap) and eager `index-*.js` bundle budget (<500 kB), and add `arch:check` ratchets for `TranscodeCache` / `ArtistMedia` invariants.
2. **Documentation Closeout**:
   - Write `docs/retros/010-tickets-073-to-078.md`.
   - Mark `docs/specs/009-v9-frontier-ios-speed-liquid-glass-and-artist-media.md` as `Complete` and update `docs/project-memory.md` with v9 milestone state.
3. **Deploy & TestFlight**:
   - Verify `pnpm check` 100% green on Windows and GitHub Actions `swift test` + Simulator build 100% green on macOS.

## Acceptance Criteria

1. All defects found during adversarial audit are fixed with targeted Vitest / Swift regression tests.
2. `docs/retros/010-tickets-073-to-078.md` is written and `docs/project-memory.md` is updated.
3. `pnpm check` and GitHub Actions iOS build pass 100% cleanly.
