# Ticket 051: Personalized Home Screen & Streamlined Mobile Library Fold

- **Packages**: `packages/domain`, `packages/db`, `apps/server`, `apps/web`
- **Door Type**: Two-way door (new Home discovery view + Mobile Library header declutter) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Transform opening `hum` from a static A–Z album grid into an inviting, Apple-Music/Spotify-grade personal **Home** screen where you can jump into great music within 3 seconds—and reclaim the Mobile Library fold so album art appears immediately above the fold.

## Scope

1. **Personalized `Home` Endpoint (`GET /api/home`)**:
   - Single fast aggregated endpoint (honoring active `Hide Live Recordings` and `FamilyMode`) returning library-native shelves:
     - **Recently Played** (recent distinct albums/tracks/playlists with 1-tap play)
     - **Rediscover** (`liked` tracks you haven't played in 30+ days)
     - **Recently Added** (newest albums by `added_at`)
     - **Unheard Gems** (compact curated shelf of owned tracks with zero plays)
     - **Vibes** (all 7 curated Vibe cards in a clean horizontal/grid row—fixing the 5-vs-7 mismatch between Library and Playlists)
   - Covered by `web-client-contract.test.ts` and repository boundary tests.

2. **`Home` View (`apps/web`)**:
   - Make `Home` the default landing route (`/`) in both Desktop sidebar (`Home`, `Library`, `Playlists`, `Recap`, `Offline`, `Settings`) and Mobile bottom navigation (e.g., `Home`, `Library`, `Playlists`, `Offline` with `Recap` + `Settings` + `Search` cleanly reachable in the header/Home so every destination is 1–2 taps away).
   - Lead with a client-hydrated **Continue Listening** card (from Ticket `043`'s persisted session) alongside the server shelves.
   - Respect reduced motion, `>= 12px` / `>= 4.5:1` contrast, and clean artwork loading placeholders.

3. **Streamlined Mobile Library Fold (`390×844`)**:
   - Move the 6 Quick-Access / Vibe tiles out of the Mobile Library top chrome (they now live natively on `Home`).
   - Fold secondary actions (`Upload`, `Review Hidden Live`, `Sort`) into clean compact header menus so the first row of album artwork starts cleanly in the upper half of the `390×844` viewport (down from ~440px of top chrome).

## Acceptance Criteria

1. `GET /api/home` returns all shelves accurately while respecting `Hide Live Recordings` and `FamilyMode`; verified in Vitest + `web-client-contract.test.ts`.
2. Opening `hum` on Desktop (`1440×900`) and Mobile (`390×844`) lands on `Home` with instant 1-tap playback across Continue Listening, Recently Played, Rediscover, Recently Added, and all 7 Vibes.
3. Mobile `Library` displays the first row of album artwork well above the fold (`<= 220px` of header chrome).
4. `pnpm check` passes cleanly.
