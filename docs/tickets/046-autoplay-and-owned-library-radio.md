# Ticket 046: Owned-Library Autoplay & Start Radio (`RadioSeed`)

- **Packages**: `packages/domain`, `packages/db`, `packages/playlist-engine`, `apps/server`, `apps/web`
- **Door Type**: Two-way door (pure recommendation query + queue continuation) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Make playback never hit a dead end: add seamless **Autoplay** when a queue finishes and one-tap **Start Radio** from any `Track`, artist, or album—powered 100% by your owned library's metadata, `Vibe` tags, `TrackAudioAnalysis`, and `Preference` signals.

## Scope

1. **Owned-Library Radio / Continuation Engine (`packages/playlist-engine` & `packages/db`)**:
   - Add `RadioSeed` (`{ kind: "track", trackId }` | `{ kind: "artist", artist }` | `{ kind: "album", album, albumArtist? }`) in `@hum/domain`.
   - Implement a deterministic, parameterized-SQL + scoring recommendation service that selects ~25–40 cohesive tracks from the user's owned library using:
     - Shared genres & `Vibe` tags
     - Acoustic proximity via `TrackAudioAnalysis` (`integratedLufs` / `autoEqBands` spectral profile when available)
     - Related release era (when `year` is known)
     - Taste signals (`liked` boost, gentle variety weighting so unheard/less-played owned tracks surface alongside favorites, and artist-spacing so the same artist doesn't repeat back-to-back)
     - Strict exclusions: never include `disliked` tracks, exclude tracks already in recent History/Up Next, exclude holiday/Christmas genres unless seeded from one, and respect active `Hide Live Recordings` (and `FamilyMode` once Ticket 049 lands).

2. **HTTP Endpoint (`POST /api/radio` or `GET /api/radio`)**:
   - Accepts `RadioSeed`, `excludeTrackIds` (bounded list), `limit`, and optional `mode: "familiar" | "balanced" | "adventurous"`.
   - Returns ordered `Track[]` plus a lightweight human-readable `reason` summary (e.g., `"Similar genres & energy to Tame Impala"`).

3. **Autoplay & Start Radio UI (`apps/web`)**:
   - **Autoplay Toggle** in the Queue panel (persisted in `localStorage`, default `On`): when the final track of `Up Next` approaches completion (or finishes), seamlessly append Autoplay tracks seeded from the last played track so music keeps flowing (pre-fetched *before* track end so iOS synchronous `ended` handoff has the next track ready!).
   - **Start Radio** action in desktop `⋯`/context menus, Mobile `TrackActionSheet`, Album header, and Artist page.

## Acceptance Criteria

1. Unit & integration tests verify `RadioSeed` generation excludes `disliked` tracks, avoids duplicate/back-to-back artists, respects `Hide Live Recordings`, and returns deterministic ranked results against in-memory SQLite.
2. `web-client-contract.test.ts` covers the new Radio endpoint.
3. Pre-fetching Autoplay tracks ahead of queue end preserves synchronous `ended` handoff without breaking iOS background continuity.
4. Browser verification confirms `Start Radio` from a Track/Artist/Album and Queue `Autoplay` continuation work cleanly on Desktop and Mobile.
5. `pnpm check` passes cleanly.
