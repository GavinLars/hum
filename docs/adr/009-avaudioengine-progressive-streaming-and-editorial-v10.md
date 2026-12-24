# ADR 009: Unified Native iOS `AVAudioEngine` Progressive Streaming, Live Cold-Miss Transcoding, and v10 Editorial Craft

- **Status**: Accepted
- **Date**: 2026-12-24
- **Related**: [ADR 003](003-ios-playback-and-ffmpeg-transcoding.md), [ADR 007](007-user-accounts-native-ios-and-carplay-architecture.md), [ADR 008](008-transcode-cache-artist-media-and-frontier-ios-ux.md), [Spec 010](../specs/010-v10-instant-avaudioengine-eq-lyrics-and-editorial-craft.md)

## Context

Real-device testing of `hum` v9 on Gavin's iPhone Air over Tailscale HTTPS revealed five concrete gaps separating `hum` from true Apple Music-grade speed, audio customization, and editorial polish:

1. **Playback Start Latency (5–6s Uncached, 1–2s Cached)**:
   - On cache miss, `TranscodeCache.getOrTranscode()` blocks HTTP byte 0 until FFmpeg finishes transcoding the entire `.opus` file, rewrites `+faststart`, renames, and synchronously `await`s `enqueueEviction()` (which runs `readdir` + `stat` on every cached file). Only 571 of 2,766 `.opus` tracks were cached (~2.19 GB of the 25 GiB budget).
   - Even on cache hits, `AVQueuePlayerBackend` sets `automaticallyWaitsToMinimizeStalling = true`, `AVURLAssetPreferPreciseDurationAndTimingKey = true`, and `remotePreferredForwardBufferDuration = 5.0`. Over Tailscale HTTPS, `AVPlayer` issues 3–4 sequential Range probe round-trips (`bytes=0-1`, `moov`, `mdat`) while waiting to fill its stall buffer—adding 1–2 seconds before the first audible sample.
2. **Native iOS EQ & Loudness Normalization Gap**:
   - All 2,771 tracks already have `-11 LUFS` acoustic analysis (`loudness_analyzed = 1`) in SQLite, and Gavin listens across three distinct personal output devices (**AirPods Pro 3**, **Logitech G Pro X Headset**, and a **2009 Mercedes SLK300** with Harman Kardon Logic 7 via aftermarket CarPlay/Bluetooth), yet `AVQueuePlayer` cannot route directly into `AVAudioEngine` / `AVAudioUnitEQ`.
3. **Word-by-Word Lyrics Cut-Off & Flat Fade**:
   - In enhanced LRC (`[00:10.86] <00:10.97>Called ... today<00:13.17>`), `LyricsParser.findActiveLineIndex` returns `nil` during short ~1.5s inter-line breaths, causing `NowPlayingLyricsView` to abruptly snap the finished line inactive, brighten past lines (`isPast = false`), and destroy/recreate the view branch. Per-word highlighting also fades flat opacity instead of a smooth horizontal left-to-right fill sweep.
4. **Artist Portrait Dynamic Island Collisions & Hard Hero Seam**:
   - `EditorialHeroPhotoView` center-crops portraits into a `430pt` frame extending behind the Dynamic Island, clipping artist faces into the status bar, while `ArtistDetailView` fades the hero bottom to pure near-black (`HumTheme.background`) immediately above an `ambientColor.opacity(0.30)` body layer—producing a visible dark horizontal seam.
5. **Home Visual Craft & Curated Discovery**:
   - `Quick Vibes` uses small flat gradient rectangles, `Heavy Rotation` is a plain track list, and there is no `Your Essentials` editorial collection or dynamic owned-artist roster on poster cards.

## Decision

