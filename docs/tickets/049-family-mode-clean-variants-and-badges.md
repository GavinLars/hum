# Ticket 049: Explicit / Clean `FamilyMode` — `ContentRating`, `CleanVariant` Swapping & UI

- **Packages**: `packages/domain`, `packages/db`, `packages/library-indexer`, `packages/media-streamer`, `packages/playlist-engine`, `apps/server`, `apps/web`
- **Door Type**: One-way door (SQLite migration + streaming & offline cache resolution; implements [ADR 005](../adr/005-family-mode-clean-variants-and-non-destructive-stem-splicing.md)) | **Blast Radius**: High
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Ship a seamless, non-destructive Explicit / Clean **`FamilyMode`** across Desktop, iPhone PWA, and Offline Bundles: explicit `Track`s display an `E` badge, automatically swap to a linked or generated `CleanVariant` when `FamilyMode` is enabled, and hide/skip un-cleaned explicit tracks without ever bleeping or cutting to dead silence.

## Scope

1. **Domain & SQLite Schema (`packages/domain`, `packages/db`)**:
   - Add `ContentRatingSchema` (`'explicit' | 'clean' | 'unknown'`) and `CleanVariantSchema` (`{ kind: 'linked_track', linkedTrackId }` | `{ kind: 'generated_audio', generatedAudioPath }`) in `@hum/domain`.
   - Add SQLite migration adding `content_rating` + `content_rating_source` (`'tag' | 'lyrics' | 'manual' | 'unknown'`) on `tracks`, plus `clean_variants` table (`track_id UNIQUE`, `kind`, `linked_track_id`, `generated_audio_path`, `created_at`, `updated_at`), and `family_mode` persisted in `app_settings`.
   - Full fresh + upgraded legacy parity coverage in `schema-parity.test.ts`.

2. **Explicit Detection & Clean-Version Discovery (`packages/domain`, `packages/library-indexer`, `apps/server`)**:
   - Extract explicit advisory tags during indexing (`ITUNESADVISORY` / `RATING` / `EXPLICIT` tags) read-only without touching files.
   - Add a pure profanity-scanning detector over cached `Lyrics` (with false-positive word-boundary guards) to classify tracks whose audio tags lack advisory metadata, plus manual per-track override (`explicit` / `clean`).
   - **Clean-Version Finder**:
     - Auto-detect potential owned clean pairs already in the library (matching artist + title with `(Clean)` / `(Radio Edit)` / `Clean Version`) for 1-click pairing into `clean_variants`.
     - Add an on-demand external lookup (zero-key iTunes Search API / MusicBrainz with `AbortSignal` timeout + backoff) in the Review drawer to tell Gavin which explicit tracks have an official clean release available to acquire.

3. **Transparent Stream, Query & Offline Swapping (`packages/media-streamer`, `packages/playlist-engine`, `apps/server`, `apps/web`)**:
   - **When `FamilyMode` is ON**:
     - `GET /api/tracks/:id/stream` (and artwork/metadata-preserving playback) transparently resolves the track's `CleanVariant` file (validating `realpath` containment against `LibraryRoot` for `linked_track` or `data/clean-variants/` for `generated_audio`) so the clean audio plays seamlessly under the original `Track` ID—preserving likes, playlists, lyrics, and Recap stats.
     - Explicit tracks **without** a `CleanVariant` are filtered out of Library, Browse, SmartPlaylists, Vibes, Search, and Radio/Autoplay (and skipped cleanly in existing queues/manual playlists).
     - `OfflineBundle` cache keys incorporate the active variant (`clean` vs `original`) so Family Mode downloads cache and play clean audio offline on iPhone.

4. **UI (`apps/web`)**:
   - Render a crisp **`E`** badge beside explicit tracks in Track rows, Album views, Search results, Mini-player, and Now Playing (and a subtle `Clean` indicator when a `CleanVariant` is actively substituted in `FamilyMode`).
   - Add a global **`Family Mode`** toggle in `Settings` (and quick-access header/Library status pill when active) + a **Manage Explicit & Clean Tracks** review drawer showing:
     - Explicit tracks with a `CleanVariant` ready (linked or stem-cleaned)
     - Explicit tracks needing a clean version (with 1-click library pair suggestion, manual link picker, official clean-release check, or manual `Mark Clean` override).

## Acceptance Criteria

1. `schema-parity.test.ts` passes for both fresh and upgraded DBs with `content_rating` and `clean_variants`.
2. Security boundary tests verify `generated_audio_path` and `linked_track_id` enforce canonical `realpath` containment and cannot traverse outside `data/clean-variants/` or registered `LibraryRoot`s.
3. Integration tests verify: with `FamilyMode` ON, an explicit track with a `CleanVariant` streams the clean audio under the original track ID; an explicit track without a `CleanVariant` is excluded from tracks/albums/smart-playlists/vibes/radio.
4. `web-client-contract.test.ts` covers all new Family Mode / Clean Variant endpoints.
5. `pnpm check` passes cleanly.
