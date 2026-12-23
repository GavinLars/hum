# Spec 008: `hum` v8 — Account-Backed Profiles, High-Quality Audio Tiers, and Native iOS + CarPlay App

- **Status**: Complete (All Tickets `062`–`072` Complete — [Batch Retro 008](../retros/008-tickets-062-to-064.md) & [Batch Retro 009](../retros/009-tickets-066-to-071.md))
- **Previous Milestone**: [Spec 007 (v7 Complete — Ticket 061)](007-v7-profiles-cleanup-audio-flow-and-dj.md) & [Batch Retro 007](../retros/007-tickets-058-to-060.md)
- **Glossary Updates**: Minted `ProfileRole`, `AccountSession`, `InviteCode`, `AudioQualityTier`, and `NativeClient` (and updated `Profile`) in [docs/glossary.md](../glossary.md).
- **New ADR**: [ADR 007: Account-Backed Profiles, Native Swift/SwiftUI iOS & CarPlay App, and High-Quality Audio Tiers](../adr/007-user-accounts-native-ios-and-carplay-architecture.md).

## Context & Goals

Spec 008 elevates `hum` from a household web/PWA player into a shareable, multi-account music platform with a dedicated **native Swift/SwiftUI iOS & CarPlay app** for Gavin's iPhone Air — while keeping the Desktop web app working cleanly against the same `hum` server:

1. **Real Per-User Accounts & "Sign In Once" Sessions**: Replace the open household Profile Picker with isolated `Profile` accounts (`username` + `password`, `role: 'admin' | 'member'`), admin-generated `InviteCode` self-registration, revocable persistent `AccountSession`s (rolling `HttpOnly` cookie on Desktop; Keychain `Bearer` token on iOS), and **Admin Impersonation** so Gavin can inspect/manage all accounts while members only ever see their own.
2. **Best-Quality Audio Delivery (`AudioQualityTier`)**: Add `256 kbps` AAC-LC (`high`) transparent transcoding for `.opus` tracks alongside zero-transcode `direct` passthrough for iOS-native/lossless formats (`FLAC`, `ALAC`, `M4A`, `MP3`, `WAV`) and `128 kbps` (`compact`) for space-saving offline downloads.
3. **Native iPhone Air App (`apps/ios/`)**: Pure Swift + SwiftUI + `AVFoundation` targeting iOS 17+, built via XcodeGen on a macOS VM on `10.0.0.1` and deployed wirelessly via **TestFlight Internal**. Includes Home / `hum` DJ, Library & Universal Search, `Playlist`s / `SmartPlaylist`s / `Vibe`s, rich Now Playing (synced Lyrics, Queue, `FlowOrder`, `SleepTimer`), `FamilyMode` & Hide Live Recordings, and unlimited native background `OfflineBundle` downloads with offline `PlayEvent`/`Preference` sync.
4. **Native CarPlay Experience**: 4-tab CarPlay interface (**Home / `hum` DJ**, **Library**, **Playlists & Vibes**, **Offline**) + full CarPlay Now Playing (`CPNowPlayingTemplate`: square artwork, Like/Dislike, Switch DJ Set, Up Next) with clean offline playback in dead zones.

## Grilled Decisions & Scope

### Phase 1: Server Accounts, Persistent Sessions, High-Quality Audio & Desktop Web (Tickets 062–065)
- **Account-Backed `Profile`s & SQLite Migration `0021` (Ticket 062 — One-Way Door)**:
  - Extend `profiles` with `username`, `password_hash`, `role` (`'admin' | 'member'`), and `disabled_at`; migrate existing `Gavin` profile to `role = 'admin'` with zero data loss.
  - Add `invite_codes` (hashed codes, max uses, optional expiry, revocation) and `account_sessions` (hashed opaque tokens, device label, `last_used_at`, revocation, no short expiry).
