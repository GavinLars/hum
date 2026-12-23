# Ticket 056: Auto-Assigned `Vibe` Tags with Manual Override Protection

- **Packages**: `packages/domain`, `packages/db`, `packages/playlist-engine`, `apps/server`, `apps/web`
- **Door Type**: Two-way door (auto-tagging classifier + override persistence + Settings UI) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Automatically classify and tag tracks across all 7 canonical **`Vibe`**s (`car`, `flight`, `focus`, `gym`, `late-night`, `chill`, `hype`) using `AudioFeatures`, `TrackAudioAnalysis`, and metadata—eliminating manual per-track Vibe tagging while permanently honoring any manual additions or removals.

## Scope

1. **Vibe Classifier (`packages/domain`)**:
   - Implement a pure, deterministic multi-label `classifyTrackVibes(track, analysis)` returning scored `Vibe` assignments (`car`, `flight`, `focus`, `gym`, `late-night`, `chill`, `hype`) with confidence thresholds:
     - E.g. `gym` / `hype`: high BPM + high energy + punchy loudness/genres (`hip-hop`, `edm`, `rock`, `workout`, etc.)
     - `chill` / `late-night`: lower energy/BPM, mellow/ambient/R&B/indie/lo-fi cues
     - `focus`: instrumental/low-vocal-density/ambient/classical/electronic/steady mid-tempo
     - `car` / `flight`: cruising mid-to-high energy singalong/driving tracks (`car`) vs. cohesive atmospheric/long-form/relaxing tracks (`flight`).
   - Support multi-vibe membership (a track can naturally belong to both `car` and `hype`, or `chill` and `late-night`).

2. **Provenance & Manual Override Protection (`packages/db`)**:
   - Add migration tracking auto vs. manual Vibe tags and explicit user suppressions (`track_vibe_overrides`: `(track_id, vibe_slug, state CHECK ('pinned' | 'suppressed'), updated_at)` + `source` on `track_tags` or dedicated auto-tag tracking) with full `schema-parity.test.ts` coverage.
   - Invariants:
     - When a user manually **removes** a `Vibe` tag from a `Track`, record `'suppressed'` so future Auto-Vibe runs NEVER re-add it.
     - When a user manually **adds** a `Vibe` tag, record `'pinned'` so Auto-Vibe re-runs never remove it.
     - Re-running Auto-Vibes (e.g., after running the Ticket `055` Python DSP analyzer) cleanly refreshes only `'auto'` tags.

3. **Server Endpoints & Auto-Tagging Hook (`apps/server`)**:
   - `POST /api/vibes/auto-tag` (supports `{ dryRun?: boolean, onlyUntagged?: boolean }`, returns per-vibe counts and sample assignments).
   - `GET /api/vibes/auto-tag/status` (coverage stats: tagged vs. untagged tracks, auto vs. manual breakdown).
   - Auto-run heuristic Vibe tagging on newly indexed/uploaded tracks so new music lands in Vibes automatically.
   - Full `web-client-contract.test.ts` coverage.

4. **UI (`apps/web`)**:
   - Add an **Auto-Tag Library Vibes** card in `Settings` showing coverage per Vibe and a 1-click **Auto-Tag Now** button (with result summary).
   - In the track Vibe picker (`Assign Vibes`), display a subtle `Auto` indicator on auto-assigned Vibes so Gavin can see what was inferred and toggle any off permanently.

## Acceptance Criteria

1. Pure classifier tests verify realistic multi-vibe assignments across distinct acoustic/genre profiles (`gym`, `chill`, `focus`, `late-night`, `car`, `flight`, `hype`).
2. DB boundary tests verify manual-removal suppression and manual-add pinning survive repeated `POST /api/vibes/auto-tag` runs.
3. `schema-parity.test.ts` and `web-client-contract.test.ts` pass.
4. `pnpm check` passes cleanly.
