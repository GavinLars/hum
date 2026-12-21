# Ticket 048: Artist Page "Top Tracks" (Real-World Popularity) & Clickable Artist/Album Links

- **Packages**: `packages/domain`, `packages/db`, `apps/server`, `apps/web`
- **Door Type**: One-way door (SQLite migration `artist_top_tracks`) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Bring Apple Music / Spotify-grade artist pages and effortless cross-navigation to `hum`: show each artist's **real-world Top Tracks** (matched to tracks you own in your library) on the Artist page, and make Artist and Album names clickable everywhere in the app.

## Scope

1. **Real-World Popularity Cache (`packages/domain`, `packages/db`)**:
   - Add Drizzle schema + idempotent SQLite migration for `artist_top_tracks` (`artist_key`, `track_title_normalized`, `rank`, `source`, `fetched_at`, `PRIMARY KEY (artist_key, rank)` or matched `track_id` index) with full `schema-parity.test.ts` coverage (fresh + upgraded DB).
   - Pure title/artist normalization helper in `@hum/domain` so external track titles (e.g., `"Cruel Summer"`, `"Blank Space (Taylor's Version)"`, punctuation/feat. variants) match owned `Track`s accurately.

2. **Zero-Key External Popularity Fetcher (`apps/server`)**:
   - Implement a polite, zero-API-key client querying **Deezer Public API** (`https://api.deezer.com/search/artist` → `/artist/:id/top`) with **ListenBrainz Popularity API** fallback, enforcing per-request `AbortSignal` timeouts, rate limiting, and bounded exponential backoff on `429`/`503`/transient errors.
   - Lazy-fetch + cache in SQLite on Artist page open (with a reasonable TTL, e.g., 30 days, and optional background refresh in Settings), returning owned `Track`s ordered by real-world popularity rank (top 5–10 with `See All`), falling back cleanly to personal `PlayEvent` + `liked` order only when an artist is offline or not found externally.

3. **Rich Artist Page & Clickable Navigation Everywhere (`apps/web`)**:
   - **Artist Page**: Show a **Top Tracks** section (playable in context as a Top Tracks list, with rank numbers `1..N`, artwork, album name, and quick actions) directly above the artist's **Albums / Discography** grid (and **Appears On** if featured on other albums).
   - **Clickable Artist & Album Links Everywhere**:
     - Mini-player (Desktop & Mobile)
     - Expanded Now Playing (Desktop & Mobile)
     - `Recap` (`Top Artists`, `Top Albums`, `Top Tracks`)
     - Desktop track context/`⋯` menu & Mobile `TrackActionSheet` (`Go to Album`, `Go to Artist`)
   - Clicking an Artist or Album navigates cleanly via Ticket `043`'s URL routes (closing Expanded Now Playing / sheets automatically).

## Acceptance Criteria

1. `schema-parity.test.ts` verifies fresh and legacy-upgraded SQLite parity for `artist_top_tracks`.
2. Unit tests cover title/artist fuzzy matching, external API timeout/429 handling, and offline/not-found fallback behavior.
3. `web-client-contract.test.ts` covers the artist detail + Top Tracks endpoint.
4. Live verification on multiple artists confirms real-world Top Tracks render in popularity order above Discography, and clicking Artist/Album links from Mini-player, Expanded Player, Recap, and Mobile `•••` sheet navigates cleanly.
5. `pnpm check` passes cleanly.
