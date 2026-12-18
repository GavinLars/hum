# Spec 003: `hum` v3 — Instant iOS Playback, Apple Music Now Playing UI & Synced Lyrics

- **Status**: Approved
- **Motivation**: Real-world iPhone dogfooding on a 2,772-track (mostly `.opus`) library revealed cold transcode startup latency (~5.8s+ per track), letterboxed album art in `MobileNowPlaying`, and a desire for Apple Music-style synced lyrics.

## 1. Goals

1. **Instant iOS Playback Startup (Ticket 012)**:
   - Eliminate multi-second waits when playing `.opus` and other transcoded tracks on iPhone:
     - Never upscale bitrate above the source bitrate (e.g., transcode 130kbps Opus to 128kbps AAC instead of 192kbps, with fast FFmpeg flags `-threads 0 -movflags +faststart`).
     - Use a persistent transcode cache directory (`data/transcode-cache`, default cap `2 GiB`) so cached tracks survive Windows restarts.
     - Add queue lookahead pre-warming (`POST /api/tracks/:id/prewarm` or automatic next-track prefetch from `useAudioPlayer`) so the next 1–2 tracks in the queue are already transcoded and start in **< 50ms**.
     - Audit `apps/web/public/manifest.webmanifest` (`id`, `scope`, `start_url`, `display`) for clean iOS PWA identity.
2. **Apple Music-Style Mobile Now Playing UI (Ticket 013)**:
   - Replace the letterboxed artwork preview in `MobileNowPlaying` with a full-width **1:1 square (`aspect-square object-cover`)** album cover with rounded corners, soft drop shadow, and subtle scale-down when paused / scale-up when playing.
   - Add a soft, blurred ambient artwork color backdrop behind the full-screen Now Playing sheet.
   - Refine typography, scrubbing bar, playback controls, and swipe/sheet transitions for an effortless Apple Music feel.
3. **Apple Music-Style Synced Lyrics (Ticket 014)**:
   - Store cached `Lyrics` (plain + synced LRC lines + optional enhanced word-by-word timestamps) in SQLite.
   - Resolve lyrics in priority order: (1) embedded audio tags / sidecar `.lrc` file (read-only), (2) free open **LRCLIB** API (`https://lrclib.net/api/get`), cached locally in SQLite so subsequent plays are instant and work offline.
   - Cache `Lyrics` JSON inside `OfflineBundle`s so lyrics work in Airplane Mode on iPhone.
   - Render a toggleable Apple Music-style synced lyrics view inside `MobileNowPlaying` and desktop Player/Queue panel: auto-scrolling active line highlighted & scaled up, surrounding lines softly dimmed, word-by-word progress when enhanced LRC timestamps exist, and **tap any line to seek** directly to that timestamp.

## 2. Ticket Breakdown (Smart-Zone Sized)

| # | Ticket | Primary Module(s) | Door Type |
| :--- | :--- | :--- | :--- |
| 012 | [Fast iOS Streaming, Persistent Transcode Cache & Queue Pre-warming](../tickets/012-fast-ios-streaming-and-prewarm.md) | `media-streamer`, `server`, `web` | Two-way |
| 013 | [Apple Music-Style Mobile Now Playing UI & PWA Manifest Polish](../tickets/013-apple-music-mobile-now-playing.md) | `apps/web` | Two-way |
| 014 | [Synced Lyrics Backend (SQLite + LRCLIB) & Apple Music Lyrics UI](../tickets/014-synced-lyrics-and-ui.md) | `domain`, `db`, `server`, `web` | One-way (additive `track_lyrics` table) |
