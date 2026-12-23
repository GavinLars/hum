# Ticket 068: iPhone Core Navigation, Home / `hum` DJ, Library, Search & Playlists

- **Packages**: `apps/ios` (`HumApp`, `HumKit`)
- **Door Type**: Two-way door (SwiftUI iPhone UI screens consuming `HumAPIClient` and `HumAudioEngine`) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Build the daily-driver iPhone Air SwiftUI experience across 4 clean tabs (**Home / `hum` DJ**, **Library & Search**, **Playlists & Vibes**, and **Offline & Settings**) with a persistent Mini-Player bar, smooth artwork caching, and full parity for personal listening workflows.

## Scope

1. **4-Tab Navigation & Persistent Mini-Player (`HumApp`)**:
   - Native SwiftUI `TabView` with a sleek persistent **Mini-Player** docked above the tab bar (artwork, title/artist, play/pause, next track, and tap-to-expand Now Playing sheet).
   - Disk + memory `ArtworkCache` loading square artwork efficiently with zero UI jank while scrolling 2,700+ track libraries.

2. **Tab 1 — Home & `hum` DJ**:
   - Prominent **"Start `hum` DJ"** hero card showing active chapter title, reason banner, and 1-tap **"Switch Vibe / Next Set"** pivot button when a `DjSession` is active.
   - **Continue Listening** row, **Quick Vibes** (`car`, `hype`, `chill`, `focus`, `gym`, `late-night`, `flight`) cards, and **Recently Added** / **Heavy Rotation** shelves from `GET /api/home`.

3. **Tab 2 — Library & Universal Search**:
   - Native `.searchable` Universal Search (`GET /api/search`) returning `Track`s, Artists, Albums, and `Playlist`s.
   - Browse sections for **Liked Tracks**, **Artists** (with Artist Top Tracks + albums + all tracks), **Albums** (canonical `(discNumber, trackNumber)` order), and cursor-paginated **All Tracks** (`LazyVStack` with infinite scroll — never loading all tracks at once).
   - Tap-anywhere-to-play track rows with `•••` context menu (Play Next, Add to Queue, Like/Dislike, Start Radio, Add to Playlist, Go to Artist/Album) and clean `E` badge for explicit tracks.

4. **Tab 3 — Playlists & Vibes**:
   - **Manual `Playlist`s** (create, rename, add/remove tracks), **`SmartPlaylist`s**, and **`Vibe`s** with 1-tap Play, Shuffle, and **Smart Flow (`FlowOrder`)** playback.

5. **Tab 4 — Offline & Settings (Offline view wired in Ticket 070)**:
   - Account card (signed-in username/display name, Server URL, Sign Out).
   - **`AudioQualityTier`** picker (Streaming quality: `High 256k AAC`, `Direct / Lossless`, `Compact 128k AAC`; Offline download quality: `High 256k AAC` vs `Compact 128k AAC`).
   - **`FamilyMode`** and **Hide Live Recordings** toggles synced immediately with `PATCH /api/settings` (and reactively pruning the active queue when `FamilyMode` is enabled).

## Acceptance Criteria

1. All 4 tabs render cleanly on iPhone Air (light/dark adaptive dark-first theme, proper Dynamic Island / home indicator safe areas, `>= 44pt` touch targets, zero internal engineering jargon).
2. `hum` DJ starts in 1 tap, displays the chapter reason banner, and pivots chapters cleanly via "Switch Vibe / Next Set".
3. Library track lists use cursor pagination and smooth artwork caching; toggling `FamilyMode` or `Hide Live Recordings` updates the server and immediately reflects across views and the active queue.
4. Swift unit tests cover view-model state transitions (pagination, search debouncing, DJ pivot state, and `FamilyMode` reactive filtering).
