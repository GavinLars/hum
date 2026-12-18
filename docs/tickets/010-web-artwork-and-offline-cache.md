# Ticket 010: Web UI Album Art, Lock Screen & OfflineBundle Caching

- **Spec**: [002-v2-artwork-and-library-ui.md](../specs/002-v2-artwork-and-library-ui.md)
- **Package**: `apps/web`
- **Door Type**: Two-way door | **Blast Radius**: Medium

## Scope

1. **Album Art UI**:
   - Render lazy-loaded album art thumbnails (`/api/artwork/:hash`) with a sleek minimal `hum` fallback monogram/vinyl placeholder when `artworkHash` is `null` in:
     - Virtualized `TrackList` rows
     - Persistent bottom `PlayerBar`
     - `MobileNowPlaying` mini-player and full-screen Now Playing sheet
2. **iPhone / OS Lock Screen (`MediaSession`)**:
   - Pass absolute artwork URL (`/api/artwork/:hash`) into `navigator.mediaSession.metadata.artwork` when a track has `artworkHash`.
3. **OfflineBundle Artwork Caching**:
   - When downloading an `OfflineBundle`, also cache each unique `/api/artwork/:hash` URL in Cache Storage (and serve it via the Service Worker when offline, cleaning up orphaned artwork when a bundle is deleted).

## Acceptance Criteria

1. Tracks with embedded cover art display artwork cleanly across desktop and mobile viewports without layout shift.
2. `MediaSession` metadata includes artwork entries when `artworkHash` is present.
3. Downloading an `OfflineBundle` caches unique artwork URLs and renders covers in Airplane Mode / offline DevTools.
4. `pnpm check` passes cleanly.
