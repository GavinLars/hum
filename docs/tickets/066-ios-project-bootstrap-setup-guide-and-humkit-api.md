# Ticket 066: Native iOS Bootstrap (`apps/ios/`), macOS VM/TestFlight Guide & `HumKit` API/Auth Client

- **Packages**: `apps/ios` (new Swift/SwiftUI + SwiftPM workspace), `docs/ios-setup.md`
- **Door Type**: One-way door (Native iOS project structure, XcodeGen manifest, Keychain session architecture, and macOS VM / TestFlight workflow; implements [ADR 007](../adr/007-user-accounts-native-ios-and-carplay-architecture.md)) | **Blast Radius**: High
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Bootstrap the `apps/ios/` native Swift/SwiftUI project (iOS 17+, XcodeGen `project.yml`, local SwiftPM core package `HumKit`), write the end-to-end `docs/ios-setup.md` setup guide for Gavin's macOS VM on `10.0.0.1` + Apple Developer Program + CarPlay Entitlement + TestFlight wireless deploy, and deliver a tested `HumKit` API client with persistent Keychain `AccountSession` authentication and a working Server URL / Login / Invite Sign-Up flow.

## Scope

1. **Setup & Toolchain Guide (`docs/ios-setup.md`)**:
   - Step-by-step checklist tailored to Gavin's topology (`10.0.0.1` main PC hosting `hum` + macOS VM, `https://gavins-pc.tail892ada.ts.net:4173`, iPhone Air):
     - Enrolling in Apple Developer Program (\$99/yr) & submitting the `com.apple.developer.carplay-audio` entitlement request early.
     - Setting up the macOS VM on `10.0.0.1` with Xcode + XcodeGen (`brew install xcodegen`) and syncing the repo.
     - Running Swift tests (`swift test` / `xcodebuild test`), launching iOS + CarPlay Simulators, and uploading wireless **TestFlight Internal** builds to iPhone Air (works remotely while out of town).

2. **XcodeGen Project & SwiftPM Core Package (`apps/ios/`)**:
   - `apps/ios/project.yml`: Generates `Hum.xcodeproj` cleanly (`iOS 17.0` deployment target, `UIBackgroundModes: [audio]`, `CarPlay` scene manifest ready, Bundle ID configurable via xcconfig/env so signing stays clean).
   - `apps/ios/Packages/HumKit/`: Pure Swift package containing:
     - Strict `Codable` domain models using exact `docs/glossary.md` terms (`Track`, `TrackMetadata`, `Preference`, `Playlist`, `SmartPlaylist`, `Vibe`, `PlaybackQueue`, `AudioQualityTier`, `Profile`, `DjSet`, `Lyrics`, `OfflineBundle`, `FamilyMode` settings).
     - `KeychainSessionStore`: Persists `{ serverURL, bearerToken, profile }` in iOS Keychain (`kSecAttrAccessibleAfterFirstUnlock`) so users sign in once and stay signed in forever across launches and CarPlay cold starts.
     - `HumAPIClient`: `URLSession`-backed async/await client attaching `Authorization: Bearer <token>`, enforcing strict HTTP error classification (`401` session revoked, `403`, `429`, offline/transient errors), and exposing typed endpoints for Auth (`/api/auth/login`, `/api/auth/register`, `/api/auth/me`, `/api/auth/logout`), Home, Library, Search, Playlists, SmartPlaylists, Vibes, Lyrics, DJ, Radio, FlowOrder, Preferences, PlayEvents, and Settings.

3. **iOS App Shell & Auth UI (`apps/ios/HumApp/`)**:
   - First-launch Server URL setup (pre-filled hint for Tailscale HTTPS URL) + **Sign In** and **Create Account (Invite Code)** SwiftUI views.
   - Automatic cold-start session bootstrap: resumes directly into the authenticated app shell (or offline mode if unreachable while a valid Keychain session exists) without prompting for login again.
   - Verify `apps/ios/` does not affect Windows `pnpm check`.

## Acceptance Criteria

1. `docs/ios-setup.md` provides a complete, actionable guide for Apple Developer enrollment, CarPlay entitlement request, `10.0.0.1` macOS VM setup, XcodeGen generation, and TestFlight Internal deployment.
2. `HumKit` includes Swift unit tests (`swift test`) covering Codable decoding against realistic JSON fixtures from `hum` server responses (Tracks, Home, DJ Set, Playlists, Lyrics, Auth status), URL building with `AudioQualityTier`, and Keychain/in-memory session persistence & `401` handling.
3. On macOS VM, `xcodegen generate` produces a clean `Hum.xcodeproj` that builds and runs the Login / Invite Sign-Up screen against `https://gavins-pc.tail892ada.ts.net:4173`.
4. Windows `pnpm check` remains 100% green.
