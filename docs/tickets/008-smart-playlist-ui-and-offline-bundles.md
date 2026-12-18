# Ticket 008: Visual Smart Playlist Builder & iOS Offline Bundles

- **Spec**: [001-v1-core-player.md](../specs/001-v1-core-player.md)
- **Package**: `apps/web`
- **Door Type**: Two-way door | **Blast Radius**: Medium

## Scope

Complete the v1 user experience in `apps/web`:
- Visual `SmartPlaylist` rule builder supporting nested `AND`/`OR` `RuleGroup`s, `RuleCondition` editors (Preference, Genre, Tag, Artist, Album, Play Count, Date Added), live track count preview, sort order, and track limit
- **Offline Bundle** manager powered by PWA Service Worker + Cache Storage + IndexedDB:
  - One-click "Download for Offline" on any `SmartPlaylist` (using mobile-friendly transcoded AAC/MP3 profile when appropriate)
  - Progress indicator, storage size display, and bundle eviction/delete
  - Request `navigator.storage.persist()` when available
  - Offline playback fallback: player seamlessly serves cached `Track`s when offline and queues `Preference` toggles to sync when back online

## Acceptance Criteria

1. Creating and editing nested `AND`/`OR` rules updates the live preview and persists via `/api/smart-playlists`.
2. Downloading an `OfflineBundle` and toggling offline mode in DevTools plays the cached tracks with working seek and queue controls.
3. `pnpm check` passes cleanly.
