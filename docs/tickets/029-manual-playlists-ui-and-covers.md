# Ticket 029: Manual Playlists UI, Cover Picker & Offline Download

- **Packages**: `apps/web`
- **Door Type**: Two-way door | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (Medium)

## Scope

Surface manual `Playlist`s alongside `SmartPlaylist`s under a single unified **Playlists** tab with clear Manual vs. Smart distinction, effortless adding/reordering, great-looking covers, and one-tap offline downloads:

1. **Unified Playlists Tab (`apps/web/src/components/`)**:
   - Under the existing **Playlists** tab, show two clearly distinguished sections/segments:
     - **My Playlists** (Manual `Playlist`s — badge/icon indicating manual, `+ New Playlist` button)
     - **Smart Playlists** (dynamic `SmartPlaylist`s — badge/icon indicating smart/dynamic; Vibes will live here in Ticket 030)
   - Clicking a manual `Playlist` opens its detail view: cover art, title, optional description, track count/duration, **Play**, **Shuffle**, **Download for Offline** (reusing `OfflineBundle` with `playlist:<id>`), **Edit / Cover**, and **Delete**.

2. **Playlist Cover Renderer & Picker**:
   - Render a crisp **2×2 artwork mosaic** by default from the first 4 distinct album covers (gracefully falling back to 1 full cover or a clean default gradient if fewer than 4).
   - Include a lightweight **Cover Picker** inside Create/Edit Playlist:
     - **Auto Mosaic** (default)
     - **Curated Gradients** (the 8 preset gradients with clean icon/monogram typography)
     - **Custom Image** upload (if enabled in Ticket 028)

3. **Add to Playlist, Reorder & "Save as Playlist"**:
   - Add an **"Add to Playlist"** action on track rows (TrackList, Album Detail, Artist Detail) and inside **Now Playing** (desktop & mobile) that opens a fast picker modal/sheet with "+ Create new playlist" inline and subtle feedback when a track is already in the playlist (no duplicates).
   - Support **drag-to-reorder** (plus up/down or remove controls on mobile) inside manual `Playlist` detail view, persisting order via `PUT /api/playlists/:id/tracks/order`.
   - Add a one-click **"Save as Playlist"** button on any `SmartPlaylist` detail view and on the **Queue Panel** to snapshot its tracks into a new editable manual `Playlist`.

4. **Offline Bundle Integration (`apps/web/src/offline/`)**:
   - Allow downloading any manual `Playlist` as an `OfflineBundle` (`mobile-compact` default on iPhone/mobile), displaying it in the Offline tab with Play Offline, size, and Remove.

## Acceptance Criteria

1. Unit tests verify manual playlist `OfflineBundle` download/list/delete and duplicate-add UI state handling.
2. Browser verification (desktop & mobile screenshots) shows unified Playlists tab (Manual vs. Smart), creating a playlist, choosing a cover (mosaic & gradient), adding tracks without duplicates, reordering tracks, saving a Smart Playlist/Queue as a manual Playlist, and triggering Offline download.
3. `pnpm check` passes cleanly.
