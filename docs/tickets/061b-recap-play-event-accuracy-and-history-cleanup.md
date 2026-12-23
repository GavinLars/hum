# Ticket 061b: `PlayEvent` Accuracy (Dedup & Muted Guard) + Recap History Cleanup (`0020a`)

- **Spec**: [Spec 007.5](../specs/007.5-v7-5-crossfade-recap-and-notes.md)
- **Packages**: `packages/domain`, `packages/db`, `apps/server`, `apps/web`
- **Door Type**: One-way door (SQLite migration `0020a` + `PlayEvent` deletion API) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Prevent future Recap listening-time inflation (from muted/zero-volume tabs and duplicate `PlayEvent` submissions), deduplicate existing exact duplicate rows in SQLite (`0020a`), and provide a `Profile`-scoped **"Manage History"** cleanup tool inside `RecapView` so users can inspect anomalous days and delete bad `PlayEvent` rows.

## Scope

1. **Client Muted / Zero-Volume Listening Guard (`apps/web/src/player/`)**:
   - Update `ListeningTracker` and `audio-events.ts` to listen for `volumechange` and pause listening-time accumulation whenever `audio.muted === true` or `audio.volume === 0` (resuming cleanly when unmuted with `volume > 0` while playing).
   - Add unit tests in `listening-tracker.test.ts` and `audio-events.test.ts` proving muted / `volume = 0` playback records `0` listened seconds and unmuting resumes accurate tracking.

2. **SQLite Migration `0020a` & Server-Side `PlayEvent` Deduplication (`packages/db`)**:
   - Add `packages/db/src/migrations/0020a-play-event-dedup.ts` (registered in `migrations.ts` right after `0020_dj_feedback`, keeping `migrations.ts` under 700 lines):
     - Idempotently delete exact duplicate rows in `play_events` sharing `(profile_id, track_id, played_at, listened_seconds)`, keeping the lowest `rowid`.
     - Add index `idx_play_events_profile_track_played_at` on `play_events(profile_id, track_id, played_at)`.
   - Update Drizzle `schema.ts` and verify fresh + legacy-upgraded parity in `schema-parity.test.ts` (including verifying duplicate rows are collapsed on upgrade).
   - In `recordPlayEvent`, check for an existing row with the same `(profile_id, track_id, played_at, listened_seconds)` and treat duplicate retries / offline flushes idempotently without inserting a second row or double-incrementing play count.

3. **Recap History Inspection & Cleanup API (`packages/domain`, `packages/db`, `apps/server`)**:
   - Add Zod schemas in `@hum/domain`:
     - `RecapHistoryDaySummarySchema` (`day: YYYY-MM-DD`, `playCount`, `totalSeconds`, `topArtist`, `maxHourlyMinutes`, `hasConcurrentOverlap`)
     - `RecapHistoryEventSchema` (`id`, `trackId`, `title`, `artist`, `album`, `playedAt`, `listenedSeconds`, `completed`)
     - `DeleteRecapHistoryInputSchema` (discriminated union: `{ mode: "events", eventIds: string[] }` | `{ mode: "day", day: YYYY-MM-DD, artist?: string }`)
   - Repository methods in `@hum/db` strictly scoped to `profileId`:
     - `listPlayHistoryDays(profileId, limit?)` — aggregates `play_events` by UTC/local day (`substr(played_at, 1, 10)`) and computes `maxHourlyMinutes` per day (`hasConcurrentOverlap = maxHourlyMinutes > 65`).
     - `listPlayHistoryEventsForDay(profileId, day)` — returns chronological `PlayEvent` rows joined with `tracks` (explicit columns, no `SELECT *`).
     - `deletePlayHistory(profileId, input)` — transactionally deletes matching `play_events` strictly where `profile_id = ?`, recalculating/syncing `profile_track_stats` (`play_count`, `last_played_at`) for affected tracks so track play counts stay consistent with `play_events`.
   - HTTP routes in `apps/server` (`Cache-Control: no-store`, active `Profile` scoped):
     - `GET /api/recap/history/days`
     - `GET /api/recap/history/events?day=YYYY-MM-DD`
     - `DELETE /api/recap/history/events` (or `POST /api/recap/history/delete` — use standard `DELETE /api/recap/history` with JSON body or `POST /api/recap/history/delete` if preferred for strict HTTP client compatibility; document clearly in `HumApiClient` and test in `web-client-contract.test.ts`).

4. **Recap "Manage History" UI (`apps/web`)**:
   - Add a collapsible **"Manage History"** section/drawer inside `RecapView` (already lazy-loaded so `index-*.js` bundle budget is unaffected).
   - List recent listening days with total time, play count, top artist, and an **Overlap / High Activity** warning badge when `hasConcurrentOverlap` is true.
   - Clicking a day shows its artist breakdown (with 1-click **"Delete Artist on This Day"**) and individual `PlayEvent` list (with per-row delete and **"Delete Entire Day"**), gated behind an inline confirmation step.
   - After any deletion, refresh Recap stats immediately.

## Acceptance Criteria

1. Muted / `volume = 0` playback accumulates `0` seconds in `ListeningTracker`.
2. Submitting the same `(profileId, trackId, playedAt, listenedSeconds)` twice to `POST /api/tracks/:id/play-events` creates only one `play_events` row and increments `playCount` once.
3. Migration `0020a` passes `schema-parity.test.ts` on both fresh and legacy upgraded DBs and collapses exact duplicates safely.
4. Deleting `PlayEvent`s via the Recap History API is strictly `Profile`-isolated (Profile B cannot inspect or delete Profile A's events) and keeps `profile_track_stats` consistent.
5. `web-client-contract.test.ts` covers all new `HumApiClient` methods, and `pnpm check` passes cleanly.
