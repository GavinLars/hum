# ADR 003: iOS Playback, FFmpeg Transcoding, and Offline Bundles

- **Status**: Accepted
- **Date**: 2026-12-17
- **Door Type**: Two-way door (delivery strategy, though foundational to iOS UX)

## Context

The user's primary mobile device is an **iPhone (iOS)** and the library contains mixed formats (MP3, M4A, FLAC, OGG, WAV, etc.). iOS Safari does not natively play OGG/Vorbis, Opus-in-OGG, or WMA, and large lossless FLAC files can stall over cellular/Tailscale or exhaust mobile cache quotas. Offline playlist playback on iPhone is required in v1.

## Decision

1. **Stream Profile negotiation (`packages/media-streamer`)**:
   - `direct`: Byte-range (`206 Partial Content`) streaming of the original file when the client natively supports the codec and no bitrate cap is requested.
   - `transcoded`: On-the-fly **FFmpeg** transcoding (spawned with `shell: false` and strict argv) to AAC (`audio/mp4` / `audio/aac`) or MP3 for iOS-incompatible codecs or mobile-sized streams, with a bounded disk cache for transcoded artifacts.
2. **iOS Playback Lifecycle (`apps/web`)**:
   - Maintain a single persistent HTML `<audio>` element across track transitions and update `navigator.mediaSession` metadata and action handlers (`play`, `pause`, `nexttrack`, `previoustrack`, `seekto`) for iOS Lock Screen and Control Center support.
3. **Offline Bundles (v1)**:
   - Use the PWA Service Worker + Cache Storage API to download `OfflineBundle` audio streams (transcoded to AAC/MP3 when appropriate for compact storage) and IndexedDB to store the offline track manifest + queued preference changes.
   - Request `navigator.storage.persist()` when installed as a Home Screen PWA to reduce iOS cache eviction risk.

## Alternatives Considered

1. **Client-side WASM audio decoding (e.g., aurora.js / ffmpeg.wasm)**:
   - Rejected: Heavy battery/CPU drain on iPhone and breaks native iOS background audio / Lock Screen controls.
2. **Deferring offline caching to v2**:
   - Rejected: User explicitly requires offline playlist caching on iPhone in v1.

## Consequences

- **Positive**: Every format in the library plays reliably on iPhone, with Lock Screen controls and offline playlist support.
- **Negative**: Requires `ffmpeg` installed on the host PC (verified present in environment) and HTTPS (e.g., Tailscale HTTPS) for iOS PWA Service Worker features.
