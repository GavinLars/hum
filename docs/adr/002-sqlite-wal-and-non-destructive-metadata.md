# ADR 002: SQLite (WAL + FTS5) and Non-Destructive Metadata Storage

- **Status**: Accepted
- **Date**: 2026-12-17
- **Door Type**: One-way door (persistence engine & file-safety guarantee)

## Context

`hum` needs to index 5,000–30,000+ audio files, support instant search and complex recursive `SmartPlaylist` queries (`AND`/`OR` over genres, preferences, tags, play counts), and let the user edit genres/tags without risking corruption of their original audio library.

## Decision

1. Use **SQLite** (via Drizzle ORM + `better-sqlite3` or Node's native SQLite driver) with `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, and **FTS5** for fast full-text search.
2. **Non-destructive invariant**: `hum` NEVER writes to or modifies audio files in watched `LibraryRoot` folders. All `TrackMetadata` edits, `Preference` states (`liked`/`neutral`/`disliked`), and `Tag` assignments are stored exclusively in SQLite.
3. Uploaded files (via web UI) are written only into the dedicated app-managed `uploads` `LibraryRoot`.

## Alternatives Considered

1. **Managed Postgres (Supabase / PlanetScale)**:
   - Rejected for a local self-hosted PC server: adds external network latency/dependency and setup overhead when SQLite is local, zero-ops, single-file backupable, and sub-millisecond for 30k rows.
2. **Writing metadata edits back to ID3/Vorbis tags on disk**:
   - Rejected: One-way door with high blast radius (tag corruption, format incompatibilities, triggering re-syncs/backups).

## Consequences

- **Positive**: Zero-config local persistence, trivial single-file backups, fast indexed Smart Playlist queries, and 100% safety for original audio files.
- **Negative**: If the user moves/renames a file outside `hum`, the indexer must match by content hash (or partial fingerprint) to preserve `Preference` and `Tag` associations where possible.
