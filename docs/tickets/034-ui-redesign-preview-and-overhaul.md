# Ticket 034: UI Overhaul — 3-Style Interactive Preview & Safely Revertible `feat/ui-redesign`

- **Packages**: `apps/web`
- **Door Type**: Two-way door (isolated git branch) | **Blast Radius**: High (visual/layout)
- **Recommended Model**: Gemini 4 Neon (Medium)

## Prerequisites

- Tickets `026`–`033` are merged and green on `main` (so DB migrations, iOS playback stability, Manual Playlists, Vibes, Expanded Desktop Player, and Lyrics upgrades are permanently safe on `main`).

## Scope

### Phase A: Interactive 3-Style Preview (Before Touching `apps/web`)
- Build an interactive side-by-side preview (standalone HTML/CSS prototype or preview route) showcasing **all 3 visual directions** for **both Desktop and iPhone PWA** views (Library/Albums, Playlists+Vibes, and Now Playing):
  1. **Apple Music Direction**: Airy dark/translucent frosted glass chrome, large crisp album artwork, clean editorial typography, subtle vibrant color wash.
  2. **Spotify Direction**: Deep charcoal surfaces, high-density scannable lists, quick-access 2-column home grid, punchy dynamic accent colors.
  3. **Hybrid Direction**: Apple Music's clean typography, frosted Now Playing, and generous album art paired with Spotify's fast quick-access hub and effortless playlist/vibe density.
- Present all 3 previews to Gavin to pick the winner (or request tweaks) before writing production CSS/JSX.

### Phase B: Safely Revertible Implementation on `feat/ui-redesign`
1. **Safety Tag & Branch**:
   - Tag the stable pre-redesign commit on `main`: `git tag v5-pre-redesign`
   - Create isolated branch: `git checkout -b feat/ui-redesign`
2. **Implement Chosen Direction (iPhone + Desktop Together)**:
   - Upgrade design tokens, typography, spacing, sidebar/tab-bar chrome, cards, track rows, unified Playlists+Vibes layout, Desktop Expanded Now Playing, and Mobile Now Playing to match the approved preview.
   - Preserve **100% of iOS PWA guardrails** (`viewport-fit=cover`, `env(safe-area-inset-top)`, `16px` mobile inputs, eager offline shell, zero AudioContext on iOS, Lock Screen controls/square art).
   - Keep every file <= 700 lines and every JS chunk <= 500 kB.
3. **Verify & Decide**:
   - Deploy `feat/ui-redesign` locally (`pnpm build:web` + `manage-hum-service.ps1 -Action restart`) for Gavin to test on PC and iPhone.
   - If loved → merge `feat/ui-redesign` into `main`.
   - If not → `git checkout main && pnpm build:web && powershell -ExecutionPolicy Bypass -File scripts/windows/manage-hum-service.ps1 -Action restart` restores `v5-pre-redesign` in seconds.

## Acceptance Criteria

1. Gavin approves one of the 3 interactive previews (Apple Music / Spotify / Hybrid) before Phase B begins.
2. `v5-pre-redesign` tag exists on `main` and all redesign commits live strictly on `feat/ui-redesign`.
3. Desktop & iPhone screenshots verify all primary views (Albums, Playlists + Vibes, Expanded Now Playing, Mobile Now Playing, Offline tab) with zero safe-area or zoom regressions.
4. `pnpm check` passes cleanly.
