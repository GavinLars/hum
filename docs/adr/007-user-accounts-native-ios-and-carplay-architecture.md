# ADR 007: Account-Backed Profiles, Native Swift/SwiftUI iOS & CarPlay App, and High-Quality Audio Tiers

- **Status**: Accepted
- **Date**: 2026-12-22
- **Related**: [ADR 001](001-self-hosted-pwa-architecture.md), [ADR 003](003-ios-playback-and-ffmpeg-transcoding.md), [ADR 006](006-multi-user-profiles-audio-features-and-cross-device-flow.md), [Spec 008](../specs/008-v8-accounts-native-ios-and-carplay.md)

## Context

`hum` v1–v7 proved out a rich self-hosted music server and web/PWA client, but hit two fundamental boundaries as `hum` expands to daily driving on Gavin's iPhone Air and sharing with friends/family:

1. **CarPlay & iOS WebKit Ceiling**: PWAs cannot integrate with Apple CarPlay, suffer Safari offline storage quota limits, and cannot use native background download sessions or native `AVFoundation` audio session interruption handling.
2. **Household Profile Switcher vs. Real User Accounts**: ADR 006 introduced an open Netflix-style Profile Picker (`hum_profile_id` cookie + optional 4-digit PIN) designed for a single trusted household. Sharing `hum` outside a single device requires **real isolated user accounts** where invited members register and sign in once (staying signed in indefinitely like Spotify/Apple Music) without seeing or accessing other accounts or admin tools, while Gavin (`admin`) retains full oversight and the ability to inspect/impersonate any account.

Four one-way architectural decisions must be locked in before implementation begins.

## Decision

### 1. Account-Backed `Profile`s, Invite Codes, Persistent `AccountSession`s & Admin Impersonation (Extends ADR 006)
- Evolve `profiles` in place (zero-data-loss migration `0021`) rather than duplicating personal tables:
  - Add `username` (unique, case-insensitive), `password_hash` (`scrypt` + `timingSafeEqual`), `role` (`'admin' | 'member'`), and `disabled_at` to `profiles`.
  - Migrate the existing default `Gavin` profile to `role = 'admin'` with a clean one-time initial password setup flow (`POST /api/auth/setup-admin`) so existing data is preserved 100% without lockouts.
- **Invite-Only Self-Registration (`invite_codes`)**:
  - Only `'admin'` can create/revoke `InviteCode`s (storing `sha256(code)` in SQLite, with configurable `label`, `max_uses`, and optional `expires_at`).
  - New users register via `POST /api/auth/register` (`inviteCode`, `username`, `displayName`, `password`), receive a `'member'` `Profile` seeded with starter `SmartPlaylist`s and `ListeningProfile`s, and are immediately signed in.
- **Persistent, Revocable `AccountSession`s (`account_sessions`) — "Sign In Once"**:
  - Sessions are random 32-byte opaque tokens stored **hashed (`sha256`)** in `account_sessions` (`id`, `profile_id`, `token_hash`, `device_label`, `created_at`, `last_used_at`, `revoked_at`) with **no short expiration** — active users remain signed in indefinitely until explicit Logout, Password Change/Reset, Account Disable, or Admin Session Revoke.
  - **Desktop Web**: `HttpOnly; SameSite=Lax; Secure (on HTTPS)` cookie (`hum_session`) with rolling renewal (`Max-Age` refreshed on active use) so browsers never expire active sessions.
  - **Native iOS (`NativeClient`)**: `Authorization: Bearer <token>` stored in **iOS Keychain** (`kSecAttrAccessibleAfterFirstUnlock`) so background downloads and CarPlay cold launches authenticate reliably without cookies.
- **Strict Role Isolation & Admin Impersonation**:
  - `'member'` accounts have zero visibility into other `Profile`s and receive `403 Forbidden` on all admin endpoints (library roots, scans, uploads, metadata cleanup, clean-audio admin, account/invite management).
  - `'admin'` can list/manage accounts, reset passwords, revoke sessions, and enter **Admin Impersonation** (`View as <user>`) via a dedicated signed impersonation state with an unmistakable UI banner and 1-click "Return to Admin".

