# Ticket 052: Multi-User `Profile`s — Domain, SQLite Migration & Profile-Scoped Repositories

- **Packages**: `packages/domain`, `packages/db`, `packages/playlist-engine`
- **Door Type**: One-way door (SQLite multi-profile schema migration & repository scoping; implements [ADR 006](../adr/006-multi-user-profiles-audio-features-and-cross-device-flow.md)) | **Blast Radius**: High
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Introduce household multi-user **`Profile`** isolation at the domain, SQLite, and playlist-engine layers with a zero-data-loss migration that preserves all existing user data under the default `Gavin` profile while keeping the underlying music library shared.

## Scope

1. **Domain Schemas (`packages/domain`)**:
   - Add `ProfileSchema`, `CreateProfileInputSchema`, `UpdateProfileInputSchema`, `ProfileAvatarColorSchema`, `ProfilePinSchema` (4-digit numeric string), and `ProfileSettingsSchema` (`familyMode`, `hideLiveRecordings`, `crossfadeSeconds`, `smartCrossfade`).
   - Export canonical `DEFAULT_PROFILE_ID` (`"default"`) and helper types via `packages/domain/src/index.ts`.

2. **Zero-Data-Loss SQLite Migration & Schema (`packages/db`)**:
   - Add `profiles` table (`id`, `name`, `avatar_color`, `pin_hash`, `is_default`, `created_at`, `updated_at`) seeded with `{ id: 'default', name: 'Gavin', is_default: 1 }`.
   - Scope personal tables by `profile_id` (defaulting existing rows to `'default'`, with `ON DELETE CASCADE` to `profiles(id)`):
     - `profile_track_preferences` (`profile_id`, `track_id`, `preference`, `updated_at`; primary key `(profile_id, track_id)`) — migrated from `tracks.preference`.
     - `playlists.profile_id`
     - `smart_playlists.profile_id`
     - `play_events.profile_id`
     - `listening_profiles.profile_id` (plus `track_eq_overrides.profile_id`)
     - `profile_settings` (`profile_id PRIMARY KEY`, `family_mode`, `hide_live_recordings`, `crossfade_seconds`, `smart_crossfade`, `updated_at`) — migrated from global `app_settings`.
   - Keep shared library tables global (`library_roots`, `tracks`, `artwork`, `lyrics`, `clean_variants`, `track_audio_analysis`, `artist_top_tracks`, `scan_runs`, and canonical `Vibe` tags).
   - Update Drizzle `schema.ts` 1:1 with the SQL migration and verify both fresh and upgraded legacy DBs in `schema-parity.test.ts` (including data survival assertions for pre-existing preferences, playlists, smart playlists, play events, EQ profiles, and `family_mode`).

3. **Profile-Scoped Repositories & Playlist Engine (`packages/db`, `packages/playlist-engine`)**:
   - Add `profiles` repository (`list`, `getById`, `getDefault`, `create` — automatically seeding built-in `SmartPlaylist`s and `ListeningProfile`s for the new profile — `update`, `delete` preventing deletion of the last remaining profile).
   - Thread `profileId` (defaulting cleanly to `DEFAULT_PROFILE_ID` where callers haven't migrated yet, so `apps/server` stays green until Ticket 053) through track preference queries/mutations, `playlists`, `smartPlaylists`, `playEvents` / Recap, `home`, `listeningProfiles` / `trackEqOverrides`, and `profileSettings`.
   - Update `packages/playlist-engine` (`compileSmartPlaylistQuery`, `radio`) to join `profile_track_preferences` and `play_events` strictly scoped to `profileId`.

## Acceptance Criteria

1. `schema-parity.test.ts` passes 1:1 against Drizzle for both fresh DBs and upgraded legacy DBs from `0005`, proving zero data loss for existing likes, playlists, play events, EQ profiles, and `family_mode`.
2. Repository & playlist-engine boundary tests verify complete isolation between two profiles (`Gavin` vs `Brother`): likes/dislikes, manual playlists, smart playlists, Recap stats, `FamilyMode`, and `Radio` never leak across profiles, while shared tracks/artwork/clean variants remain visible to both.
3. Deleting a non-default profile cascades its personal rows cleanly without touching shared tracks; attempting to delete the last remaining profile is rejected.
4. `pnpm check` passes cleanly across all workspace packages.
