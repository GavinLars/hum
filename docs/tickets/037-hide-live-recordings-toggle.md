# Ticket 037: Global "Hide Live Recordings" Toggle (With `liked` Track Override)

- **Packages**: `packages/domain`, `packages/db`, `packages/playlist-engine`, `apps/server`, `apps/web`
- **Door Type**: Two-way door (non-destructive filter; never touches audio files on disk) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (Medium)

## Scope

Allow hiding live concert recordings across the library by default while **always keeping `liked` live tracks visible and playable** (e.g., Olivia Rodrigo's *Cigarette Smoke Live*):

1. **Canonical Live-Recording Detector (`packages/domain`)**:
   - Export a pure helper `isLiveRecordingTrack({ title, album })` (and SQLite-compatible matching rules or persisted boolean/computed filter) that accurately detects live recordings without false positives on studio words like *"Alive"*, *"Live Forever"*, or *"Livin' on a Prayer"*:
     - Matches parenthetical/bracketed tags: `(Live...)`, `[Live...]`, `- Live`, `Live at ...`, `Live from ...`, `Live in ...`, `Live on ...`, `MTV Unplugged`, `Tiny Desk`, `BBC Live`, `Live Session`, `Live Version`, `Live Acoustic` (case-insensitive word/delimiter boundaries).
   - **Liked Override Rule**: A track is hidden when `hideLiveRecordings === true` **AND** `isLiveRecording` is true **AND** `preference !== "liked"`. (If a user likes a live track, it is never hidden!)

2. **Server & Query Filtering (`packages/db`, `packages/playlist-engine`, `apps/server`)**:
   - Persist the user's `hideLiveRecordings` boolean preference (e.g., in SQLite `app_settings` / preferences table or query parameter propagated from a persisted setting) with `GET`/`PATCH` support so Desktop and iPhone stay in sync automatically.
   - When `hideLiveRecordings` is enabled, apply the filter consistently across:
     - Track list (`GET /api/tracks`)
     - Albums & Artists browse views (`GET /api/albums`, `GET /api/artists` — hiding albums whose tracks are all hidden live recordings, while keeping albums with studio or `liked` tracks)
     - `SmartPlaylist` & `Vibe` evaluations (`packages/playlist-engine`)
   - Manual `Playlist`s always keep tracks the user explicitly added.

3. **UI Toggle & Quick Review (`apps/web`)**:
   - Add a clean **"Hide Live Recordings"** toggle in the Library/Settings area (with a subtle count badge, e.g., `Hiding 142 live tracks · Liked live tracks always stay visible`).
   - Add a **"Review Hidden Live Tracks"** modal/drawer showing matched live tracks with a 1-tap **Like (Keep)** button so Gavin can effortlessly spot and keep any exceptions like *Cigarette Smoke Live*.

## Acceptance Criteria

1. Unit tests in `packages/domain` cover true positives (`(Live)`, `[Live at Red Rocks]`, `- Live Version`, `MTV Unplugged`, `Live from ...`) AND false-positive guards (`Alive`, `Live Forever`, `Stayin' Alive`, `Livin' on a Prayer`, `Delivery`).
2. Repository & `PlaylistEngine` tests verify live tracks are filtered out when `hideLiveRecordings` is on, **except** when `preference === "liked"`.
3. Browser verification confirms toggling **Hide Live Recordings** hides live tracks across Library/Albums/Smart Playlists/Vibes while keeping `liked` live tracks visible.
4. `pnpm check` passes cleanly.
