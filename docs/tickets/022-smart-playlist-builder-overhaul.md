# Ticket 022: Smart Playlist Builder Overhaul (Pickers, Decades & Starter Templates)

- **Packages**: `apps/server`, `apps/web`
- **Door Type**: Two-way door | **Blast Radius**: Medium

## Scope

Overhaul `SmartPlaylistBuilder` so creating Smart Playlists feels effortless and intuitive on both PC and iPhone:

1. **Library Facet Endpoints (`apps/server`)**:
   - Add `GET /api/genres` returning distinct genres in the library with track counts (so the Genre dropdown is pre-populated from real data + merged with common standard genres).
   - Reuse `GET /api/artists` (primary artists from Ticket 021) and `GET /api/tags` to power instant dropdown/chip pickers.

2. **Pre-Populated Pickers & Decade Pills (`apps/web`)**:
   - **Genre**: Pre-populated dropdown/chip selector (no more blank free-text box!) with an option to add a custom genre if needed.
   - **Artist**: Searchable dropdown populated from your library's primary artists.
   - **Tag**: Tap-to-toggle chip picker of existing tags.
   - **Year / Decade**: One-tap Decade presets (`70s`, `80s`, `90s`, `2000s`, `2010s`, `2020s`) that automatically fill `year >= 1980 AND year <= 1989` (or custom year comparison).

3. **Cleaner Rule Hierarchy & Starter Templates (`apps/web`)**:
   - Front-and-center primary fields: **Preference** (`Liked`, `Not Disliked`, `Disliked`), **Artist**, **Genre**, **Tag**, **Year / Decade**, **Play Count**.
   - Group less-common fields (**Title**, **Album**, **Duration**, **Date Added**) under an **"Advanced"** optgroup so the default picker stays uncluttered.
   - Add one-tap **Starter Templates** at the top of the builder (*Liked Songs*, *Most Played*, *2010s Mix*, *2020s Mix*, *Unheard Gems*, *Artist Mix*) so creating a playlist takes 2 taps.

## Acceptance Criteria

1. Server test verifies `GET /api/genres` returns distinct genres with counts.
2. SmartPlaylistBuilder uses pre-populated pickers for Genre, Artist, Tag, and Decade presets while still producing valid `RuleGroup` payloads accepted by `@hum/playlist-engine`.
3. Browser verification (desktop & mobile screenshots) shows templates, pickers, and live track-count preview working cleanly.
4. `pnpm check` passes cleanly.
