# Ticket 074: `ArtistMedia` & `SimilarArtist` Schema (`0022`), Zero-Key Enricher & Byte-Range Video API

- **Packages**: `packages/domain`, `packages/db`, `packages/library-indexer`, `apps/server`
- **Door Type**: One-way door (SQLite migration `0022`, external enrichment boundaries, and media file serving; implements [ADR 008](../adr/008-transcode-cache-artist-media-and-frontier-ios-ux.md)) | **Blast Radius**: High
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Give every artist in `hum` rich, cached **`ArtistMedia`** (high-res real portraits, wide editorial hero images, concise bios, optional muted looping `.mp4` hero videos, and owned **`SimilarArtist`** links) backed by SQLite (`0022`), local disk cache (`data/artist-media/`), zero-key public API enrichment, and safe byte-range HTTP endpoints.

## Scope

1. **Domain Schemas (`packages/domain`)**:
   - Add `ArtistMediaSchema`, `SimilarArtistSchema`, `ArtistMediaOverrideInputSchema`, and `ArtistMediaEnrichResultSchema` in a dedicated `packages/domain/src/artist-media.ts` module exported cleanly via `packages/domain/src/index.ts`.

2. **SQLite Migration `0022` & Repositories (`packages/db`)**:
   - Add `packages/db/src/migrations/0022-artist-media.ts`:
     - `artist_media`: `artist_key TEXT PRIMARY KEY` (canonical normalized artist name), `display_name TEXT NOT NULL`, `bio TEXT`, `portrait_path TEXT`, `hero_image_path TEXT`, `wordmark_path TEXT`, `hero_video_path TEXT`, `accent_hex TEXT`, `source TEXT NOT NULL DEFAULT 'none'`, `manual_override INTEGER NOT NULL DEFAULT 0`, `enriched_at TEXT`, `updated_at TEXT NOT NULL`.
     - `artist_similar_artists`: `artist_key TEXT NOT NULL`, `similar_artist_key TEXT NOT NULL`, `score REAL NOT NULL`, `source TEXT NOT NULL`, `PRIMARY KEY (artist_key, similar_artist_key)`.
   - Update Drizzle `schema.ts` 1:1 and verify fresh + legacy upgraded DB parity in `schema-parity.test.ts`.
   - Add `artist-media-repository.ts` for upsert, get by normalized artist key, list owned similar artists (strictly joining against owned non-missing `tracks` so only owned artists appear), and manual overrides.

3. **Zero-Key `ArtistMedia` Enricher & Disk Cache (`packages/library-indexer`, `apps/server`)**:
   - Add `data/artist-media/` to `.gitignore`.
   - Build a polite, timeout-bounded (`AbortSignal`), rate-limited enricher fetching:
     - **Deezer** public artist search/detail/related endpoints (high-res `1000×1000` portraits + related artist names).
     - **Wikimedia / Wikipedia** REST summary endpoint (concise bio + editorial portrait fallback).
     - **TheAudioDB** public free-tier search (wide fanart hero banner + clearlogo wordmark when available).
   - Download & save validated image bytes locally into `data/artist-media/` with strict path containment (never trusting remote filenames; enforce image content-type and max size cap).
   - Compute owned `SimilarArtist`s by combining matched public related artists with local genre/`AudioFeatures` cosine similarity across owned artists.
   - Respect `manual_override = 1` so automatic re-enrichment never overwrites user-chosen images/videos/bios.

4. **HTTP API & Local Hero Video Helper (`apps/server`, `scripts/artist-media/`)**:
   - `GET /api/artists/:name/media`: Returns `ArtistMedia` (bio, `accentHex`, boolean/URL flags for portrait, heroImage, wordmark, heroVideo, and owned `SimilarArtist[]` with portrait URLs).
   - `GET /api/artists/:name/portrait`, `GET /api/artists/:name/hero-image`, `GET /api/artists/:name/wordmark`: Serve cached local images with immutable/etag caching and strict path containment.
   - `GET /api/artists/:name/hero-video`: Serves cached muted looping `.mp4` with RFC 7233 `206 Partial Content` byte ranges so iOS `AVPlayer` and Desktop `<video>` loop instantaneously.
   - Admin-only (`requireAdmin`) endpoints: `POST /api/admin/artist-media/enrich` (batch enrich missing artists), `PATCH /api/admin/artists/:name/media` (update bio / upload custom portrait, hero image, or muted `.mp4` hero video with strict size & MIME/magic-byte checks).
   - Add isolated local helper `scripts/artist-media/prepare-hero-video.py` (following `coding-standards.md` Python subprocess/FFmpeg safety rules) to trim & transcode any local video into a compact 6–8s muted H.264/HEVC `1080p` looping `.mp4` (`-an -movflags +faststart`) for an artist.

## Acceptance Criteria

1. `schema-parity.test.ts` passes 1:1 on fresh and upgraded legacy DBs.
2. Enricher and HTTP boundary tests cover: mocked Deezer/Wikipedia/TheAudioDB responses, timeouts/429 backoff, owned-only `SimilarArtist` filtering, `manual_override` preservation, `206` byte-range video streaming, admin RBAC on mutations, and path-traversal / invalid-MIME rejection.
3. `pnpm check` passes 100% cleanly across all packages.
