# Ticket 025: Clean Pill-Filter Smart Playlist Redesign

- **Packages**: `apps/web`
- **Door Type**: Two-way door | **Blast Radius**: Medium

## Scope

Replace the clunky nested-rule-tree form in `SmartPlaylistBuilder` with a clean, Apple-simple **visual pill-filter experience** (while keeping full compatibility with the existing `@hum/playlist-engine` `RuleGroup` backend!):

1. **Simple Mode (Default)**:
   - Clean, scannable sections with tap-to-toggle pills (zero raw text boxes or confusing operator dropdowns):
     - **Name** + quick **Starter Presets** (*Liked Songs*, *80s/90s/2000s/2010s/2020s*, *Most Played*, *Unheard Gems*)
     - **Favorites toggle**: `All (excl. Disliked)` | `Liked Only`
     - **Decades**: multi-select pill row (`70s`, `80s`, `90s`, `2000s`, `2010s`, `2020s`)
     - **Genres**: multi-select pill row populated from `GET /api/genres` (hiding generic `"Music"` when real genres exist)
     - **Artists**: clean searchable multi-select artist picker (showing selected artists as removable chips)
     - **Tags**: multi-select pill row from `GET /api/tags`
     - **Order & Size**: simple Sort selector (`Shuffle`, `Most Played`, `Recently Added`, `Newest Release`, `Artist`) + optional track limit pills (`All`, `25`, `50`, `100`, `200`)
   - Compiles cleanly to a valid `RuleGroup` under the hood and shows an instant **live track count + preview of matching songs** as you tap pills!

2. **Advanced Mode (Optional Toggle)**:
   - Keep an optional **"Advanced Rules"** toggle for power users who want custom nested `AND`/`OR` rules or `Play Count` / `Duration` predicates—out of sight by default.

3. **Mobile Ergonomics**:
   - Ensure full-screen mobile builder has `env(safe-area-inset-top)` padding, a sticky top header with **Cancel** and **Save**, and large touch targets.

## Acceptance Criteria

1. Pure helper tests verify round-tripping Simple Mode pill selections ↔ canonical `RuleGroup` AST (including multi-decade `OR` groups, multi-artist `OR` groups, and `Liked Only`).
2. Browser verification (desktop & mobile screenshots) shows creating, editing, and previewing a playlist in < 10 seconds with zero broken controls.
3. `pnpm check` passes cleanly.
