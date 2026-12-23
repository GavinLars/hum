# Ticket 054: Non-Destructive Metadata Cleanup Tools (`MetadataCleanupPlan` & Undo)

- **Packages**: `packages/domain`, `packages/db`, `apps/server`, `apps/web`
- **Door Type**: Two-way door (SQLite-only metadata cleanup UI & transactional undo) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Give Gavin a safe, previewable **Metadata Cleanup** workspace in SQLite (strictly non-destructive per ADR 002) to fix duplicate artist aliases, strip `"Artist - "` / `(Official Audio)` title clutter, and normalize inconsistent album release years—with 1-click batch undo.

## Scope

1. **Cleanup Analyzers & Domain Contracts (`packages/domain`, `packages/db`)**:
   - Define `MetadataCleanupPlanSchema`, `MetadataCleanupItemSchema`, and `MetadataCleanupBatchSchema` in `@hum/domain`.
   - Implement three deterministic, pure-logic analyzers over indexed SQLite `TrackMetadata`:
     1. **Artist Alias Merging**: Cluster likely duplicate artist names (case differences, leading `The ` variants like `The Black Eyed Peas` vs `Black Eyed Peas`, punctuation/whitespace variants) recommending the most common canonical spelling, plus support for a custom manual alias merge (`sourceArtist -> targetArtist`).
     2. **Title Prefix & Junk Stripping**: Detect tracks whose `title` starts with `"<artist> - "` (or `"<albumArtist> - "`) or ends with common rip clutter (`(Official Audio)`, `(Official Video)`, `[Official Music Video]`, `[Lyrics]`, `(Audio)`, `(HD)`, `(Remastered YYYY)`), proposing a clean title without mutating legitimate parentheticals (e.g., `(feat. ...)`, `(Live)`, `(Acoustic)`, `(Remix)`).
     3. **Release-Year Normalization**: Detect albums where some tracks are missing `year` while sibling tracks have a consensus year, or where a track's year is an obvious single-track outlier within an album.
   - Add a lightweight `metadata_cleanup_batches` table (migration + Drizzle 1:1 parity in `schema-parity.test.ts`) storing applied batch snapshots (`id`, `summary`, `before_json`, `applied_at`) so **Undo Last Batch** restores exact prior `TrackMetadata` transactionally.

2. **Server Endpoints (`apps/server`)**:
   - `GET /api/metadata-cleanup/plan` — computes current `MetadataCleanupPlan` grouped by category (`artistAliases`, `titleCleanup`, `yearNormalization`).
   - `POST /api/metadata-cleanup/apply` — applies selected item IDs (or custom artist merge) in a single SQLite transaction and records an undoable batch snapshot.
   - `GET /api/metadata-cleanup/history` & `POST /api/metadata-cleanup/undo/:batchId` — lists recent batches and reverses a batch cleanly.
   - Full `web-client-contract.test.ts` coverage.

3. **Lazy-Loaded Metadata Cleanup UI (`apps/web`)**:
   - Lazy-loaded `MetadataCleanupView` / drawer reachable from `Settings` (keeping `index-*.js` well below `400 kB`).
   - Category tabs (`Artist Aliases`, `Title Clutter`, `Release Years`, `Custom Artist Merge`) with before/after diff rows, select-all / per-row checkboxes, dry-run change counter, **Apply Selected**, and **Undo** button for recent batches.

## Acceptance Criteria

1. Pure analyzer unit tests cover artist alias normalization, `"Artist - "` prefix stripping, junk-tag stripping, false-positive protection (`(feat. ...)`, `(Acoustic)`, `(Remix)`, `(Live)` untouched), and album release-year consensus.
2. DB integration tests verify transactional apply + exact round-trip Undo restoration, and `schema-parity.test.ts` passes for fresh and upgraded legacy DBs.
3. Original audio files on disk are never opened for writing (ADR 002).
4. `pnpm check` passes cleanly (`bundle:check` confirms Metadata Cleanup UI is code-split).
