# Spec 002: `hum` v2 — Embedded Album Art & UI Library Folders Manager

- **Status**: Approved
- **Prerequisite**: Run an `improve-codebase-architecture` audit pass before starting Ticket 009.

## 1. Goals

1. **Embedded Album Art (`Artwork`)**:
   - Extract embedded cover art (`picture` frames via `music-metadata`) non-destructively during library scans and uploads.
   - Deduplicate images by SHA-256 content hash in a local artwork cache directory (`artworkHash` + `artworkMimeType` stored on `tracks` in SQLite) so a 15-track album stores only 1 cover image on disk.
   - Serve artwork via `GET /api/artwork/:hash` (and `GET /api/tracks/:id/artwork`) with immutable `Cache-Control` and `ETag` headers.
   - Display album covers across `apps/web`: virtualized Track List thumbnails, bottom Player Bar, Mobile Now Playing sheet, iPhone Lock Screen (`navigator.mediaSession.metadata.artwork`), and cached inside `OfflineBundle`s so artwork still renders in Airplane Mode.
2. **UI Library Folders Manager**:
   - Add a clean "Library Folders" panel/section in `apps/web` showing registered `LibraryRoot`s (watched & uploads), recent `ScanRun` summaries (added/updated/missing/errors), one-click **Rescan**, and add/remove folder controls without needing PowerShell.

## 2. Ticket Breakdown (Smart-Zone Sized)

| # | Ticket | Primary Module(s) | Door Type |
| :--- | :--- | :--- | :--- |
| 009 | [Embedded Album Art Extraction, Dedup Cache & API](../tickets/009-artwork-extraction-and-api.md) | `domain`, `db`, `library-indexer`, `server` | One-way (additive DB column) |
| 010 | [Web UI Album Art, Lock Screen & OfflineBundle Caching](../tickets/010-web-artwork-and-offline-cache.md) | `apps/web` | Two-way |
| 011 | [UI Library Folders Manager & Scan Status Panel](../tickets/011-ui-library-folders-manager.md) | `apps/web` | Two-way |
