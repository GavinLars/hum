# Ticket 044: Universal Search (`Ctrl+K`) & Unified Settings (Desktop + Mobile)

- **Packages**: `packages/domain`, `packages/db`, `apps/server`, `apps/web`
- **Door Type**: Two-way door (new search endpoint + consolidated Settings view) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Eliminate tab-locked search dead ends with a fast Universal Search across the entire library, and unify scattered admin/playback controls into a dedicated `Settings` destination reachable on both Desktop and Mobile.

## Scope

1. **Universal Search API & UI (`GET /api/search?q=...`)**:
   - Single server endpoint returning grouped matches across:
     - **Top Result** (best exact/prefix match across Track/Album/Artist/Playlist)
     - **Tracks** (title, artist, album)
     - **Albums**
     - **Artists**
     - **Playlists**, **SmartPlaylists**, & **Vibes**
   - Tolerate punctuation/diacritics/leading `"The "` and case differences cleanly in parameterized SQL.
   - Desktop `Ctrl+K` / `Cmd+K` global shortcut + dedicated Search trigger on Mobile (fixing the duplicate `×` clear button and search-state leaking across navigation).
   - Store recent searches locally (`localStorage`, clearable) and provide immediate `Play`, `Play Next`, and `Add to Queue` actions on results.

2. **Unified `Settings` View (Desktop + Mobile)**:
   - Add a `Settings` destination accessible from the Desktop sidebar and a clean header gear button on Mobile (keeping the 4-tab mobile bottom bar uncluttered).
   - Consolidate into clear consumer-friendly sections (zero internal dev jargon—`arch:check` enforced):
     - **Playback & Audio**: Output Profile / EQ defaults, Auto-EQ, Loudness Normalization (`-11 LUFS`), and placeholder slot for `FamilyMode`.
     - **Library & Filtering**: `Hide Live Recordings` toggle + `Review Hidden Live Tracks`, Library Folders & Rescan, Metadata Enrichment (MusicBrainz), `Disliked` tracks review, and `Tags` management (giving Mobile full access to features previously Desktop-only).
     - **Offline & Storage**: Default mobile download quality (`Compact AAC`) and link to Offline storage management.
     - **Diagnostics** (collapsed disclosure): Playback Debug Log + connection status.
   - Rename Desktop sidebar `All Tracks` label to `Library` so navigation hierarchy matches what it opens.

## Acceptance Criteria

1. `GET /api/search` returns grouped results across Tracks, Albums, Artists, Playlists, SmartPlaylists, and Vibes; covered by `web-client-contract.test.ts` and parameterized-SQL adversarial tests.
2. Searching `"redbone"` or `"drop dead legs"` from any screen immediately surfaces matching Tracks, Albums, and Artists with zero dead-end empty states and zero leaked filters when navigating away.
3. Both Desktop (`1440×900`) and Mobile (`390×844`) can reach `Settings` (including Library Folders, Hide Live, Disliked, and Tags) with clean safe-area padding and `>= 44px` touch targets.
4. `pnpm check` passes cleanly.