- **Auth API, Invite Registration, Bearer + Cookie Sessions & Admin Impersonation (Ticket 063 — One-Way Door)**:
  - `POST /api/auth/setup-admin` (one-time bootstrap when admin has no password yet), `POST /api/auth/register` (validates `InviteCode`, creates `'member'` `Profile` + starter playlists/EQ, returns persistent session), `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`.
  - Dual-transport session middleware: rolling `HttpOnly` cookie (`hum_session`) for Web + `Authorization: Bearer <token>` for `NativeClient`.
  - Strict `'admin'` RBAC enforcement on library roots, scans, uploads, metadata cleanup, clean-audio admin, and user/invite management.
  - Admin Impersonation (`POST /api/admin/impersonate`, `POST /api/admin/impersonate/stop`, plus `X-Hum-Impersonate-Profile` header support for admin sessions) with fail-closed `'admin'` checks.
- **Desktop Web Auth UI, Admin Accounts Panel & `AudioQualityTier` (Ticket 064)**:
  - Replace Desktop Web open Profile Picker with clean Login / Create Account (with Invite Code) / First-Run Admin Setup flow.
  - Add lazy-loaded Admin **Accounts & Invites** panel in Settings (generate/copy/revoke `InviteCode`s, list accounts, "View as `<user>`" impersonation with persistent banner + Return to Admin, reset password, revoke sessions).
  - Hide admin-only tools from `'member'` accounts in Desktop UI.
  - Add `AudioQualityTier` (`'direct' | 'high' | 'compact'`) to `packages/domain`, `packages/media-streamer` (`256 kbps` AAC-LC for `high`, `128 kbps` for `compact`, byte-range passthrough for `direct`), and `GET /api/tracks/:id/stream?quality=...`.
- **Mid-Milestone Batch Retro 008 (Ticket 065)**:
  - Adversarial security + standards audit of Tickets `062–064` (RBAC, token hashing, invite code abuse/rate limits, impersonation escape hatches, stream quality variants) and ratchet invariants into `pnpm check` before starting Swift development.

### Phase 2: Native iOS & CarPlay App (`apps/ios/`, Tickets 066–072)
- **Toolchain, Setup Guide, XcodeGen Bootstrap & `HumKit` API Client (Ticket 066 — One-Way Door)**:
  - Author `docs/ios-setup.md` (Apple Developer Program \$99/yr + early CarPlay Audio Entitlement submission, macOS VM on `10.0.0.1` + Xcode + XcodeGen + TestFlight Internal wireless deploy).
  - Scaffold `apps/ios/` (`project.yml`, SwiftPM `HumKit` core package with Codable models matching `docs/glossary.md`, Keychain persistent `AccountSession` store, `HumAPIClient`, Server URL + Login / Invite Sign-Up SwiftUI flow, and JSON contract unit tests).
- **Native Audio Engine & Lock Screen Controls (Ticket 067 — One-Way Door)**:
  - `HumAudioEngine` (`AVAudioSession` `.playback`, `AVQueuePlayer`, authenticated `AVURLAsset` headers, `AudioQualityTier` selection, fail-closed `FamilyMode` stream resolution, `MPNowPlayingInfoCenter` with square `512×512` artwork, `MPRemoteCommandCenter` play/pause/next/prev/scrub, Siri/Maps/call interruption handling, `PlaybackQueue`, `FlowOrder`, `SleepTimer`, and `PlayEvent` reporting).
- **iPhone Core Navigation & Browse Views (Ticket 068)**:
  - 4-tab SwiftUI iPhone app: **Home / `hum` DJ** (1-tap Start DJ, live chapter banner & Switch Vibe pivot, Continue Listening, Quick Vibes), **Library & Search** (paginated Tracks, Artists, Albums, Liked, Universal Search), **Playlists** (`Playlist`s, `SmartPlaylist`s, `Vibe`s), and **Offline / Settings** (`AudioQualityTier`, `FamilyMode`, `Hide Live Recordings`, Account & Sign Out).
- **iPhone Rich Now Playing Sheet (Ticket 069)**:
  - Full-screen Now Playing sheet with artwork, scrubber, Like/Dislike, `hum` DJ chapter banner + Switch Vibe, live time-synced **Lyrics**, interactive **Queue** (`FlowOrder`, reorder/jump), and **`SleepTimer`**.
- **Native Background `OfflineBundle` Manager & Offline Sync (Ticket 070 — One-Way Door)**:
  - Disk-backed `OfflineStore` (`FileManager` + local manifest, excluded from iCloud backup) + background `URLSessionDownloadTask` downloads of any `Playlist`, `SmartPlaylist`, `Vibe`, or Album (`high` or `compact` AAC + artwork + lyrics), automatic offline fallback when signal drops, and per-profile offline queue for `PlayEvent` & `Preference` sync.
