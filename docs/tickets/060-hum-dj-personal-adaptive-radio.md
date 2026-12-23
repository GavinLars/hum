# Ticket 060: `hum` DJ — Profile-Aware Adaptive Chapter Radio (`DjSession` / `DjSet`)

- **Packages**: `packages/domain`, `packages/db`, `packages/playlist-engine`, `apps/server`, `apps/web`
- **Door Type**: Two-way door (new DJ chapter engine, feedback persistence & Home/Player UI) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Ship **`hum` DJ**—a one-tap, Spotify-DJ-style personal radio experience scoped to each **`Profile`** that plays themed 3–5 track chapters (`DjSet`) sequenced with `FlowOrder`, feels smart on day 1 from existing listening history, lets you pivot vibes with one tap, and continuously learns from your completions, skips, and pivots.

## Scope

1. **Domain & Feedback Persistence (`packages/domain`, `packages/db`)**:
   - Add `DjChapterKindSchema` (`'heavy_rotation' | 'time_of_day_vibe' | 'rediscover_liked' | 'energy_lift' | 'artist_spotlight' | 'genre_deep_dive' | 'fresh_additions'`), `DjSetSchema` (`setId`, `kind`, `headline`, `subtitle`, `vibeSlug?`, `trackIds`), and `DjFeedbackEventSchema` (`'completed' | 'early_skip' | 'pivot_set'`).
   - Add `dj_feedback` table (`id`, `profile_id`, `chapter_kind`, `vibe_slug`, `artist`, `genre`, `track_id`, `event`, `created_at` with `ON DELETE CASCADE` to `profiles(id)`) in a clean migration with full `schema-parity.test.ts` coverage (fresh + upgraded legacy DBs).

2. **Adaptive DJ Chapter Engine (`packages/playlist-engine`)**:
   - Implement `generateNextDjSet({ profileId, localHour, recentTrackIds, recentChapterKinds, pivotRequested, familyMode, hideLiveRecordings })`:
     - **Day-1 Personalization**: Immediately leverages the active `Profile`'s existing `PlayEvent`s, `Preference`s (`liked` boost, `disliked` hard exclusion), auto-assigned `Vibe` tags, `AudioFeatures`, and local time of day (e.g., morning/midday momentum vs. late-night chill).
     - **Ongoing Adaptation**: Incorporates `dj_feedback` weights (boosting chapter kinds, artists, genres, and vibes you finish; cooling down ones you early-skip `< 30s` or pivot away from).
     - **Variety & Flow**: Never repeats recently played tracks or back-to-back chapter kinds; picks 3–5 cohesive tracks and sequences them through `FlowOrder` so every chapter flows smoothly (and crossfades cleanly on Desktop).
     - **Cold-Start Friendly**: Works gracefully even for a brand-new `Profile` (e.g., Gavin's brother on day 1) using `Vibe`s, `AudioFeatures`, and popular/recently-added tracks, then personalizes rapidly as he listens.
     - Strictly honors `FamilyMode` (fail-closed) and `Hide Live Recordings`.

3. **Server Endpoints (`apps/server`)**:
   - `POST /api/dj/next-set` — returns the next `DjSet` hydrated with full `Track` records for the active `Profile`.
   - `POST /api/dj/feedback` — logs completion, early skip, or chapter pivot to `dj_feedback`.
   - Full `web-client-contract.test.ts` coverage.

4. **`hum` DJ UI (`apps/web`)**:
   - Prominent **"Start DJ"** hero card on `Home` (Desktop + Mobile) so you can jump in with one tap.
   - Live **DJ Chapter Banner** in Now Playing & Queue showing the current `DjSet` headline & subtitle (e.g., *"Late-Night Chill Flow · Matched to your evening listening"*), plus a crisp **"Switch Vibe / Next Set"** button that logs a `pivot_set` event and immediately transitions into a fresh contrasting chapter.
   - Seamless auto-continuation: pre-fetches the next `DjSet` before the current chapter's last track ends so iOS WebKit synchronous `ended` handoffs stay 100% uninterrupted!

## Acceptance Criteria

1. `playlist-engine` unit & DB integration tests verify: day-1 personalization from existing `PlayEvent`s/`Preference`s, brand-new profile cold start, `dj_feedback` adaptation (penalizing early-skipped/pivoted chapters), `FlowOrder` sequencing, zero recent-track duplicates, and strict `FamilyMode` + `Hide Live Recordings` compliance.
2. `schema-parity.test.ts` and `web-client-contract.test.ts` pass.
3. Pre-fetching the next `DjSet` keeps iOS synchronous `ended` handoff intact (no async gap on `ended`).
4. `pnpm check` passes cleanly.