### 2. Pure Swift + SwiftUI + `AVFoundation` + `CarPlay` (`apps/ios/`)
- Build the dedicated `NativeClient` in **pure Swift + SwiftUI** targeting **iOS 17+** (running natively on Gavin's iPhone Air) inside `apps/ios/`, using **XcodeGen** (`project.yml`) + a local SwiftPM core package (`HumKit`) so Swift source files can be authored cleanly on Windows with zero `.pbxproj` merge conflicts.
- Reject React Native / Expo / Capacitor because `CarPlay.framework` (`CPTemplateApplicationSceneDelegate`, `CPTabBarTemplate`, `CPListTemplate`, `CPNowPlayingTemplate`) is strictly native UIKit/Swift and JS-bridge runtimes introduce background-suspension fragility in the car.
- **Build & Deploy Loop**: Run a **macOS VM on the main PC (`10.0.0.1`)** with Xcode + XcodeGen for compilation, Swift unit tests, iOS/CarPlay Simulator testing, and wireless **TestFlight Internal** uploads to Gavin's iPhone Air (using a paid Apple Developer Program membership and the `com.apple.developer.carplay-audio` entitlement).
- Keep `apps/ios/` cleanly decoupled from `pnpm` workspace builds so Windows `pnpm check` remains fast and 100% deterministic, while `HumKit` contract tests validate JSON decoding against shared fixtures from the real `hum` server.

### 3. `AudioQualityTier` (`direct`, `high`, `compact`) & Native `AVPlayer` First
- Extend `packages/media-streamer` and `GET /api/tracks/:id/stream` with canonical `AudioQualityTier` (`'direct' | 'high' | 'compact'`):
  - **`direct`**: Byte-range passthrough of the original file for iOS-native/lossless formats (`FLAC`, `ALAC`, `M4A`, `MP3`, `WAV`), automatically falling back to `high` for `.opus`/incompatible containers when requested by iOS.
  - **`high` (Default for Native iOS)**: `256 kbps` AAC-LC (`m4a`/fragmented MP4/ADTS-safe stream) — acoustically transparent to the library's ~99% `.opus` sources, hardware-decoded by iPhone Air with instant seeking and low battery use.
  - **`compact`**: `128 kbps` AAC-LC for space-saving large offline downloads.
- Use native **`AVPlayer` / `AVQueuePlayer` + `AVAudioSession` (`.playback`) + `MPNowPlayingInfoCenter` + `MPRemoteCommandCenter`** in v8 so CarPlay audio interruptions (Siri, Maps navigation ducking, phone calls) are rock-solid. Defer custom `AVAudioEngine` 5-band EQ and native iOS Crossfade cleanly to v9.

### 4. Native Disk-Backed `OfflineBundle` Store
- Store iOS `OfflineBundle` audio files, square artwork, and synced lyrics directly in app-private `FileManager` storage (`Application Support/OfflineBundles/`, excluded from iCloud backup) downloaded via background `URLSessionDownloadTask`s — eliminating Safari's PWA storage quota limits and eviction issues.
- Queue offline `PlayEvent` and `Preference` mutations locally per `profileId` and flush automatically on reconnection.

## Consequences

- **Pros**: True multi-user security with "sign in once" consumer UX; native CarPlay + Lock Screen + unlimited offline downloads on iPhone Air; transparent `256 kbps` AAC & lossless passthrough; zero disruption to the Desktop web app.
- **Cons**: Upgrading `profiles` to authenticated accounts is a high-blast-radius one-way door requiring careful zero-loss migration and RBAC testing; CarPlay real-car usage requires Apple's `com.apple.developer.carplay-audio` entitlement approval (though CarPlay Simulator works immediately on day 1); building iOS binaries requires the macOS VM on `10.0.0.1`.
