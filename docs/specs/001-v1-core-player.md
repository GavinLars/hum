# Spec 001: `hum` v1 — Cross-Device Local Music Player

- **Status**: Approved (from `grill-with-docs`)
- **Target Devices**: Windows PC, Laptop, iPhone (iOS PWA over LAN / Tailscale HTTPS)
- **Scale Target**: 5,000–30,000+ `Track`s across mixed formats (MP3, M4A/AAC, FLAC, OGG, WAV, Opus)

## 1. Goals

1. Index existing local music folders (`watched` `LibraryRoot`s) non-destructively and accept new audio uploads via the web UI (`uploads` `LibraryRoot`).
2. Let the user mark every `Track` as `liked`, `neutral`, or `disliked`, attach custom `Tag`s, and edit `TrackMetadata` in SQLite without ever touching original audio files.
3. Provide a visual **Smart Playlist** builder supporting nested `AND`/`OR` `RuleGroup`s over `Preference`, genres, `Tag`s, artist, album, play count, and date added, plus sort order and optional track limit—excluding `disliked` tracks by default unless explicitly targeted.
4. Stream reliably to desktop and iOS Safari with `MediaSession` lock-screen controls, byte-range seeking, and on-the-fly FFmpeg transcoding for iOS-incompatible codecs.
5. Support **Offline Bundles** in v1 so the user can cache a `SmartPlaylist` on iPhone for offline playback.
6. Provide optional single-user passphrase/PIN protection for the server.

## 2. Non-Goals (Out of Scope for v1)

- Multi-user accounts / per-user libraries
- Writing metadata edits back to ID3/Vorbis tags on disk
- Lyrics fetching, Last.fm scrobbling, or external streaming service integration
- Native iOS / Electron desktop wrappers

## 3. Ticket Breakdown (Smart-Zone Sized)

Each ticket is designed to fit inside one focused session (~150k tokens) with clear boundary tests:

| # | Ticket | Primary Module(s) | Door Type |
| :--- | :--- | :--- | :--- |
| 001 | [Domain Models & Smart Playlist AST](../tickets/001-domain-models-and-ast.md) | `packages/domain` | Two-way |
| 002 | [SQLite Schema, WAL & Track Repository](../tickets/002-sqlite-schema-and-repository.md) | `apps/server` / DB layer | One-way |
| 003 | [Library Indexer, Watcher & Upload Ingestion](../tickets/003-library-indexer-and-uploads.md) | `packages/library-indexer` | Two-way |
| 004 | [Smart Playlist Engine (SQL Compiler)](../tickets/004-smart-playlist-engine.md) | `packages/playlist-engine` | Two-way |
| 005 | [Media Streamer & FFmpeg Transcoding](../tickets/005-media-streamer-ffmpeg.md) | `packages/media-streamer` | Two-way |
| 006 | [Hono HTTP API & Optional Passphrase Auth](../tickets/006-hono-api-and-auth.md) | `apps/server` | Two-way |
| 007 | [Web PWA: Dark UI, Virtualized Library & Audio Player](../tickets/007-web-pwa-player-ui.md) | `apps/web` | Two-way |
| 008 | [Visual Smart Playlist Builder & iOS Offline Bundles](../tickets/008-smart-playlist-ui-and-offline-bundles.md) | `apps/web` | Two-way |

## 4. Verification Criteria for v1 Done

- `pnpm check` passes across all workspaces.
- Server scans a multi-format directory (including MP3, FLAC, OGG) into SQLite without modifying any source audio file.
- Creating a `SmartPlaylist` (e.g., `(genre = ambient OR tag = night) AND preference = liked`) returns accurate results and excludes `disliked` tracks by default.
- Playback works in desktop browser and iOS Safari (with transcoding for OGG, seeking, and `MediaSession` metadata).
- Caching an `OfflineBundle` allows playback when network is toggled offline in DevTools / Airplane Mode.
