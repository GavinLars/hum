# Ticket 028: Manual Playlists (`Playlist`) — Domain, SQLite Schema, Repository & HTTP API

- **Packages**: `packages/domain`, `packages/db`, `apps/server`, `apps/web/src/api`
- **Door Type**: One-way door (SQLite schema migration & public API) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (High)

## Scope

Introduce first-class manual `Playlist`s (distinct from `SmartPlaylist`s) across the backend and typed API client:

1. **Domain Schemas (`packages/domain`)**:
   - Define canonical Zod schemas and inferred types:
     - `PlaylistCoverStyleSchema`: `"mosaic" | "gradient" | "custom"`
     - `PlaylistCoverPresetSchema`: curated gradient preset keys (e.g., `"sunset"`, `"ocean"`, `"midnight"`, `"emerald"`, `"rose"`, `"amber"`, `"violet"`, `"slate"`)
     - `PlaylistSchema`, `PlaylistSummarySchema` (includes `trackCount`, `totalDurationSeconds`, up to 4 distinct `mosaicArtworkHashes`), `CreatePlaylistInputSchema`, `UpdatePlaylistInputSchema`, `AddPlaylistTracksInputSchema`, `ReorderPlaylistTracksInputSchema`.
   - Use exact glossary term `Playlist` everywhere (never `Mix` or `SongList`).

2. **SQLite Migration & Repository (`packages/db`)**:
   - Add migration creating:
     - `playlists` (`id TEXT PRIMARY KEY`, `name TEXT NOT NULL`, `description TEXT NOT NULL DEFAULT ''`, `cover_style TEXT NOT NULL DEFAULT 'mosaic'`, `cover_preset TEXT`, `cover_image_hash TEXT`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`)
     - `playlist_tracks` (`playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE`, `track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE`, `position INTEGER NOT NULL`, `added_at TEXT NOT NULL`, `PRIMARY KEY (playlist_id, track_id)`) + index on `(playlist_id, position)`.
   - Enforce **zero duplicates** at the DB layer (`PRIMARY KEY (playlist_id, track_id)`): adding tracks that already exist in the playlist is idempotent and returns `{ addedCount, skippedDuplicateIds }`.
   - Support atomic reorder (`reorderTracks(playlistId, orderedTrackIds)`), remove track (re-compacting integer `position`), and cascade delete cleanly.
   - Maintain 1:1 schema-vs-migration parity in Vitest.

3. **HTTP API & Typed Client (`apps/server`, `apps/web/src/api`)**:
   - `GET /api/playlists` — list all manual `Playlist`s (with track count, duration, and up to 4 mosaic artwork hashes).
   - `POST /api/playlists` — create a `Playlist` (optionally seeded with initial `trackIds` to support "Save as Playlist" snapshots in one round-trip).
   - `GET /api/playlists/:id` — get `Playlist` metadata + ordered `Track` list.
   - `PATCH /api/playlists/:id` — rename, edit description, or update cover style/preset.
   - `DELETE /api/playlists/:id` — delete `Playlist`.
   - `POST /api/playlists/:id/tracks` — append one or more `trackIds` (deduped).
   - `DELETE /api/playlists/:id/tracks/:trackId` — remove a `Track`.
   - `PUT /api/playlists/:id/tracks/order` — persist reordered `trackIds`.
   - *(Optional/if lightweight in same route)* `POST /api/playlists/:id/cover` — upload custom cover image (validated image MIME + size cap, content-addressed in artwork cache dir, zero path traversal).
   - Wire typed methods into `apps/web/src/api/client.ts` with server-backed Vitest contract tests.

## Acceptance Criteria

1. Drizzle-vs-migration parity test passes in `packages/db`.
2. Repository tests verify create, update, delete, duplicate-free add, remove + position compaction, atomic reorder, and mosaic artwork hash selection.
3. Server-backed HTTP client contract tests in `apps/web/src/api/client.test.ts` cover all `/api/playlists` endpoints and error cases (`400`, `404`).
4. `pnpm check` passes cleanly.
