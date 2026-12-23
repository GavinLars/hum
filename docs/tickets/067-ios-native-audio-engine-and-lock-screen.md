# Ticket 067: Native iOS Audio Engine (`AVQueuePlayer`), Lock Screen & Background Playback

- **Packages**: `apps/ios` (`HumKit`, `HumApp`)
- **Door Type**: One-way door (Core native audio playback, `AVAudioSession`, Lock Screen `MPNowPlayingInfoCenter`, and `FamilyMode` stream safety; implements [ADR 007](../adr/007-user-accounts-native-ios-and-carplay-architecture.md)) | **Blast Radius**: High
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Build `HumAudioEngine` — a rock-solid, background-capable native iOS audio player powered by `AVAudioSession`, `AVQueuePlayer`, `MPNowPlayingInfoCenter`, and `MPRemoteCommandCenter` — supporting `AudioQualityTier` (`high` 256k AAC default, `direct` lossless passthrough, `compact` 128k AAC), fail-closed `FamilyMode`, `PlaybackQueue` + `FlowOrder`, `SleepTimer`, and accurate `PlayEvent` reporting.

## Scope

1. **Audio Session & Native Queue Playback (`HumAudioEngine`)**:
   - Configure `AVAudioSession` with `.playback` category and `.default` mode so background playback, screen-lock continuation, and car interruptions (Siri, Apple Maps navigation ducking, incoming calls, Bluetooth/CarPlay route changes) pause/duck/resume cleanly.
   - Stream tracks via `AVURLAsset` with `AVURLAssetHTTPHeaderFieldsKey: ["Authorization": "Bearer <token>"]` (and seamless local `file://` URL resolution when a track is cached in an `OfflineBundle`).
   - Resolve stream URLs by `AudioQualityTier` (`high` default for `.opus`, `direct` for lossless/iOS-native files, `compact` when selected) and enforce fail-closed `FamilyMode` (`?variant=clean` for cleaned explicit tracks; skip/refuse un-cleaned explicit tracks when `FamilyMode` is enabled).
   - Pre-buffer the next queued item in `AVQueuePlayer` for near-gapless track transitions even while locked or in the background.

2. **Lock Screen & Control Center (`MPNowPlayingInfoCenter` / `MPRemoteCommandCenter`)**:
   - Publish track title, artist, album, duration, elapsed time, playback rate, and **square `512×512` artwork** (`/api/artwork/:hash?square=1`, cached locally) to `MPNowPlayingInfoCenter`.
   - Wire `playCommand`, `pauseCommand`, `togglePlayPauseCommand`, `nextTrackCommand`, `previousTrackCommand`, and `changePlaybackPositionCommand` (explicitly keeping `skipForwardCommand`/`skipBackwardCommand` disabled so iOS Lock Screen and CarPlay always show Track Skip `<<` / `>>` rather than `↺10`/`↻10`).

3. **Queue, `hum` DJ Pre-Fetch, `SleepTimer` & `PlayEvent` Reporting**:
   - Implement `@Observable` `PlaybackQueue` state (History, Now Playing, Next in Queue, Continue Playing From, Shuffle, Repeat `off`/`all`/`one`) with `FlowOrder` queue re-ordering (`POST /api/queue/flow-order`).
   - Support `hum` DJ chapter continuity (pre-fetching the next `DjSet` before the final track ends so background/locked playback transitions smoothly without stalling).
   - Implement `SleepTimer` (`15m`, `30m`, `45m`, `60m`, `end_of_track`) using monotonic timestamps so backgrounded countdowns expire cleanly on track boundary or foreground resume.
   - Report completed/listened `PlayEvent`s (`POST /api/play-events`) once per play (deduplicated across pause/resume and route changes).

## Acceptance Criteria

1. Swift unit tests cover: `PlaybackQueue` advance/shuffle/repeat/undo logic, fail-closed `FamilyMode` track filtering & stream URL variant selection, `AudioQualityTier` URL resolution, `SleepTimer` expiry (`countdown` + `end_of_track`), and single-count `PlayEvent` emission.
2. On iOS Simulator / iPhone Air, audio plays continuously when backgrounded and screen-locked, Lock Screen shows crisp square artwork and `<<` / `>>` skip controls, and scrubbing works reliably on `256 kbps` AAC streams.
3. Audio interruptions (simulated call / Siri / route unplug) pause and resume cleanly without corrupting queue state or double-counting `PlayEvent`s.
