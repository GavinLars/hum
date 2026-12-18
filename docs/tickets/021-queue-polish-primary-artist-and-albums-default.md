# Ticket 021: Queue Polish, Primary Artist Grouping, Albums Default & Mobile Sorting

- **Packages**: `packages/domain`, `packages/db`, `apps/server`, `apps/web`
- **Door Type**: Two-way door | **Blast Radius**: Medium

## Scope

1. **Queue UX Fixes (`apps/web`)**:
   - **Clear Queue preserves currently playing track**: Update `clearQueue` in `apps/web/src/player/playback-queue.ts` and `use-audio-player.ts` so clearing the queue removes all *upcoming* (and previous) tracks while keeping the currently playing track active and uninterrupted.
   - **Auto-scroll while dragging in Queue**: When dragging a track near the top or bottom edge of the Queue scroll container (both desktop pointer drag and iPhone touch drag), smoothly auto-scroll the list via `requestAnimationFrame` so dragging from the bottom to the top works in one continuous motion.

2. **Clean Primary Artist Grouping (`packages/domain`, `packages/db`, `apps/server`)**:
   - Add a pure helper `extractPrimaryArtist(artist: string | null | undefined, albumArtist?: string | null | undefined): string` in `@hum/domain`:
     - Uses `albumArtist` when present and non-empty (and not `"Various Artists"`).
     - Otherwise strips featured/collaborator suffixes (`feat.`, `ft.`, `featuring`, `with`, `;`, and `, ` while preserving names like `"Tyler, The Creator"`).
   - Group `GET /api/artists` by primary artist so `"Baby Keem"`, `"Macklemore"`, `"Black Eyed Peas"`, `"Zach Bryan"`, etc. each appear **once** with all of their albums and featured tracks inside, and ensure clicking an artist filters `GET /api/tracks` to all tracks matching that primary artist.

3. **Default to Albums View & Mobile Sort Controls (`apps/web`)**:
   - Default the Library view switcher to **Albums** on launch (keeping **Albums | Artists | Songs** one tap away).
   - Surface a clean, compact **Sort** control on mobile viewports for Albums (`A–Z`, `Artist`, `Year`, `Recently Added`), Artists (`A–Z`, `Most Tracks`), and Songs (`Recently Added`, `Title`, `Artist`, `Most Played`).

## Acceptance Criteria

1. Unit tests verify `clearQueue` keeps the active track playing, and `extractPrimaryArtist` collapses `"Baby Keem, Kendrick Lamar"` → `"Baby Keem"` while preserving `"Tyler, The Creator"`.
2. DB/API tests verify `GET /api/artists` groups featured tracks under the primary artist and `GET /api/tracks?artist=...` returns all of them.
3. Browser verification shows Albums as the default landing view, mobile sort controls, and drag auto-scroll.
4. `pnpm check` passes cleanly.
