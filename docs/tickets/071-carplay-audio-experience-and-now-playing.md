# Ticket 071: CarPlay 4-Tab Audio Experience, `hum` DJ Pivot & CarPlay Now Playing

- **Packages**: `apps/ios` (`HumApp`, `HumKit`)
- **Door Type**: One-way door (`CPTemplateApplicationSceneDelegate`, CarPlay scene manifest, and `com.apple.developer.carplay-audio` entitlement wiring; implements [ADR 007](../adr/007-user-accounts-native-ios-and-carplay-architecture.md)) | **Blast Radius**: High
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Deliver the full native **Apple CarPlay** audio experience for `hum` with 4 driver-friendly tabs (**Home / `hum` DJ**, **Library**, **Playlists & Vibes**, **Offline**) and a rich **CarPlay Now Playing** screen (`CPNowPlayingTemplate`) — verified in Xcode's CarPlay Simulator and ready for Gavin's car via TestFlight.

## Scope

1. **CarPlay Scene & Entitlement Wiring**:
   - Add `CarPlay.entitlements` with `com.apple.developer.carplay-audio = true` and register `CPTemplateApplicationSceneSessionRoleApplication` in `Info.plist` / `project.yml` pointing to `CarPlaySceneDelegate`.
   - Share the exact same `HumAPIClient`, `HumAudioEngine`, `OfflineStore`, and Keychain `AccountSession` singleton graph between the iPhone `UIWindowScene` and the CarPlay `CPTemplateApplicationScene` so starting playback on iPhone or CarPlay stays 100% synchronized.

2. **4-Tab `CPTabBarTemplate` (Apple CarPlay Human Interface Guidelines Compliant)**:
   - **Tab 1 — Home / `hum` DJ**:
     - Top action: **Start `hum` DJ** (or **Next DJ Set / Switch Vibe** when active)
     - **Continue Listening** items
     - **Quick Vibes** (`Car`, `Hype`, `Chill`, `Focus`, `Late Night`, `Gym`, `Flight`)
   - **Tab 2 — Library**:
     - **Liked Tracks** (1-tap Play / Shuffle), **Artists**, and **Albums** (respecting Apple's CarPlay list item caps `CPListTemplate.maximumItemCount` cleanly with paging/sections so CarPlay never truncates or crashes).
   - **Tab 3 — Playlists**:
     - Manual **`Playlist`s**, **`SmartPlaylist`s**, and **`Vibe`s**.
   - **Tab 4 — Offline**:
     - All downloaded **`OfflineBundle`s** — works 100% instantly with zero network calls when driving through cellular dead zones!
   - Handle cold-launch CarPlay when unauthenticated gracefully (clear single-item message: *"Open hum on iPhone to sign in"*).

3. **CarPlay Now Playing (`CPNowPlayingTemplate`)**:
   - Automatically present/update `CPNowPlayingTemplate.shared` with square `512×512` artwork, track metadata, and driver-safe custom `CPNowPlayingButton`s:
     - **Like / Dislike** toggle button (synced to `Preference` / offline outbox)
     - **Switch DJ Set** button (visible when `hum` DJ is active, immediately pivots to the next themed chapter!)
     - **Up Next** button (`isUpNextButtonEnabled = true`) opening the live `PlaybackQueue` list.

## Acceptance Criteria

1. Launching in Xcode's **CarPlay Simulator** shows all 4 tabs (`Home / DJ`, `Library`, `Playlists`, `Offline`), respects `CPListTemplate.maximumItemCount` limits, and starts playback cleanly from every tab.
2. CarPlay Now Playing displays crisp square artwork, responds to steering-wheel / head-unit play/pause/next/previous buttons, toggles Like/Dislike, and pivots `hum` DJ chapters on tap.
3. Disconnecting network in CarPlay Simulator still allows immediate browsing and playback from the **Offline** tab with zero hangs or error loops.
4. Swift unit tests cover CarPlay list-builder clamping, unauthenticated fallback state, offline tab prioritization, and DJ pivot button visibility.
5. TestFlight Internal build archives and uploads cleanly from the macOS VM on `10.0.0.1` to Gavin's iPhone Air.
