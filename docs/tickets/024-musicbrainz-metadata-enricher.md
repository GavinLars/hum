# Ticket 024: Non-Destructive Metadata Enricher (MusicBrainz Release Years & Real Genres)

- **Packages**: `packages/domain`, `packages/db`, `apps/server`, `apps/web`
- **Door Type**: Two-way door (updates SQLite `tracks.year` and `track_genres` non-destructively; never touches audio files) | **Blast Radius**: Medium

## Scope

Fix inaccurate remaster/upload `year` tags (e.g., 80s/90s/2000s albums tagged as `2020s`) and generic `"Music"` genre tags across the library by looking up each unique `(primaryArtist, album)` once via the free, open **MusicBrainz API** and updating SQLite non-destructively:

1. **MusicBrainz Album Lookup (`apps/server`)**:
   - Query MusicBrainz `release-group` search (`https://musicbrainz.org/ws/2/release-group?query=...&fmt=json`) with a polite `User-Agent` (`hum-music-server/0.1.0`) and strict rate-limiting (1 request / 1,100ms, per MusicBrainz guidelines).
   - Extract the **original first-release year** (`first-release-date`, e.g., `1980` for *Back In Black*, `1987` for *Appetite For Destruction*, `2000` for *Hybrid Theory*) and top normalized genres/tags (mapping MusicBrainz tags to clean canonical genres like `Rock`, `Hard Rock`, `Metal`, `Indie Rock`, `Pop`, `Pop Rock`, `Country`, `Hip-Hop`, `R&B`, `Electronic`, `Alternative`).
   - Only replace generic `"Music"` / empty genres (preserve any genres the user already manually customized, unless `overwrite: true` is passed).
   - Never touch or modify original audio files on disk (ADR 002).

2. **Background Batch Endpoints (`apps/server`)**:
   - `POST /api/metadata/enrich` — starts a deduplicated background job iterating unique `(primaryArtist, album)` pairs (~197 lookups ≈ ~3.5 minutes) and updating matching tracks in SQLite.
   - `GET /api/metadata/enrich/status` — returns live progress (`state`, `totalAlbums`, `processedAlbums`, `updatedTracks`, `skippedAlbums`, `failedAlbums`).

3. **UI Trigger (`apps/web`)**:
   - Add a clean **"Enrich Years & Genres (MusicBrainz)"** card + progress bar inside the desktop **Folders** view so the user can kick it off with one click and watch progress live.

## Acceptance Criteria

1. Unit & server tests (with mocked MusicBrainz responses) verify accurate `first-release-date` parsing, canonical genre mapping, non-destructive SQLite updates, and rate-limit compliance.
2. Original audio files remain byte-for-byte untouched.
3. `pnpm check` passes cleanly.