- **CarPlay Audio Experience (Ticket 071 — One-Way Door)**:
  - `CarPlaySceneDelegate` (`CPTemplateApplicationSceneDelegate`) + `CarPlay.entitlements` (`com.apple.developer.carplay-audio`), 4-tab `CPTabBarTemplate` (**Home / `hum` DJ**, **Library**, **Playlists & Vibes**, **Offline**), `CPNowPlayingTemplate` (Like/Dislike, Switch DJ Set, Up Next), offline dead-zone fallback, verified in Xcode CarPlay Simulator + TestFlight on iPhone Air.
- **Final Batch Retro 009 (Ticket 072)**:
  - Adversarial Spec + Standards + Security audit across Tickets `066–071`, verify `pnpm check` + Swift tests + TestFlight checklist, and update `docs/project-memory.md`.

### Explicitly Deferred to v9
- Native iOS `AVAudioEngine` 5-band EQ, Loudness Normalization (`-11 LUFS`), and iOS Dual-Deck Crossfade.
- Lossless/non-Opus library acquisition workflow (FLAC/ALAC downloads) — `direct` passthrough in v8 is already ready for them whenever added.
- Siri / App Intents voice control.
- Desktop-only admin authoring tools (`SmartPlaylist` rule builder, `MetadataCleanupPlan`, `FamilyMode` Demucs review, uploads, folder scanning).

## Smart-Zone Ticket Plan

| Ticket | Title | Door / Model |
| :--- | :--- | :--- |
| [062](../tickets/062-account-backed-profiles-domain-and-db.md) | Account-Backed `Profile`s, `InviteCode`s & Persistent `AccountSession`s — Domain & DB (`0021`) | One-way (DB migration) · Neon High |
| [063](../tickets/063-account-auth-api-invites-and-impersonation.md) | Account Auth API, Invite Registration, Persistent Sessions & Admin Impersonation | One-way (auth/RBAC) · Neon High |
| [064](../tickets/064-desktop-auth-ui-admin-accounts-and-audio-quality.md) | Desktop Auth UI, Admin Accounts & Invites Panel, and `AudioQualityTier` (`256k` High AAC) | Two-way · Neon Medium |
| [065](../tickets/065-batch-retro-tickets-062-to-064.md) | Batch Retro 008 (Tickets 062–064 — Auth, RBAC & Streaming Audit) | Guardrail ratchet · Neon High |
| [066](../tickets/066-ios-project-bootstrap-setup-guide-and-humkit-api.md) | Native iOS Bootstrap (`apps/ios/`), macOS VM/TestFlight Guide & `HumKit` API/Auth Client | One-way (iOS foundation) · Neon High |
| [067](../tickets/067-ios-native-audio-engine-and-lock-screen.md) | Native iOS Audio Engine (`AVQueuePlayer`), Lock Screen & Background Playback | One-way (audio engine) · Neon High |
| [068](../tickets/068-ios-core-navigation-home-dj-and-browse.md) | iPhone Core Navigation, Home / `hum` DJ, Library, Search & Playlists | Two-way · Neon Medium |
| [069](../tickets/069-ios-now-playing-lyrics-queue-and-sleep-timer.md) | iPhone Rich Now Playing (Synced Lyrics, Interactive Queue, `FlowOrder` & `SleepTimer`) | Two-way · Neon Medium |
| [070](../tickets/070-ios-native-offline-bundles-and-sync.md) | Native Background `OfflineBundle` Manager & Offline `PlayEvent`/`Preference` Sync | One-way (offline storage) · Neon High |
| [071](../tickets/071-carplay-audio-experience-and-now-playing.md) | CarPlay 4-Tab Audio Experience, `hum` DJ Pivot & CarPlay Now Playing | One-way (CarPlay scene) · Neon High |
| [072](../tickets/072-batch-retro-tickets-066-to-071.md) | Batch Retro 009 (Tickets 066–071 & Spec 008 Closeout) | Guardrail ratchet · Neon High |
