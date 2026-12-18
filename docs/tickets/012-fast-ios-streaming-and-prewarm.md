# Ticket 012: Fast iOS Streaming, Persistent Transcode Cache & Queue Pre-warming

- **Spec**: [003-v3-ios-speed-apple-music-ui-and-lyrics.md](../specs/003-v3-ios-speed-apple-music-ui-and-lyrics.md)
- **Packages**: `packages/media-streamer`, `apps/server`, `apps/web`
- **Door Type**: Two-way door | **Blast Radius**: Medium

## Scope

1. **Smart Bitrate Capping & Fast FFmpeg Flags (`packages/media-streamer`)**:
   - Avoid upscaling lossy sources during transcoding: when `track.bitrateKbps` is known and lower than `defaultTranscodeBitrateKbps`, cap the target bitrate cleanly (e.g. `128` kbps floor for lossy sources) so 130kbps Opus files transcode faster and smaller.
   - Ensure FFmpeg uses `-threads 0` and `-movflags +faststart` for `.m4a` output, and measure cold vs cached latency in tests.
2. **Persistent Transcode Cache (`apps/server` & `scripts/windows/run-hum-server.mjs`)**:
   - Default `HUM_TRANSCODE_CACHE_DIR` in `apps/server` / `run-hum-server.mjs` to `<repo>/data/transcode-cache` (instead of volatile `os.tmpdir()`) with a sensible default max size (`2 GiB`).
3. **Queue Lookahead Pre-warming (`apps/server` + `apps/web`)**:
   - Add `POST /api/tracks/:id/prewarm` (respecting `User-Agent` / requested `StreamProfile`) that triggers background transcode caching without blocking the client and returns `202 Accepted` (or `200 OK` if already cached).
   - In `apps/web/src/player/use-audio-player.ts`, whenever a track starts playing online, fire-and-forget pre-warming for the next 1–2 tracks in `PlaybackQueue` (debounced/deduplicated) so skipping or auto-advancing starts in **< 50ms**.

## Acceptance Criteria

1. Cold transcode of an `.opus` track is measurably faster and smaller than before; cached playback serves in < 20ms.
2. `POST /api/tracks/:id/prewarm` pre-populates the transcode cache for iOS User-Agents and is idempotent on repeat calls.
3. `useAudioPlayer` pre-warms upcoming queue tracks without blocking playback or failing offline.
4. `pnpm check` passes cleanly.
