# Ticket 041: Proactive Codebase Decomposition (`app.css` & 6 Near-Cap TS Files)

- **Packages**: `packages/domain`, `apps/web`, `scripts/`
- **Door Type**: Two-way door (pure structural refactor; zero behavioral or visual change) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Create clean headroom below `pnpm arch:check`'s line-count ceilings before v6 feature tickets land, eliminating the Batch Retro 003 debt (`app.css` at `8,153 / 8,200` and 6 TS files within 11 lines of the `700`-line ceiling).

## Scope

1. **Split `apps/web/src/styles/app.css` (`8,153` lines → modular domain CSS files)**:
   - Extract focused stylesheets under `apps/web/src/styles/` (each well under the `1,500`-line ceiling), e.g., `tokens.css`, `layout.css`, `library.css`, `player.css`, `expanded-player.css`, `playlists.css`, `overlays.css`, and `mobile.css`, imported in deterministic cascade order from `main.tsx` / `app.css`.
   - Lower the shrink-only ceiling for `app.css` in `scripts/check-architecture.mjs` to match the new slim entry file (or remove the legacy exception if `<= 1,500` lines).

2. **Split the 6 Near-Cap Non-Test TypeScript Files (`<= 550` lines each after split)**:
   - `apps/web/src/App.tsx` (`699 / 700`) — extract view-routing/shell helpers or state wiring into dedicated hooks/components.
   - `packages/domain/src/lyrics.ts` (`698 / 700`) — split LRC parsing/formatting from LRCLIB candidate scoring/word-timing interpolation while preserving exact public exports from `packages/domain/src/index.ts`.
   - `apps/web/src/api/client.ts` (`696 / 700`) — split domain route helpers (playlists, lyrics, settings, stats) while preserving the `HumApiClient` public contract (`web-client-contract.test.ts` stays 100% green).
   - `apps/web/src/offline/offline-manager.ts` (`692 / 700`) — extract storage/cache helpers or sync queue helpers.
   - `apps/web/src/components/LibraryFoldersView.tsx` (`690 / 700`) — extract sub-panels (enrichment/scan controls, root list).
   - `apps/web/src/player/use-audio-player.ts` (`689 / 700`) — extract pure playback-log/recovery helpers while strictly preserving iOS WebKit synchronous `ended` handoff and `MediaSession` invariants.

## Acceptance Criteria

1. Zero behavioral or visual regressions across Desktop (`1440×900`) and Mobile (`390×844`).
2. All 6 decomposed TS files sit comfortably under `550` lines, and no stylesheet exceeds `1,500` lines (shrink-only cap in `scripts/check-architecture.mjs` ratcheted down).
3. `pnpm check` passes cleanly on a clean working tree (including `arch:check`, `bundle:check`, `boot:check`, and `web-client-contract.test.ts`).
