# Ticket 016: Library Browser — Artists & Albums Grid Views

- **Spec**: [004-v4-lockscreen-browse-eq-and-stats.md](../specs/004-v4-lockscreen-browse-eq-and-stats.md)
- **Packages**: `packages/domain`, `packages/db`, `apps/server`, `apps/web`
- **Door Type**: Two-way door | **Blast Radius**: Medium

## Scope

1. **Domain & DB Aggregation (`packages/domain`, `packages/db`, `apps/server`)**:
   - Add `AlbumSummary` (`album`, `artist`, `artworkHash`, `year`, `trackCount`, `totalDurationSeconds`) and `ArtistSummary` (`artist`, `artworkHash`, `albumCount`, `trackCount`, `totalDurationSeconds`) schemas.
   - Add fast indexed SQLite aggregation queries + paginated API endpoints:
     - `GET /api/albums` (supports search `q`, sort by `album | artist | year | recent`, pagination)
     - `GET /api/artists` (supports search `q`, sort by `artist | trackCount`, pagination)
     - Support filtering `GET /api/tracks` by exact `artist` and/or `album` (ordered by `trackNumber`, then `title`).
2. **Library View Switcher (`apps/web`)**:
   - Inside the Library section, add a sleek segmented switcher: **Songs | Albums | Artists**.
   - **Albums**: Responsive cover-art card grid; clicking an album opens an Album Detail header (cover art, artist, year, track count, **Play Album**, **Shuffle**) + ordered tracklist.
   - **Artists**: Clean artist grid/list; clicking an artist opens an Artist Detail view showing their Albums row + their tracks + **Shuffle Artist**.

## Acceptance Criteria

1. DB & API tests verify accurate grouping, counts, search filtering, and pagination across 1,000+ tracks.
2. Browser verification shows desktop and mobile screenshots of Albums grid, Album detail, and Artist detail.
3. `pnpm check` passes cleanly.
