# Ticket 072: Batch Retro 009 (Tickets 066–071 — Native iOS, CarPlay & Spec 008 Closeout)

- **Packages**: `apps/ios`, `apps/server`, `apps/web`, `docs`
- **Door Type**: Guardrail ratchet & Spec 008 closeout audit | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Perform the final adversarial **Spec + Standards + Security** audit across the native iOS & CarPlay implementation (Tickets `066–071`), fix any edge cases discovered, verify Desktop + Server + iOS end-to-end health, and close out Spec 008 cleanly.

## Scope

1. **Adversarial Native iOS & CarPlay Audit**:
   - **Security**: Verify Bearer tokens live strictly in Keychain (never `UserDefaults` or logs), HTTPS is enforced for remote URLs, offline files are excluded from iCloud backup, and sign-out / `401` revocation wipes cached tokens and sensitive state cleanly.
   - **Audio & CarPlay Reliability**: Verify `FamilyMode` fail-closed behavior across online streaming, offline playback, and CarPlay; verify `AVAudioSession` interruption recovery (Siri, Maps, calls); verify `PlayEvent` single-counting across online & offline sync; verify CarPlay `maximumItemCount` clamping and dead-zone offline fallback.
   - **Ubiquitous Language & Ergonomics**: Verify `apps/ios/` uses exact `docs/glossary.md` terms (`Track`, `Preference`, `Playlist`, `SmartPlaylist`, `Vibe`, `OfflineBundle`, `DjSet`, `FlowOrder`, `SleepTimer`, `FamilyMode`) and zero engineering jargon leaks into user-facing SwiftUI/CarPlay copy.

2. **Verification & Documentation Closeout**:
   - Verify `pnpm check` passes 100% on Windows and `swift test` / `xcodebuild test` passes on the macOS VM.
   - Write `docs/retros/009-tickets-066-to-071.md` documenting all findings, fixes, and ratchets.
   - Update `docs/specs/008-v8-accounts-native-ios-and-carplay.md` status to `Complete` and update `docs/project-memory.md` with v8 milestone state, Account/Auth conventions, and `apps/ios/` macOS VM / TestFlight lessons learned.

## Acceptance Criteria

1. All defects found during adversarial audit are fixed with targeted Swift / Vitest regression tests.
2. `docs/retros/009-tickets-066-to-071.md` is written and `docs/project-memory.md` is updated.
3. Both Windows `pnpm check` and macOS `swift test` / Xcode TestFlight archive pass cleanly.
