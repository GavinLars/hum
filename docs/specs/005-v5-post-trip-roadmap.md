# Spec 005: `hum` v5 — Post-Trip Roadmap (Playback Stability, Manual & Vibe Playlists, Revertible UI Overhaul)

- **Status**: Draft (ready for `grill-with-docs` in a fresh planning chat)
- **Last Completed Ticket**: Ticket 025 (`a3dbe54`)

## Priority Items to Grill & Ticket Next

### 1. Fix Random Playback Stops on iPhone / Airplane Mode (High Priority Bug)
- **Symptom**: On a flight (offline / Airplane Mode), playback randomly stopped both while asleep (screen locked) and while awake—requiring manual restart.
- **Suspected Causes to Investigate**:
  - Async `Blob` URL creation (`resolveOfflineAudioUrl` / `URL.createObjectURL`) during `ended` → next-track transition while backgrounded on iOS (which can miss iOS's background audio continuity window—serving directly from the Service Worker cached stream URL avoids async Blob swaps!).
  - Missing recovery on `stalled` / `waiting` / `error` events during offline transitions, or `OfflineBundle` cache misses silently halting the queue instead of advancing.
  - Lock-screen / background `ended` event timing on iOS Safari PWA.

### 2. Normal Manual Playlists (`Playlist`)
- Let the user create standard playlists and manually add/remove/reorder any songs from TrackList, Album Detail, Artist Detail, or Now Playing ("Add to Playlist")—plus one-tap **Download for Offline**—without touching Smart Playlist rules.

### 3. Vibe / Scenario Playlists
- Replace/augment rule-thinking with effortless **Vibe / Scenario** playlists (e.g., **Car**, **Plane / Flight**, **Focus**, **Gym**, **Late Night**, **Chill**, **Hype**) so the user can pick a mood or situation and get a tailored playlist immediately (backed by simple vibe tags, genres, decades, and likes/dislikes).

### 4. Apple Music / Spotify / YouTube Music-Tier UI Overhaul (100% Safely Revertible)
- **Safety Plan**: Tag current `main` (e.g., `git tag v4-ui-stable`) and develop the redesign on a dedicated branch (`git checkout -b feat/ui-redesign`).
- If Gavin loves it → merge to `main`. If not → `git checkout main && pnpm build:web && manage-hum-service.ps1 -Action restart` restores the previous UI in seconds.

### 5. Housekeeping Backlog
- **Batch Retro** across Tickets `019`–`025` (ratcheting any new patterns into `pnpm check`).
- **MusicBrainz Retry Pass** for the ~87 albums that were rate-limited/missed during the first enrichment run (adding exponential backoff + cleaner title normalization).
- **Future Idea**: Explicit / Clean "Family Mode" toggle.
