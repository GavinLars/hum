# Ticket 042: P0 Bugs — Album Track Order, Recap Math, Duplicate `Unheard Gems` & Offline First-Load

- **Packages**: `packages/db`, `packages/library-indexer`, `packages/playlist-engine`, `apps/server`, `apps/web`
- **Door Type**: Two-way door (bug fixes + idempotent DB cleanup migration) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Fix the four highest-priority data and playback correctness bugs unanimously caught in the 3-AI live app audit.

## Scope

1. **Canonical Album Track Order (Desktop & Mobile)**:
   - Audit why albums (`1989`, `Currents`, `"Awaken, My Love!"`, `1984`) still display and queue tracks A–Z instead of `(discNumber, trackNumber)`:
     - Fix the Album detail query & Album Play/Queue action to sort deterministically by `COALESCE(disc_number, 1) ASC, COALESCE(track_number, 999999) ASC, title ASC` by default (with alphabetical as an optional sort override).
     - Ensure existing `.opus` tracks in `hum.sqlite` that were indexed before Ticket 039's Vorbis `TRACKNUMBER` fix get their `track_number` / `disc_number` populated (either via a lightweight rescan/backfill trigger or metadata-refresh pass without mutating audio files).
     - Render clean multi-disc headers when an album has `> 1` disc.

2. **Recap Daily Average & Play Duration Accuracy**:
   - Fix Recap's daily average calculation so it accurately reflects the selected period (e.g., total listening time ÷ selected window days, or explicitly label `per active day` vs. `daily avg` with unambiguous math).
   - Investigate why single-day totals can inflate (e.g., Dec 20 `16h 18m` in live DB): ensure `PlayEvent` duration tracking strictly counts active unpaused playback elapsed time (never wall-clock time across pauses, background tab sleep, or seeks) and clamp single-play `listenedSeconds` cleanly to track duration + reasonable repeat bounds.

3. **Deduplicate `Unheard Gems` & Fix Sidebar Active Highlight**:
   - Add an idempotent SQLite cleanup migration (or seed-dedup guard) that merges/removes duplicate `Unheard Gems` smart playlists while keeping the canonical one intact.
   - Fix sidebar active-item highlighting so only the current active destination is highlighted (never leaving Recap lit while on Offline Bundles or lighting two smart playlists at once).

4. **Offline First-Load Readiness (No Blank Screen on First Offline Reload)**:
   - Verify the Service Worker pre-caches the app shell (`index.html`, eager JS/CSS bundles, manifest) and reaches `activated` + shell-ready state before `OfflineBundle` downloads report ready.
   - Add a Vitest / SW cache-readiness test covering first-load offline navigation fallback so disconnecting and reloading immediately renders `OfflineLocalShell` instead of a blank page.

## Acceptance Criteria

1. Opening any multi-track album (`1989`, `Currents`, `1984`, etc.) displays and queues tracks in canonical `(discNumber, trackNumber)` order; Vitest covers album sort order + missing-track-number fallback.
2. Recap Vitest suite verifies daily average math matches the selected range and `PlayEvent` recording ignores paused/background elapsed time.
3. Only one `Unheard Gems` smart playlist exists on both fresh and upgraded DBs (`schema-parity.test.ts`), and sidebar active highlight tracks exactly one active view.
4. Disconnecting network immediately after downloading an `OfflineBundle` and reloading renders the offline player shell cleanly with zero blank screen.
5. `pnpm check` passes cleanly.
