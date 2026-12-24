# Ticket 080: Server Sub-150ms Streaming — `TranscodeCache` Split, Non-Blocking LRU, Live Cold-Miss Streaming & Full-Library Pre-Warmer

- **Packages**: `packages/media-streamer`, `apps/server`, `apps/web`
- **Door Type**: One-way door (FFmpeg live progressive streaming + server transcode cache architecture; implements [ADR 009](../adr/009-avaudioengine-progressive-streaming-and-editorial-v10.md)) | **Blast Radius**: High
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Eliminate both server-side playback latency bottlenecks discovered during real-device iPhone Air testing:
1. Cut **uncached `.opus` track start** from **5–6 seconds down to <150ms TTFB** by streaming live progressive FFmpeg ADTS AAC on non-Range cache misses while populating the `+faststart` M4A cache asynchronously in the background.
2. Eliminate **cache-hit filesystem overhead** (`mkdir`/`realpath`/`stat`/`utimes` + blocking `readdir`/`stat` eviction scans) and add an Admin **Full-Library Background Pre-Warmer** so all ~2,766 `.opus` tracks (`~12–14 GB`, well inside the `25 GiB` cap) stay hot on disk.

## Scope

1. **Pre-Split `packages/media-streamer/src/transcode-cache.ts` (`697/700` lines)**:
   - Extract focused internal modules well under the 700-line ceiling:
     - `transcode-lru-index.ts`: In-memory LRU entry map (`Map<fileName, { sizeBytes, accessMs }>`) hydrated lazily once on cache root initialization, tracking total cached bytes and performing asynchronous background eviction without blocking `getOrTranscode()` or HTTP responses.
     - `live-transcode-stream.ts`: Live progressive FFmpeg stdout streamer (`-protocol_whitelist file`, `-format_whitelist`, `shell: false`, `-vn -sn -dn`, `-c:a aac -b:a <kbps>k -f adts pipe:1`) with clean abort/kill handling on client disconnect and zero shell interpolation.
     - `transcode-cache.ts`: Caches `cacheRootRealPath` once, checks hot cache hits with minimal syscalls, debounces/fire-and-forgets `utimes`, and keeps atomic `.tmp` → rename + concurrent dedup + fail-closed `FamilyMode` key isolation intact.

2. **Live Cold-Miss Progressive Streaming in `MediaStreamer` & `GET /api/tracks/:id/stream`**:
   - Add optional `mode?: "cached" | "progressive"` query param on `GET /api/tracks/:id/stream` (via `@hum/domain` Zod schema):
     - On **cache hit**: ALWAYS serve the cached `+faststart` M4A (`200`/`206` with exact `Content-Length`, `Accept-Ranges: bytes`, `ETag`, `X-Hum-Transcode-Cache: hit`) regardless of `mode`.
     - On **cache miss** when `mode === "progressive"` and no `Range` header is present (the default for `AVAudioEngineBackend`'s single-GET progressive stream!): immediately pipe live FFmpeg ADTS AAC (`Content-Type: audio/aac`, `X-Hum-Transcode-Cache: live-stream`, `X-Hum-Audio-Variant: original|clean`, `X-Hum-Audio-Quality: high|compact`) so byte 0 leaves the server in **<150ms**, while simultaneously kicking off a deduplicated background `transcodeCache.prewarm(...)` job to materialize the `+faststart` M4A cache artifact for all subsequent plays and seeks!
     - On **cache miss** with a `Range` header (or `mode === "cached"` / `HEAD` / offline download): retain deduplicated atomic `+faststart` M4A transcode-to-cache behavior so byte-range seeks and offline downloads stay exact and deterministic.
   - Ensure FFmpeg subprocesses spawned for live streaming are killed promptly when the HTTP request aborts (`c.req.raw.signal`) or finishes, preventing orphan FFmpeg processes on rapid track skipping.

3. **Full-Library Background `TranscodePrewarmRunner` (`apps/server` + Desktop Web Admin Panel)**:
   - Implement `TranscodePrewarmRunner` in `apps/server`:
     - Enumerates all active non-missing tracks requiring transcoding for target `AudioQualityTier` (default `high` `256k` AAC; respects `FamilyMode` clean variants where applicable).
     - Runs at low concurrency (`2` FFmpeg workers, yielding automatically whenever an active live stream or interactive cache miss is in flight so foreground playback is never starved).
     - Exposes Admin-only (`requireAdminMiddleware()`) endpoints:
       - `POST /api/admin/transcode-cache/prewarm` (starts/resumes full-library batch pre-warm, `202`/`200`)
       - `GET /api/admin/transcode-cache/status` (returns `state: "idle" | "running" | "completed" | "cancelled"`, `totalTracks`, `cachedTracks`, `remainingTracks`, `processedInBatch`, `failedInBatch`, `cacheSizeBytes`, `maxCacheBytes`)
       - `POST /api/admin/transcode-cache/cancel` (cancels active batch cleanly)
     - Optionally hooks into `WatcherManager` / `ScanRun` completion to queue newly added `.opus` tracks for low-priority pre-warming automatically.
   - Add a compact **Transcode Cache** status & 1-click **"Pre-Warm Library Cache"** / **"Cancel"** control inside a lazy-loaded Admin Settings section on Desktop Web (`<= 500 kB` chunk budget preserved) and update `HumApiClient` + `web-client-contract.test.ts`.

## Acceptance Criteria

1. `packages/media-streamer/src/transcode-cache.ts` and all new modules are strictly `< 550` lines (well below the 700-line ceiling) with zero `any` or unsafe casts.
2. Vitest tests verify:
   - Cache hits skip `readdir` eviction scans and return exact `200`/`206` byte ranges with `X-Hum-Transcode-Cache: hit`.
   - Cold cache misses with `?mode=progressive` return `200` `audio/aac` (`X-Hum-Transcode-Cache: live-stream`) immediately before background cache materialization finishes, trigger background cache population, kill FFmpeg cleanly on request abort, and enforce `-protocol_whitelist file`, `-format_whitelist`, `shell: false`, and fail-closed `FamilyMode` (`403`/`404` on un-cleaned explicit tracks, strict `original` vs `clean` isolation).
   - `TranscodePrewarmRunner` routes enforce `requireAdmin` (`403` for `'member'` accounts in `account-auth.test.ts`), report accurate progress/bytes, and cancel cleanly.
3. `pnpm check` passes 100% (including `subprocess:check`, `arch:check`, `bundle:check`, and `web-client-contract.test.ts`).