### 1. Unified Native iOS `AVAudioEngine` Progressive Single-GET Streamer (`AVAudioEngineBackend`)
- Implement `AVAudioEngineBackend` in `HumKit` conforming to the existing `QueuePlayerBackend` protocol so `HumAudioEngine`, Lock Screen `MPNowPlayingInfoCenter`, `MPRemoteCommandCenter`, CarPlay, `PlayEventTracker`, `SleepTimer`, and fail-closed `FamilyMode` stay intact without architectural churn.
- **Single-GET Progressive Streaming**: For remote tracks, open a single authenticated `URLSession` `GET` stream (`Authorization: Bearer`, `Accept-Encoding: identity`), eliminating `AVPlayer`'s sequential `bytes=0-1` / `moov` / `mdat` Range probe round-trips and conservative stall delay. Feed incoming chunks incrementally through CoreAudio `AudioFileStream` (`AudioFileStreamParseBytes`) → `AVAudioConverter` → bounded PCM ring buffer → `AVAudioPlayerNode`, emitting the first audible samples within **~100–250ms** of tap while spooling to a bounded local temporary file so seeks inside downloaded bytes are instant (and forward seeks beyond the frontier issue one clean Range request).
- **Native DSP Chain**: Route `AVAudioPlayerNode` → `AVAudioUnitEQ(numberOfBands: 5)` (matching `@hum/domain`'s exact 5 bands: `60 Hz` lowshelf, `230 Hz`/`910 Hz`/`3.6 kHz` peaking, `14 kHz` highshelf) → preamp + `-11 LUFS` loudness normalization (`[-4, +6] dB` with vocal midrange protection) → safety peak limiter (`AVAudioUnitDynamicsProcessor` at `-0.3 dBFS` ceiling) → `mainMixerNode` → `outputNode`.
- Retain `AVQueuePlayerBackend` behind a Settings fallback toggle (defaulting to `AVAudioEngineBackend`) for safe A/B latency verification and graceful fallback if a rare codec requires AVFoundation's demuxer.

### 2. Server Sub-150ms Streaming: Non-Blocking LRU, Live Cold-Miss Streaming & Full-Library Pre-Warmer
- Split `packages/media-streamer/src/transcode-cache.ts` (`697/700` lines) into focused modules (`transcode-cache.ts`, `transcode-lru-index.ts`, `live-transcode-stream.ts`).
- **Hot-Hit Optimization**: Cache `cacheRootRealPath` once, maintain an in-memory LRU index so eviction runs asynchronously off the critical path (zero blocking `readdir` + `stat` scans on stream requests), and fire-and-forget `utimes` refreshes.
- **Live Cold-Miss Streaming**: On non-Range cold cache misses (`GET /api/tracks/:id/stream?mode=progressive` or when no `Range` header is present), stream FFmpeg ADTS AAC (`-f adts`) or fragmented MP4 directly to the client for **<150ms TTFB** while triggering background `+faststart` M4A cache population (preserving `-protocol_whitelist file`, `-format_whitelist`, `shell: false`, and fail-closed `FamilyMode` variant isolation).
- **Idle Full-Library Pre-Warmer**: Add an Admin-triggered (and optional low-priority background) `TranscodePrewarmRunner` (`POST /api/admin/transcode-cache/prewarm`, `GET /api/admin/transcode-cache/status`, `POST /api/admin/transcode-cache/cancel`) to pre-warm all ~2,766 `.opus` tracks (`~12–14 GB`, well inside the `25 GiB` cap) at `high` (`256k` AAC) while yielding immediately to active playback requests.

### 3. Personal Device-Tuned EQ Profiles & Automatic Output-Route Switching (`AudioRouteBinding`)
- Pre-split `packages/db/src/migrations.ts` (`698/700` lines) and add idempotent migration `0024_personal_device_eq_profiles` seeding Gavin's 3 personal custom `ListeningProfile`s (**AirPods Pro 3**, **Logitech G Pro X Headset**, **2009 Mercedes SLK300**) strictly onto Gavin's `Profile` (`id = 'default'` matching username/name `'gavin'`), with `is_built_in = 0` and `INSERT OR IGNORE` so existing profiles are never overwritten and other member accounts never see them.
- Add `AudioRouteBinding` matching on iOS (`AVAudioSession.currentRoute.outputs` `portType` + normalized `portNamePattern`) with an opt-in **"Auto-Switch EQ by Output"** toggle, 1-tap **"Bind to Current Output"** in Settings, and a compact EQ quick-switcher inside `NowPlayingSheet`.

### 4. Apple Music-Grade Lyrics Continuity, Vision Face-Aware Artist Framing & Editorial Poster Cards
- **Lyrics**: Hold finished lines smoothly across short inter-line gaps (`< 3.5s`), render pulsing 3-dot instrumental indicators only on long breaks (`>= 3.5s` or intro), maintain stable SwiftUI view identity across active/inactive transitions, and render enhanced word-synced tracks with a smooth horizontal left-to-right progressive fill sweep + subtle lift while keeping line-synced-only tracks on crisp whole-line emphasis.
- **Artist Framing**: Run off-main-thread Apple Vision face detection (`VNDetectFaceRectanglesRequest`, cached per hero URL) to compute top-safe vertical framing strictly clear of the Dynamic Island & floating glass header pills, and eliminate the hard dark horizontal seam by dissolving the hero directly into a continuous shared ambient canvas color.
- **Editorial Poster Cards (`EditorialCollection`)**: Compute personalized `Heavy Rotation`, `Your Essentials`, and `Unheard Gems` collections + owned-artist rosters on the server (`GET /api/home`, `GET /api/home/collections/:id`), and render tall fluid-mesh editorial poster cards (`Made for You` + `Quick Vibes`) with `hum`'s signature mark, centered display typography, owned-artist rosters, 1-tap Play buttons, and full collection detail views across both **iOS** and **Desktop Web**.

## Consequences

- **Pros**: True Apple Music-speed (~100–250ms) playback start for both cached and uncached tracks; real 5-band parametric EQ + `-11 LUFS` loudness normalization + automatic AirPods/SLK300 CarPlay switching natively on iPhone Air; zero-cutoff horizontal-sweep lyrics; face-safe seamless editorial Artist pages; and signature fluid-mesh poster cards on iOS & Desktop Web.
- **Cons**: `AVAudioEngineBackend` introduces low-level CoreAudio `AudioFileStream` / `AVAudioConverter` / ring-buffer code that requires rigorous interruption, route-change, seek, and memory-bound testing (mitigated by keeping `AVQueuePlayerBackend` as a clean fallback toggle and thorough `HumKitTests` coverage); live cold-miss streaming must preserve every FFmpeg sandbox and `FamilyMode` invariant enforced by `arch:check`.
