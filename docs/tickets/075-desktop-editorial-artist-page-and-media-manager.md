# Ticket 075: Desktop Web Editorial Artist Page & Admin Artist Media Manager

- **Packages**: `apps/web`, `apps/server` (contract test)
- **Door Type**: Two-way door (Desktop Web UI consuming Ticket 074's `ArtistMedia` API) | **Blast Radius**: Low
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Bring the new **`ArtistMedia`** (real portraits, full-bleed hero banners, looping muted hero videos, concise bios, Albums vs. Singles & EPs split, and circular **`SimilarArtist`** carousels) to the **Desktop Web** Artist page, and add a lazy-loaded Admin **Artist Media** manager in Settings so Gavin can enrich his ~115 artists in 1 click or override any artist's hero/video/bio.

## Scope

1. **Typed API Client (`apps/web`)**:
   - Add `getArtistMedia`, `enrichArtistMedia`, and `updateArtistMediaOverride` methods to `HumApiClient` and exercise 100% of them in `apps/server/src/web-client-contract.test.ts`.
2. **Editorial Desktop `ArtistDetailView` (`apps/web`)**:
   - Full-bleed Artist Hero header displaying the muted looping `<video autoplay loop muted playsinline>` when `heroVideo` exists, or high-res hero backdrop with subtle ambient color wash (`accentHex`), artist title/wordmark, Play / Start Radio / Bio (`i`) actions, and **Latest Release** highlight card.
   - Split discography cleanly into **Albums** and **Singles & EPs** (plus existing **Top Tracks** section).
   - Add **Similar Artists** horizontal circular real-portrait carousel navigating straight to each owned artist's page.
   - Surface real artist portraits in `Artists` browse grids too (falling back cleanly to album artwork when no portrait is cached yet).
3. **Admin Artist Media Manager (`apps/web`)**:
   - Strictly `React.lazy(...)` panel inside Settings (Admin-only, keeping eager `index-*.js` well below `500 kB`):
     - 1-click **"Enrich Artist Media"** button with live progress/counts (enriched / remaining).
     - Per-artist override controls (edit bio, upload custom portrait / hero image / muted looping `.mp4` hero video).

## Acceptance Criteria

1. Desktop Artist pages render real artist portraits, wide hero banners (or looping muted hero video), bio modal, Latest Release card, Albums vs. Singles & EPs split, and clickable circular Similar Artists.
2. Admin can enrich all ~115 artists from Settings and override any artist's visuals/bio; `'member'` accounts cannot see or call admin enrichment controls.
3. `pnpm check` (including `web-client-contract.test.ts`, `bundle:check`, and `arch:check`) passes 100% cleanly.
