# Ticket 030: 7 Built-In Vibes (in Smart Playlists) & Multi-Vibe Tagging

- **Packages**: `packages/domain`, `apps/web`
- **Door Type**: Two-way door | **Blast Radius**: Small–Medium
- **Recommended Model**: Gemini 4 Neon (Medium)

## Scope

Wrap effortless **Vibe / Scenario** playlists directly inside the **Smart Playlists** section, with full support for assigning **multiple vibes to a single `Track`**:

1. **Canonical 7 Vibes (`packages/domain`)**:
   - Define the exact 7 starter `Vibe` definitions in `@hum/domain` (do NOT add extra vibes without explicit user approval):
     1. **Car** (`car`)
     2. **Flight** (`flight`)
     3. **Focus** (`focus`)
     4. **Gym** (`gym`)
     5. **Late Night** (`late-night`)
     6. **Chill** (`chill`)
     7. **Hype** (`hype`)
   - Each `Vibe` defines: `id`, `label`, `tagName` (canonical lowercase `Tag`), curated gradient cover style + icon, short subtitle, and a default `RuleGroup` + `SortOrder` that matches:
     - `tag includes <vibeTag>` **OR** smart fallback rules (matching curated genres / liked / duration / play-count heuristics) while excluding `disliked` tracks—so every Vibe is immediately playable on day 1 and becomes increasingly tailored as tracks are tagged.

2. **Vibes Surfaced Inside Smart Playlists (`apps/web`)**:
   - Inside the **Smart Playlists** section of the Playlists tab, render a dedicated **Vibes** card strip (styled with each Vibe's curated gradient cover + icon).
   - Tapping a Vibe card immediately opens/plays that Vibe's live matching `Track`s (evaluated through the existing `SmartPlaylist` preview/evaluation endpoint—no duplicate backend engine needed), with one-tap **Play**, **Shuffle**, **Download for Offline** (reusing `OfflineBundle`), **Save as Playlist** (manual snapshot), or **Customize as Smart Playlist** (opens prefilled in `SmartPlaylistBuilder`).

3. **Fast Multi-Vibe Track Picker (`apps/web`)**:
   - Because a `Track` can belong to multiple `Vibe`s simultaneously (e.g., `Car` + `Gym` + `Hype`), add a compact multi-select **Vibes** pill popover/row in:
     - **Now Playing** (desktop & mobile)
     - **Track Metadata Drawer** (and optional quick action on Track rows)
   - Toggling a Vibe pill immediately adds/removes the corresponding canonical `Tag` on that `Track` via the existing tags API.

## Acceptance Criteria

1. Pure domain unit tests verify all 7 `Vibe` definitions compile to valid `RuleGroup` ASTs that exclude `disliked` tracks and match tracks carrying multiple vibe `Tag`s.
2. Browser verification (desktop & mobile screenshots) shows the 7 Vibes wrapped inside the Smart Playlists section, tagging one track with multiple vibes (e.g. `Car` + `Hype`), and seeing that track appear in both Vibes immediately.
3. `pnpm check` passes cleanly.
