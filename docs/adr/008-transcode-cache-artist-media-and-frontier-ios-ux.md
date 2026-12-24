# ADR 008: Server Transcode Cache, Artist Media Enrichment, and Frontier iOS Liquid Glass UX

- **Status**: Accepted
- **Date**: 2026-12-23
- **Related**: [ADR 002](002-sqlite-wal-and-non-destructive-metadata.md), [ADR 003](003-ios-playback-and-ffmpeg-transcoding.md), [ADR 007](007-user-accounts-native-ios-and-carplay-architecture.md), [Spec 009](../specs/009-v9-frontier-ios-speed-liquid-glass-and-artist-media.md)

## Context

First real-device testing of the v8 native iOS app on Gavin's iPhone Air revealed two concrete performance bottlenecks and a clear opportunity to elevate `hum`'s visual craft to top-tier music app standards (inspired by iOS 26 Apple Music):

1. **2–3 Second Playback Start Delay**: Because ~99% of `hum`'s library is `.opus`, `GET /api/tracks/:id/stream?quality=high` currently spawns a cold FFmpeg process on every tap and pipes chunked AAC without `Content-Length` or byte-range seeking (`206`). `AVPlayer` stalls for 2–3 seconds probing and buffering before emitting the first audio frame.
2. **Lagging Synced Lyrics**: `AVQueuePlayerBackend` currently polls `player.currentTime()` only every `0.5s` (2Hz), and `NowPlayingLyricsView` uses `LazyVStack` without `syncOffsetMs` or frame-interpolated playhead tracking—making lyrics visibly lag and fail to smoothly follow along.
3. **Editorial Visual Craft & Artist Identity**: Artist pages currently rely on album artwork placeholders instead of real artist portraits, full-bleed editorial hero imagery/looping video backdrops, concise bios, Albums vs. Singles & EPs separation, and Similar Artists carousels—and the iOS chrome needs a floating Liquid Glass polish pass.

## Decision

### 1. Bounded Server-Side `TranscodeCache` + Fast-Start Byte-Range Streaming
- Add an atomic, LRU-bounded disk cache (`data/transcode-cache/`, gitignored, configurable size cap defaulting to `25 GB`) inside `packages/media-streamer` keyed by `(trackId, contentHash, variant, qualityTier)`.
- On cache hit, `GET /api/tracks/:id/stream` serves the cached M4A/AAC file directly with exact `Content-Length`, `Accept-Ranges: bytes`, `ETag`, and RFC 7233 `206 Partial Content`—reducing iOS playback start latency from 2–3s to ~150–300ms and making scrubbing instantaneous.
- On cache miss, transcode atomically to a `.tmp` file via FFmpeg (preserving `-protocol_whitelist file`, `-format_whitelist`, `shell: false`, and fail-closed `FamilyMode` variant isolation) and promote via rename, deduplicating concurrent requests for the same key.
- Add `POST /api/tracks/:id/prewarm` (called by clients for the next queued track) plus an optional Admin **Warm Transcode Cache** action so frequently played/upcoming tracks are already cached before the user taps Play.

### 2. Zero-Key `ArtistMedia` Enrichment, Owned `SimilarArtist`s & Optional Looping Hero Videos
- Add SQLite table `artist_media` (`0022_artist_media`) and gitignored local asset directory `data/artist-media/` (portraits, wide hero backdrops, optional transparent wordmarks, and optional muted looping `.mp4` hero videos).
- Auto-enrich owned artists via polite, rate-limited, timeout-bounded zero-key public APIs:
  - **Deezer** public artist API (high-res `1000×1000` portraits + related artist names matched strictly against owned artists in SQLite).
  - **Wikimedia / Wikipedia** REST summary & pageimages API (concise editorial artist bio + high-res editorial portrait/landscape fallback).
  - **TheAudioDB** public free-tier API (wide fanart hero banners & artist clearlogo wordmarks where available).
- Always fall back gracefully to local genre/`AudioFeatures` similarity for `SimilarArtist`s and high-res album artwork if an artist has no public portrait—never showing broken/empty boxes.
- Support **cinematic motion (subtle Ken Burns + color-extracted ambient gradient)** on *every* artist hero photo, **plus** seamless muted looping `.mp4` hero videos served via byte-range `206` (`GET /api/artists/:name/hero-video`) for artists with a cached video loop (added via manual upload/drop or an isolated local helper `scripts/artist-media/prepare-hero-video.py` that trims/encodes compact muted H.264/HEVC loops without ever touching music files).

### 3. 120Hz Interpolated Lyrics & Frontier Liquid Glass iOS Redesign
- Tighten `AVQueuePlayerBackend` periodic sync to `0.1s` (10Hz) and drive `NowPlayingLyricsView` with a `TimelineView(.animation(minimumInterval: 1.0 / 60.0))` monotonic playhead interpolator applying `syncOffsetMs` inside a non-lazy `VStack` so `ScrollViewReader` centering and word-by-word highlighting stay locked and zero-lag at 60–120Hz.
- Upgrade `apps/ios/HumApp` to a floating **Liquid Glass** design language (floating glass Mini-Player pill, airy glass navigation/controls, downsampled `NSCache` + disk `ArtworkCache` for 120fps scrolling) and build the full-bleed editorial **Artist** and **Album** pages (and bring real artist portraits, bios, video heroes, and Similar Artists to **Desktop Web** as well).

## Consequences

- **Pros**: Sub-300ms iOS track start & instant scrubbing; zero-lag 60/120Hz synced lyrics; Apple Music-caliber editorial Artist pages on both iPhone Air and Desktop Web; zero third-party paid API keys required.
- **Cons**: `TranscodeCache` uses host disk space (bounded cleanly by LRU cap on a PC with 527 GB–1.3 TB free); `ArtistMedia` enrichment must strictly sanitize filenames/URLs and isolate external HTTP failures with timeouts and backoff.
