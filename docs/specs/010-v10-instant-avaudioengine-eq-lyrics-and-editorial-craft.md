# Spec 010: `hum` v10 — Sub-300ms `AVAudioEngine` Playback, Native iOS EQ, Apple Music-Grade Lyrics & Editorial Craft

- **Status**: Complete (Tickets `080`–`087`; closed by [Batch Retro 011](../retros/011-tickets-080-to-086.md))
- **Previous Milestone**: [Spec 009 (v9 Complete — Ticket 079)](009-v9-frontier-ios-speed-liquid-glass-and-artist-media.md) & [Batch Retro 010](../retros/010-tickets-073-to-078.md)
- **Glossary Updates**: Minted `EditorialCollection` and `AudioRouteBinding` in [docs/glossary.md](../glossary.md).
- **New ADR**: [ADR 009: Unified Native iOS `AVAudioEngine` Progressive Streaming, Live Cold-Miss Transcoding, and v10 Editorial Craft](../adr/009-avaudioengine-progressive-streaming-and-editorial-v10.md).

## Context & Goals

Real-device testing of `hum` v9 on Gavin's iPhone Air surfaced five high-leverage improvements that together unlock Apple Music-grade speed, sound quality, and visual polish:

1. **Sub-300ms Playback Start (Cached & Uncached)**: Eliminate the 5–6s uncached delay (via live progressive FFmpeg streaming on cold misses + non-blocking in-memory LRU eviction + full-library background `TranscodeCache` pre-warming) and the 1–2s cached delay (via a unified single-GET progressive `AVAudioEngine` streamer that skips `AVPlayer`'s sequential Range probes and conservative stall buffer).
2. **Native iOS 5-Band EQ, `-11 LUFS` Loudness Normalization & Personal Device Profiles**: Run real 5-band parametric EQ + `-11 LUFS` loudness normalization + safety peak limiting natively on iPhone Air & CarPlay via `AVAudioEngine` + `AVAudioUnitEQ`, strictly seed Gavin's 3 personal device-tuned `ListeningProfile`s (**AirPods Pro 3**, **Logitech G Pro X Headset**, **2009 Mercedes SLK300** Harman Kardon Logic 7) onto Gavin's `Profile` only, and support automatic Bluetooth/CarPlay/headphone route switching (`AudioRouteBinding`).
3. **Natural Apple Music-Grade Word-by-Word Lyrics**: Eliminate abrupt inter-line cut-offs by holding finished lines smoothly across short gaps (`< 3.5s`), render pulsing 3-dot instrumental break indicators only on long breaks (`>= 3.5s` / intro), preserve stable SwiftUI view identity, and render enhanced word-synced tracks with a smooth horizontal left-to-right progressive fill sweep + subtle vertical lift while keeping line-synced-only tracks on clean whole-line emphasis.
4. **Face-Safe Editorial Artist Page & Seamless Ambient Dissolve**: Use off-main-thread on-device Apple Vision face detection (`VNDetectFaceRectanglesRequest`, cached) so artist portraits never collide with the Dynamic Island or floating header pills, remove the dark horizontal seam below the hero by dissolving continuously into a shared ambient canvas color, and refine editorial hero proportions.
5. **Editorial Fluid-Mesh Poster Cards (`Made for You` & `Quick Vibes`)**: Introduce server-computed `EditorialCollection`s (**Heavy Rotation**, **Your Essentials**, **Unheard Gems**) and dynamic owned-artist rosters on `Quick Vibes`, rendered as rich fluid-mesh poster cards with `hum`'s signature mark, centered bold editorial typography, 1-tap glass Play buttons, and full collection detail views across **both iOS and Desktop Web**.

## Grilled Decisions & Scope

### 1. Server Sub-150ms Streaming & Full-Library `TranscodeCache` Pre-Warmer (Ticket 080 — One-Way Door)
- Pre-split `packages/media-streamer/src/transcode-cache.ts` (`697/700` lines) into `transcode-cache.ts`, `transcode-lru-index.ts`, and `live-transcode-stream.ts`.
- Cache `cacheRootRealPath`, move LRU accounting into an in-memory index so `enqueueEviction()` never blocks HTTP responses with `readdir` + `stat` scans, and make cache-hit `utimes` refreshes non-blocking.
- On non-Range cold cache misses (`?mode=progressive` or non-Range `GET /api/tracks/:id/stream`), stream FFmpeg live progressive AAC (`-f adts`, preserving `-protocol_whitelist file`, `-format_whitelist`, `shell: false`, and fail-closed `FamilyMode` isolation) while asynchronously populating the `+faststart` M4A cache entry in the background.
- Add `TranscodePrewarmRunner` (`POST /api/admin/transcode-cache/prewarm`, `GET /api/admin/transcode-cache/status`, `POST /api/admin/transcode-cache/cancel`, `requireAdmin`) + low-priority idle auto-warming for newly scanned tracks, plus a compact Admin **Transcode Cache** status/trigger card in Desktop Web Settings.

### 2. Unified Native iOS `AVAudioEngine` Progressive Streamer & DSP Graph (Ticket 081 — One-Way Door)
- Build `AVAudioEngineBackend` in `HumKit` conforming to `QueuePlayerBackend`:
  - Single-GET `URLSession` progressive downloader (`Authorization: Bearer`, `Accept-Encoding: identity`) feeding CoreAudio `AudioFileStream` → `AVAudioConverter` → bounded PCM ring buffer → `AVAudioPlayerNode` for ~100–250ms first-audio start on both cached M4A and live ADTS AAC streams, plus local temp spooling for instant seek-back and clean forward Range seeks.
  - Direct `AVAudioFile` playback for local offline `file://` bundles (~10–20ms start) and pre-primed next-track gapless handoff.
  - Native DSP graph: `AVAudioPlayerNode` → 5-band `AVAudioUnitEQ` (`60 Hz` lowShelf, `230 Hz`/`910 Hz`/`3.6 kHz` parametric, `14 kHz` highShelf) → preamp + `-11 LUFS` loudness normalization (`[-4, +6] dB`, vocal midrange protection) → safety peak limiter (`-0.3 dBFS`) → `mainMixerNode` → `outputNode`.
  - Pure `EffectiveEqCalculator` matching `@hum/domain`'s `computeEffectiveEq` 1:1.
  - Full `AVAudioSession` interruption, route-change, and `mediaServicesWereReset` recovery, plus a Settings toggle to switch back to `AVQueuePlayerBackend` if ever needed.

### 3. Personal Device-Tuned EQ Profiles (`0024`), iOS EQ UI & `AudioRouteBinding` (Ticket 082 — One-Way Door)
- Pre-split `packages/db/src/migrations.ts` (`698/700` lines) before adding migration `0024_personal_device_eq_profiles`.
- Strictly seed Gavin's 3 personal device-tuned `ListeningProfile`s onto Gavin's `Profile` (`id = 'default'` matching `'gavin'`), `is_built_in = 0`, `INSERT OR IGNORE` (never overwriting any existing profile, never visible to other member accounts):
  - **AirPods Pro 3**: `60 Hz +1.0`, `230 Hz -0.5`, `910 Hz +0.5`, `3.6 kHz +1.2`, `14 kHz +1.8`, `preamp -1.5 dB`
  - **Logitech G Pro X Headset**: `60 Hz +1.5`, `230 Hz -2.0`, `910 Hz +0.8`, `3.6 kHz +2.2`, `14 kHz +2.5`, `preamp -2.0 dB`
  - **2009 Mercedes SLK300** (Harman Kardon Logic 7 roadster cabin): `60 Hz +2.5`, `230 Hz -2.2`, `910 Hz +1.5`, `3.6 kHz +2.4`, `14 kHz +1.5`, `preamp -2.0 dB`
- Wire `HumAPIClient` EQ + audio-analysis endpoints, `EqSettingsViewModel`, and `AudioRouteMonitor` (`AudioRouteBinding`) in `HumKit`.
- Add iOS **Equalizer & Sound** settings screen (master EQ toggle, `-11 LUFS` Loudness Normalization toggle, Auto-EQ toggle, profile picker & 5-band editor, **"Auto-Switch EQ by Output"** toggle, 1-tap **"Bind to Current Output"** button) and a quick EQ profile pill inside `NowPlayingSheet`.

### 4. Apple Music-Grade Word-by-Word Lyrics Continuity & Horizontal Sweep (Ticket 083)
- Upgrade `LyricsParser` with `LyricsPlaybackSnapshot` (`activeLineIndex`, `lastActiveLineIndex`, `isInInstrumentalBreak`, `breakProgress`): hold finished lines smoothly across short inter-line gaps (`< 3.5s`) without ever resetting `isPast` or flashing, and emit instrumental break state only on intro or gaps `>= 3.5s`.
- Upgrade `NowPlayingLyricsView` with stable view identity across active/inactive transitions, custom wrapping word flow rendering a smooth horizontal left-to-right gradient fill sweep + gentle vertical lift (`-1.5pt`) & soft glow on enhanced word-synced tracks, clean whole-line emphasis on line-synced-only tracks, and pulsing 3-dot (`• • •`) instrumental break indicators.

### 5. Vision Face-Aware Artist Hero Framing & Seamless Ambient Dissolve (Ticket 084)
- Add off-main-thread cached Apple Vision face detection (`HeroFocalPointDetector` using `VNDetectFaceRectanglesRequest`) computing top-safe vertical alignment so artist faces always sit cleanly below the Dynamic Island and floating `<` / `•••` glass pills, with a smart upper-third fallback (`0.22`) and soft top sky-feather bleed when a face touches the source top edge.
- Eliminate the hard horizontal seam in `ArtistDetailView` (and `AlbumDetailView`) by removing the opaque near-black bottom stop inside `heroHeader` and dissolving directly into one continuous ambient canvas color extending seamlessly through the body sections, with refined editorial hero height and circular `(i)` · Play · Radio cluster proportions.

### 6. Server `EditorialCollection` Engine & Enriched Vibe Artist Rosters (Ticket 085)
- Add `EditorialCollection` (`heavy-rotation`, `your-essentials`, `unheard-gems`) to `@hum/domain` and `artistNames` to `HomeVibeCard`.
- Implement profile-scoped, `FamilyMode`- and `Hide Live Recordings`-aware `Your Essentials` (blending top-played, `liked`, and high-affinity artists with per-artist diversity caps), velocity-weighted `Heavy Rotation`, and `Unheard Gems` in `@hum/db`, returned on `GET /api/home` and `GET /api/home/collections/:id`.
- Mirror models and API methods in `HumKit` with full Vitest & `CodableContractTests` coverage.

### 7. Fluid-Mesh Editorial Poster Cards on iOS & Desktop Web (Ticket 086)
- Build signature fluid-mesh poster cards (`EditorialPosterCardView` with iOS 18 `MeshGradient` + layered silk highlights on iOS; `EditorialPosterCard` with layered organic CSS mesh gradients on Desktop Web) featuring `hum`'s corner mark, bold centered editorial typography, dynamic owned-artist rosters, and a 1-tap glass Play button.
- Surface a dedicated **"Made for You"** poster carousel (`Heavy Rotation`, `Your Essentials`, `Unheard Gems`) + upgraded **Quick Vibes** poster carousel (hiding `<3`-track Vibes on Home while keeping all 7 in Playlists/Vibes), with tapping a card opening a rich **Editorial Collection Detail View** (`Play`, `Shuffle`, `Flow Order`, track list).

### 8. Batch Retro 011 & Spec 010 Closeout (Ticket 087)
- Full 3-axis adversarial review (Spec + Standards + Security) across Tickets `080`–`086`, deterministic `arch:check` & `coding-standards.md` ratchets, full `pnpm check` + GitHub Actions `swift test` / Simulator / TestFlight verification, and Spec 010 closeout in `docs/project-memory.md`.

## Smart-Zone Ticket Plan

| Ticket | Title | Door / Model |
| :--- | :--- | :--- |
| [080](../tickets/080-server-sub150ms-streaming-and-library-prewarmer.md) | Server Sub-150ms Streaming: `TranscodeCache` Split, Non-Blocking LRU, Live Cold-Miss Streaming & Full-Library Pre-Warmer | One-way (streaming/cache) · Neon High |
| [081](../tickets/081-ios-avaudioengine-progressive-streamer-and-dsp.md) | Unified Native iOS `AVAudioEngine` Progressive Streamer, `AVAudioUnitEQ` & `-11 LUFS` Loudness Normalization (`HumKit`) | One-way (iOS audio core) · Neon High |
| [082](../tickets/082-personal-device-eq-profiles-and-ios-route-switching.md) | Personal Device-Tuned `ListeningProfile`s (`0024`), iOS EQ UI & Automatic `AudioRouteBinding` Switching | One-way (DB/EQ/routes) · Neon High |
| [083](../tickets/083-ios-apple-music-word-lyrics-continuity-and-sweep.md) | Apple Music-Grade Word-by-Word Lyrics Continuity, Horizontal Sweep & Instrumental Beat Dots | Two-way · Neon Medium |
| [084](../tickets/084-ios-vision-face-aware-artist-hero-and-ambient-dissolve.md) | Editorial Artist Page: On-Device Vision Face-Aware Top-Safe Framing & Seamless Ambient Dissolve | Two-way · Neon Medium |
| [085](../tickets/085-server-editorial-collections-and-vibe-artist-rosters.md) | Server `EditorialCollection` Engine (`Heavy Rotation`, `Your Essentials`, `Unheard Gems`) & Enriched Vibe Artist Rosters | Two-way · Neon Medium |
| [086](../tickets/086-editorial-fluid-mesh-poster-cards-ios-and-web.md) | Editorial Fluid-Mesh Poster Cards on iOS & Desktop Web (`Made for You`, `Quick Vibes` & Collection Detail Views) | Two-way · Neon Medium |
| [087](../tickets/087-batch-retro-tickets-080-to-086.md) | Batch Retro 011 (Tickets 080–086 Adversarial Audit, Guardrail Ratchets & Spec 010 Closeout) | Guardrail ratchet · Neon High |
