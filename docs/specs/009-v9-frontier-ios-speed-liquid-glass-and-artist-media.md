# Spec 009: `hum` v9 — Frontier Native iOS Speed, Liquid Glass Polish, and Editorial Artist Media

- **Status**: Complete (Tickets `073`–`079` Complete — closed in [Batch Retro 010](../retros/010-tickets-073-to-078.md))
- **Previous Milestone**: [Spec 008 (v8 Complete — Ticket 072)](008-v8-accounts-native-ios-and-carplay.md) & [Batch Retro 009](../retros/009-tickets-066-to-071.md)
- **Glossary Updates**: Minted `TranscodeCache`, `ArtistMedia`, and `SimilarArtist` in [docs/glossary.md](../glossary.md).
- **New ADR**: [ADR 008: Server Transcode Cache, Artist Media Enrichment, and Frontier iOS Liquid Glass UX](../adr/008-transcode-cache-artist-media-and-frontier-ios-ux.md).

## Context & Goals

With v8 live on Gavin's iPhone Air via TestFlight, Spec 009 focuses on turning `hum` from "working native app" into a **frontier, top-of-the-line music experience** matching the speed, fluidity, and editorial beauty of Apple Music (iOS 26 Liquid Glass) while staying 100% self-hosted:

1. **Instant Playback (<300ms) & Zero-Lag 120Hz Synced Lyrics**: Eliminate the 2–3 second cold-start track delay via a bounded server-side `TranscodeCache` (`206` byte-range M4A/AAC + next-track pre-warming) and fix lagging lyrics with 60/120Hz `TimelineView` playhead interpolation, `syncOffsetMs` support, and eager `VStack` auto-centering.
2. **Real Artist Photos, Bios, Looping Hero Videos & Owned Similar Artists**: Automatically enrich & cache high-res artist portraits, wide hero backdrops, concise bios, optional muted looping `.mp4` hero videos, and owned `SimilarArtist` links on the `hum` server—powering both **iOS** and **Desktop Web**.
3. **Frontier Liquid Glass iOS Refresh & Editorial Artist/Album/Now Playing Pages**: Upgrade `apps/ios/HumApp` with floating Liquid Glass chrome, 120fps downsampled artwork caching, and full-bleed editorial Artist pages (ambient color wash, looping video or cinematic Ken Burns photo hero, `Info`/`Play`/`Radio` cluster, Latest Release glass card, Top Tracks, Albums vs. Singles & EPs split, and circular Similar Artists carousel).

## Grilled Decisions & Scope

### 1. Instant Playback & Zero-Lag Lyrics (Ticket 073 — One-Way Door)
- **Server `TranscodeCache` (`packages/media-streamer`, `apps/server`)**:
  - Atomic LRU disk cache in `data/transcode-cache/` (gitignored, default `25 GB` cap) keyed by `(trackId, contentHash, variant, qualityTier)`.
  - Deduplicates concurrent transcodes for the same key; serves cached M4A/AAC files with exact `Content-Length`, `ETag`, and RFC 7233 `206 Partial Content` while keeping `FamilyMode` fail-closed.
  - Adds `POST /api/tracks/:id/prewarm` (rate-limited, authenticated) so clients can warm the next queued track in the background.
- **iOS Fast-Start & 120Hz Lyrics (`apps/ios/`)**:
  - Tighten `AVQueuePlayerBackend` periodic time observer (`0.5s` → `0.1s`), emit playback-rate/anchor timestamps, trigger background pre-warm for the next queued track, and fast-start ready items cleanly.
  - Upgrade `NowPlayingLyricsView` to `TimelineView(.animation(minimumInterval: 1.0 / 60.0))` playhead interpolation honoring `syncOffsetMs`, replace `LazyVStack` with `VStack` so `ScrollViewReader` centering never jumps or stalls, and fix active-line tracking.

### 2. `ArtistMedia` & `SimilarArtist` Server Engine (Ticket 074 — One-Way Door)
- SQLite migration `0022_artist_media` (`artist_media` + `artist_similar_artists` tables, 1:1 Drizzle parity in `schema-parity.test.ts`).
- Zero-key enricher (`packages/library-indexer` / `apps/server`) querying Deezer (1000×1000 portraits + related artists), Wikimedia/Wikipedia (editorial photos + concise bios), and TheAudioDB (wide fanart banners + clearlogo wordmarks) with `AbortSignal` timeouts, polite rate limits, and bounded backoff; local genre/`AudioFeatures` fallback guarantees `SimilarArtist`s always match owned artists.
- Local disk storage in `data/artist-media/` (gitignored, strict path containment) served via `GET /api/artists/:name/media`, `GET /api/artists/:name/portrait`, `GET /api/artists/:name/hero-image`, and byte-range `206` `GET /api/artists/:name/hero-video`, plus Admin enrichment trigger (`POST /api/admin/artist-media/enrich`) and manual image/video/bio override endpoints.
- Optional isolated local CLI helper (`scripts/artist-media/prepare-hero-video.py`) to trim & transcode any local clip into a compact muted looping H.264/HEVC hero `.mp4` for an artist.

