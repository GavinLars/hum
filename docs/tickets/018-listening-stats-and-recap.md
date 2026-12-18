# Ticket 018: Listening Stats & "hum Recap" View

- **Spec**: [004-v4-lockscreen-browse-eq-and-stats.md](../specs/004-v4-lockscreen-browse-eq-and-stats.md)
- **Packages**: `packages/domain`, `packages/db`, `apps/server`, `apps/web`
- **Door Type**: One-way door (additive `play_events` table) | **Blast Radius**: Medium

## Scope

1. **Real Listening Time Tracking (`packages/domain`, `packages/db`, `apps/server`)**:
   - Add idempotent migration creating `play_events` (`id TEXT PRIMARY KEY`, `track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE`, `played_at TEXT NOT NULL`, `listened_seconds REAL NOT NULL`, `completed INTEGER NOT NULL DEFAULT 0`) with an index on `played_at` and `track_id`.
   - Add `POST /api/tracks/:id/play-events` (records listening session and increments `tracks.play_count` + `last_played_at` when threshold met, e.g. >= 30s or >= 50% of track).
   - Add `GET /api/stats/recap?range=7d|30d|year|all` returning:
     - `totalListenedSeconds`, `totalPlays`, `uniqueTracksPlayed`, `uniqueArtistsPlayed`
     - `topArtists` (ranked by `totalListenedSeconds`, with `playCount`, `artworkHash`)
     - `topTracks` (ranked by `playCount` & `totalListenedSeconds`, with full `Track` summary)
     - `topAlbums` (ranked by `totalListenedSeconds`, with `artworkHash`)
     - `dailyActivity` (listened minutes per day for the selected period)
2. **Accurate Client Reporting & "Recap" UI (`apps/web`)**:
   - Update `useAudioPlayer` to accumulate actual elapsed playback seconds (pausing the timer when paused/buffering, not double-counting seeks) and flush a `PlayEvent` on track end / skip / unload (queued offline if offline).
   - Add a **Recap** tab in the desktop Sidebar and mobile navigation:
     - Time-range selector (`7 Days`, `30 Days`, `This Year`, `All Time`)
     - Hero stat cards (Total Listening Time, Tracks Played, Top Artist, Top Track)
     - Ranked **Top Artists** (showing exact hours/minutes listened + proportional bar), **Top Tracks**, and **Top Albums** with one-tap Play.

## Acceptance Criteria

1. DB & API tests verify `PlayEvent` ingestion, accurate per-artist `totalListenedSeconds` aggregation, and `7d`/`30d`/`year`/`all` date-range filtering.
2. Client player tests verify accumulated listening time ignores paused intervals and flushes cleanly on track switch.
3. Browser verification shows desktop & mobile screenshots of the Recap view.
4. `pnpm check` passes cleanly.
