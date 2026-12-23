# Ticket 070: Native Background `OfflineBundle` Manager & Offline `PlayEvent`/`Preference` Sync

- **Packages**: `apps/ios` (`HumKit`, `HumApp`)
- **Door Type**: One-way door (Native disk storage format, background `URLSessionDownloadTask` lifecycle, and offline mutation sync queue; implements [ADR 007](../adr/007-user-accounts-native-ios-and-carplay-architecture.md)) | **Blast Radius**: High
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Deliver unlimited, rock-solid native iOS **`OfflineBundle`** downloads using `FileManager` + background `URLSessionDownloadTask`s (completely free of Safari PWA storage quotas), automatic seamless offline playback in dead zones, and persistent per-profile `PlayEvent` & `Preference` sync back to the `hum` server.

## Scope

1. **Disk-Backed `OfflineStore` (`HumKit`)**:
   - Store downloaded audio files, square artwork, and lyrics inside `Application Support/HumOffline/<profileId>/` with `NSURLIsExcludedFromBackupKey = true` (so iCloud backup never bloats).
   - Maintain an atomic JSON/SQLite manifest of `OfflineBundle`s (`id`, `kind: playlist | smartPlaylist | vibe | album`, `name`, `qualityTier`, `familyModeVariant`, `trackIds`, `downloadedBytes`, `updatedAt`) plus per-track file metadata (`trackId`, `variant: "original" | "clean"`, `relativeFilePath`, `checksumOrSize`).
   - Enforce fail-closed `FamilyMode` at download AND playback time: never store or serve an `"original"` explicit audio file in a `"clean"` slot; when `FamilyMode` is enabled offline, only `"clean"` variants or non-explicit tracks are playable.

2. **Background Download Manager (`URLSessionConfiguration.background`)**:
   - Support 1-tap **Download for Offline** on any `Playlist`, `SmartPlaylist`, `Vibe`, or Album in `high` (`256k` AAC) or `compact` (`128k` AAC) quality.
   - Continue downloading reliably when the app is backgrounded or screen-locked, with per-bundle progress bars, pause/resume/cancel, deduplication (tracks shared across bundles are stored once on disk and reference-counted), and storage usage summary + 1-tap Remove Bundle / Clear All.

3. **Seamless Offline Playback & Mutation Sync**:
   - Wire `HumAudioEngine` to automatically play from local `OfflineStore` files whenever a track is cached (zero buffering, zero cellular data usage, instant playback in tunnels/airplanes/dead zones).
   - When offline, queue `PlayEvent` and `Preference` (`liked`/`neutral`/`disliked`) mutations in a durable per-`profileId` outbox on disk.
   - On connectivity return (`NWPathMonitor` + foreground wake), flush queued mutations for the active `profileId` only, dropping permanent `4xx` poison pills (`400`/`404`/`422`) and retrying transient network/`5xx`/`429` failures with bounded backoff.

## Acceptance Criteria

1. Swift unit tests cover: `OfflineStore` manifest persistence, cross-bundle track reference counting (deleting Bundle A does not delete tracks still needed by Bundle B), fail-closed `FamilyMode` offline playback filtering, and offline outbox sync classification (retry transient, drop permanent `4xx`, isolate by `profileId`).
2. Downloading a `Playlist` or `Vibe` continues in the background, plays seamlessly in Airplane Mode (with square artwork & cached lyrics), and syncs offline Likes and `PlayEvent`s back to the `hum` server upon reconnecting.
3. All offline files are verified excluded from iCloud backup and cleaned up properly on bundle deletion or user sign-out.