### 3. Desktop Web Editorial Artist Page & Admin Media Manager (Ticket 075)
- Upgrade Desktop Web `ArtistDetailView` with full-bleed hero backdrop (looping muted video when present, wide hero image + ambient wash otherwise), concise bio modal, Latest Release highlight card, Top Tracks, Albums vs. Singles & EPs split, and circular real-photo `SimilarArtist` carousel.
- Add lazy-loaded Admin **Artist Media** controls in Settings ("Enrich Library Artist Media" + per-artist hero/portrait/video/bio override) keeping `index-*.js` well below `500 kB`.

### 4. iOS Frontier Liquid Glass Chrome & 120fps Performance Overhaul (Ticket 076)
- Floating **Liquid Glass** Mini-Player pill + airy glass tab/search chrome across `apps/ios/HumApp`.
- Upgrade `ArtworkCache` with display-size image downsampling (`CGImageSourceCreateThumbnailAtIndex`) + memory `NSCache` + in-flight request deduplication so scrolling 2,700+ tracks/albums/artists stays locked at 120fps with zero pop-in.
- Polish Home (`hum` DJ hero, Continue Listening, Quick Vibes), Library, and Playlists spacing, typography, spring motion, and touch ergonomics.

### 5. iOS Editorial Artist & Album Pages (Ticket 077)
- Build the Apple Music-inspired **Artist Page** on iOS:
  - Edge-to-edge full-bleed hero extending behind Dynamic Island: seamless looping muted `AVPlayer` video when `heroVideoUrl` exists, smooth cinematic Ken Burns photo motion otherwise, dissolving cleanly into a color-extracted ambient gradient.
  - Floating glass `<` and `•••` header pills, expressive artist title/wordmark, and circular **`i` (Bio Sheet)** · **Play** · **Start Radio** action cluster.
  - **Latest Release** frosted glass highlight card, **Top Tracks** (5-row compact list with `↓` offline badge, `E`, `•••`), **Albums** vs. **Singles & EPs** horizontal carousels, and **Similar Artists** circular real-photo carousel.
- Upgrade `AlbumDetailView` with matching full-bleed artwork hero + ambient color wash + download/flow actions.

### 6. iOS Frontier Now Playing & Lyrics Polish (Ticket 078)
- Animated ambient artwork color backdrop, Apple Music-style active-line scale & subtle blur on inactive lyrics lines, in-sheet `±0.25s` lyrics sync offset nudge, and subtle haptic feedback (`UIImpactFeedbackGenerator`) on playback & Like/Dislike actions.

### 7. Final Batch Retro 010 (Ticket 079)
- Full adversarial Spec + Standards + Security audit across Tickets `073–078`, verify `pnpm check` + GitHub Actions `swift test` / `xcodebuild` / TestFlight release, and close out Spec 009 in `docs/project-memory.md`.

### Explicitly Deferred to Spec 010 (v10)
- Native iOS `AVAudioEngine` 5-band EQ, Loudness Normalization (`-11 LUFS`), and iOS Dual-Deck Crossfade.
- Lossless/non-Opus library download workflow & Siri / App Intents.

## Smart-Zone Ticket Plan

| Ticket | Title | Door / Model |
| :--- | :--- | :--- |
| [073](../tickets/073-transcode-cache-fast-start-and-120hz-lyrics.md) | Server `TranscodeCache` (`206` Fast-Start) & iOS Instant Playback + 120Hz Synced Lyrics Fix | One-way (cache/audio) · Neon High |
| [074](../tickets/074-artist-media-schema-enricher-and-api.md) | `ArtistMedia` & `SimilarArtist` Schema (`0022`), Zero-Key Enricher & Byte-Range Video API | One-way (DB/media) · Neon High |
| [075](../tickets/075-desktop-editorial-artist-page-and-media-manager.md) | Desktop Web Editorial Artist Page & Admin Artist Media Manager | Two-way · Neon Medium |
| [076](../tickets/076-ios-liquid-glass-chrome-and-120fps-perf.md) | iOS Frontier Liquid Glass Chrome, Floating Mini-Player & 120fps Image/Scroll Overhaul | Two-way · Neon High |
| [077](../tickets/077-ios-editorial-artist-and-album-pages.md) | iOS Editorial Artist & Album Pages (Photo/Video Hero, Ambient Wash & Similar Artists) | Two-way · Neon High |
| [078](../tickets/078-ios-frontier-now-playing-and-lyrics-polish.md) | iOS Frontier Now Playing & Lyrics Polish (Ambient Backdrop, Line Emphasis & Haptics) | Two-way · Neon Medium |
| [079](../tickets/079-batch-retro-tickets-073-to-078.md) | Batch Retro 010 (Tickets 073–078 & Spec 009 Closeout) | Guardrail ratchet · Neon High |
