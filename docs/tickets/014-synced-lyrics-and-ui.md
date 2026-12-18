# Ticket 014: Synced Lyrics Backend (SQLite + LRCLIB) & Apple Music Lyrics UI

- **Spec**: [003-v3-ios-speed-apple-music-ui-and-lyrics.md](../specs/003-v3-ios-speed-apple-music-ui-and-lyrics.md)
- **Packages**: `packages/domain`, `packages/db`, `apps/server`, `apps/web`
- **Door Type**: One-way door (additive `track_lyrics` SQLite table) | **Blast Radius**: Medium

## Scope

1. **Domain & LRC Parser (`packages/domain`)**:
   - Add `Lyrics`, `SyncedLyricLine`, and optional `SyncedLyricWord` schemas/types to `@hum/domain`.
   - Implement a pure LRC parser supporting both standard line-synced `[mm:ss.xx] line` and enhanced word-by-word `[mm:ss.xx] <mm:ss.xx> word` timestamps.
2. **SQLite Cache (`packages/db`)**:
   - Add idempotent migration creating `track_lyrics` (`track_id TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE`, `source TEXT`, `plain_lyrics TEXT`, `synced_lrc TEXT`, `status TEXT` (`'found' | 'not_found'`), `fetched_at TEXT`).
3. **Lyrics Resolver & API (`apps/server`)**:
   - Add `GET /api/tracks/:id/lyrics`:
     1. Return cached SQLite `track_lyrics` if present.
     2. Otherwise check for a read-only sidecar `.lrc` file next to the audio file (path-contained inside `LibraryRoot`).
     3. Otherwise query free open **LRCLIB** (`https://lrclib.net/api/get?track_name=...&artist_name=...&album_name=...&duration=...` with polite `User-Agent` and short timeout) and cache the result (`found` or `not_found`) in SQLite so each track is only looked up once.
4. **Apple Music-Style Synced Lyrics UI & Offline Cache (`apps/web`)**:
   - Add a **Lyrics** toggle button in `MobileNowPlaying` and desktop `PlayerBar`/side panel.
   - Render smooth auto-scrolling synced lyrics: active line large & bright, past/upcoming lines gently dimmed; if enhanced word timestamps exist, highlight words progressively; **tapping any line seeks the player** to that timestamp.
   - Cache lyrics JSON inside `OfflineBundle` downloads so synced lyrics work offline on iPhone.

## Acceptance Criteria

1. Pure LRC parser unit tests verify standard LRC, enhanced word-by-word LRC, multi-timestamp lines, and malformed input handling.
2. Server API tests verify SQLite caching, sidecar `.lrc` loading (with path-containment), and mocked LRCLIB lookup + negative caching (`not_found`).
3. Web UI verified in browser showing synced line highlighting, auto-scroll, and tap-to-seek.
4. `pnpm check` passes cleanly.
