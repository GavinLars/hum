# Ticket 073: Server `TranscodeCache` (`206` Fast-Start) & iOS Instant Playback + 120Hz Synced Lyrics Fix

- **Packages**: `packages/media-streamer`, `apps/server`, `apps/ios` (`HumKit`, `HumApp`)
- **Door Type**: One-way door (Server disk transcode cache + iOS audio/lyrics timing core; implements [ADR 008](../adr/008-transcode-cache-artist-media-and-frontier-ios-ux.md)) | **Blast Radius**: High
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Eliminate both real-device performance pain points discovered on iPhone Air:
1. Cut iOS track start latency from **2–3 seconds down to ~150–300ms** via a bounded, atomic server-side **`TranscodeCache`** (`206 Partial Content` M4A/AAC) + background next-track pre-warming.
2. Make iOS **synced Lyrics** track playback smoothly at **60–120Hz with zero lag** (fixing the `0.5s` observer bottleneck, missing `syncOffsetMs`, and `LazyVStack` scroll-jump issues).

## Scope

1. **Bounded Atomic `TranscodeCache` (`packages/media-streamer`, `apps/server`)**:
   - Add `data/transcode-cache/` to `.gitignore`.
   - Implement `TranscodeCache` in `packages/media-streamer` keyed by deterministic hash of `(trackId, contentHash, variant, qualityTier)`:
     - Atomic transcode to `.tmp` file via FFmpeg (`-protocol_whitelist file`, `-format_whitelist`, `shell: false`, `-movflags +faststart` so the M4A `moov` atom sits at byte 0 for instant `AVPlayer` start and byte-range seeking!) → atomic rename into cache.
     - Deduplicate concurrent in-flight transcodes for the same cache key (coalesce waiters onto one FFmpeg job).
     - Enforce configurable LRU size cap (default `25 GB`, env `HUM_TRANSCODE_CACHE_MAX_BYTES`) updating file mtime/access on hits and evicting oldest entries safely.
   - Wire `GET /api/tracks/:id/stream` so `high` (`256k` AAC) and `compact` (`128k` AAC) serve from `TranscodeCache` with exact `Content-Length`, `Accept-Ranges: bytes`, `ETag`, and RFC 7233 `206 Partial Content` — preserving fail-closed `FamilyMode` and `X-Hum-Audio-Variant` headers.
   - Add `POST /api/tracks/:id/prewarm` (authenticated, respects `FamilyMode` and `?quality=high|compact`, triggers non-blocking background cache population and returns `202`/`200` immediately).

2. **iOS Fast-Start Playback & Next-Track Pre-Warm (`apps/ios/`)**:
   - In `AVQueuePlayerBackend.swift`:
     - Tighten periodic time observer from `0.5s` → `0.1s` (10Hz) and publish a monotonic anchor `(anchorMediaSeconds, anchorUptimeSeconds, isPlaying)` so UI components can interpolate smoothly at 60–120Hz without flooding `@Observable` mutations.
     - Configure `AVPlayerItem.preferredForwardBufferDuration` appropriately for fast initial start and smooth playback.
   - In `HumAudioEngine.swift`:
     - Fire a fire-and-forget `POST /api/tracks/:nextId/prewarm` for the next queued track whenever a track starts playing so the next track is already cached on `10.0.0.1` before handoff or manual skip!

3. **Zero-Lag 60/120Hz Synced Lyrics (`apps/ios/`)**:
   - Update `NowPlayingLyricsView.swift` to drive active-line and word-level timing from `TimelineView(.animation(minimumInterval: 1.0 / 60.0, paused: !audioEngine.isPlaying))` computing interpolated `effectiveTimeMs = interpolatedPlaybackSeconds * 1000 + lyricsViewModel.syncOffsetMs`.
   - Replace `LazyVStack` with `VStack` inside `ScrollViewReader` so `proxy.scrollTo(activeIndex, anchor: .center)` never misses or jumps on unmaterialized lines, and trigger smooth auto-centering on active line change and sheet appear.

## Acceptance Criteria

1. Vitest tests in `packages/media-streamer` and `apps/server` verify:
   - `TranscodeCache` atomic write, cache hit serving `200`/`206` byte ranges with `Content-Length` and `Accept-Ranges: bytes`, concurrent-request deduplication, LRU eviction when exceeding max bytes, and fail-closed `FamilyMode` variant separation (`original` vs `clean` never collide in cache).
   - `POST /api/tracks/:id/prewarm` enforces auth & `FamilyMode` fail-closed.
2. Swift unit tests in `HumKit` verify monotonic playhead interpolation (advances smoothly while playing, freezes when paused, applies positive/negative `syncOffsetMs`) and next-track pre-warm invocation.
3. Both `pnpm check` (Windows) and GitHub Actions `swift test` + iOS Simulator build pass 100%.
