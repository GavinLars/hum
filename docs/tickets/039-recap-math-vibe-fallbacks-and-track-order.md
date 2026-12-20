# Ticket 039: Fix Recap Play-Count Math, Vibe Fallbacks & Album Track Order

- **Packages**: `packages/domain`, `packages/db`, `packages/library-indexer`, `apps/server`
- **Door Type**: Two-way door | **Blast Radius**: Small–Medium
- **Recommended Model**: Gemini 4 Neon (Medium)

## Scope

Fix three data-trust issues uncovered during the live library audit:

1. **Recap Play-Count Math (`packages/db`, `apps/server`)**:
   - Investigate and fix the discrepancy where Recap reported fewer total plays (`137 tracks played`) than unique tracks (`157 unique tracks`)—ensure total plays and unique tracks are computed from the same consistent `play_events` / `tracks` source and time window, and add a Vitest invariant test asserting `totalPlays >= uniqueTracks` across all Recap periods.

2. **Sharper Vibe Fallback Rules (`packages/domain`)**:
   - Tighten the 7 built-in `Vibe` fallback rules (`Car`, `Flight`, `Focus`, `Gym`, `Late Night`, `Chill`, `Hype`) so:
     - Each Vibe has a distinct fallback profile (avoiding `Gym` and `Hype` opening with identical tracks).
     - Seasonal/holiday genres (e.g., `Christmas`, `Holiday`) are excluded from non-holiday Vibe fallbacks unless the track explicitly carries that Vibe's `Tag`.
     - Explicit user Vibe `Tag`s always take priority.

3. **Album Track-Number Order (`packages/library-indexer`, `packages/db`)**:
   - Check why albums are sorting alphabetically (missing `trackNumber` on `.opus` files—e.g., Vorbis `TRACKNUMBER` tag parsing or MusicBrainz backfill):
     - Ensure `LibraryIndexer` extracts `TRACKNUMBER` / `track.no` cleanly from `.opus` / Vorbis comments (including `"3/12"` string formats) during re-scan.
     - If MusicBrainz enrichment has release track positions available, optionally backfill missing `trackNumber` (only when currently `null`, non-destructive in SQLite) so albums play in true album track order instead of alphabetically.

## Acceptance Criteria

1. Vitest invariant test guarantees `totalPlays >= uniqueTracks` across all Recap periods.
2. Domain tests verify Vibe fallbacks exclude holiday/Christmas genres unless explicitly tagged and produce distinct rules across `Gym` vs `Hype`.
3. `LibraryIndexer` tests verify `.opus` / Vorbis `TRACKNUMBER` parsing (including `"03/12"` format) populates `trackNumber` accurately.
4. `pnpm check` passes cleanly.
