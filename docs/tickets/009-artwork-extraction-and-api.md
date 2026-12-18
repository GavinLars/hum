# Ticket 009: Embedded Album Art Extraction, Dedup Cache & API

- **Spec**: [002-v2-artwork-and-library-ui.md](../specs/002-v2-artwork-and-library-ui.md)
- **Packages**: `packages/domain`, `packages/db`, `packages/library-indexer`, `apps/server`
- **Door Type**: One-way door (additive SQLite migration) | **Blast Radius**: Medium

## Scope

1. **Domain & DB**:
   - Add optional `artworkHash: string | null` to `Track` in `@hum/domain`.
   - Add an idempotent SQLite migration adding `artwork_hash TEXT` to `tracks` and an `artwork` metadata table (`hash TEXT PRIMARY KEY, mime_type TEXT NOT NULL, size_bytes INTEGER NOT NULL, created_at TEXT NOT NULL`).
2. **Indexer (`packages/library-indexer`)**:
   - Extract the primary embedded picture (`common.picture[0]`) read-only via `music-metadata` during `scanRoot` and `ingestUpload`.
   - Validate safe image MIME types (`image/jpeg`, `image/png`, `image/webp`) and enforce a reasonable max image size (e.g., 10 MiB).
   - Hash bytes with SHA-256 and write once to a dedicated artwork cache directory (content-addressed deduplication; never overwrite existing identical hash).
   - Ensure existing unchanged tracks missing `artwork_hash` get backfilled cleanly on the next scan.
3. **Server API (`apps/server`)**:
   - Add `GET /api/artwork/:hash` (strict 64-char hex validation to prevent path traversal, `Cache-Control: public, max-age=31536000, immutable`, `ETag`, `304 Not Modified` support).
   - Return `artworkHash` on all `Track` API responses.

## Acceptance Criteria

1. Original audio files remain byte-for-byte untouched.
2. Scanning two tracks with identical embedded cover art writes only one deduplicated artwork file on disk.
3. `GET /api/artwork/:hash` rejects non-hex/traversal hashes with `400` and serves valid artwork with proper `Content-Type` and immutable cache headers.
4. `pnpm check` passes cleanly.
