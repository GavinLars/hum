# Ticket 002: SQLite Schema, WAL & Track Repository

- **Spec**: [001-v1-core-player.md](../specs/001-v1-core-player.md)
- **Package**: `apps/server` (or `packages/db` if extracted)
- **Door Type**: One-way door (database schema) | **Blast Radius**: Large

## Scope

Implement the SQLite persistence layer using Drizzle ORM with `PRAGMA journal_mode = WAL` and `PRAGMA foreign_keys = ON`:
- Tables: `library_roots`, `tracks`, `track_genres`, `tags`, `track_tags`, `smart_playlists`, `scan_runs`, `settings`
- FTS5 virtual table (`tracks_fts`) indexed on `title`, `artist`, `album` for instant search across 30k+ tracks
- Paginated cursor/offset queries for listing `Track`s (never return unbounded full library)
- Non-destructive `TrackMetadata`, `Preference`, and `Tag` update methods

## Acceptance Criteria

1. Migrations run cleanly against a fresh SQLite file and in-memory SQLite for tests.
2. Boundary tests insert 1,000+ synthetic tracks, verify FTS5 search, cursor pagination, `Preference` updates, and `Tag` attach/detach.
3. `pnpm check` passes cleanly.
