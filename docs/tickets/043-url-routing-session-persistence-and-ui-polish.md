# Ticket 043: URL Routing, Session Persistence & Desktop/Mobile Layout Polish

- **Packages**: `apps/web`
- **Door Type**: Two-way door (client-side routing, `localStorage` session persistence, UI polish) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Make `hum` feel like a real web app that survives reloads and browser navigation, and fix the unanimous Desktop (`1440×900`) and Mobile (`390×844`) layout/ergonomics bugs surfaced by the 3-AI audit.

## Scope

1. **Client-Side URL Routing & Back/Forward History**:
   - Sync active views and detail screens (`/` / `/library`, `/albums/:key`, `/artists/:name`, `/playlists`, `/playlists/:id`, `/smart-playlists/:id`, `/vibes/:id`, `/recap`, `/offline`, `/settings`) with the browser URL (`history.pushState` / `popstate` or hash routing compatible with Hono SPA fallback + Service Worker offline navigation).
   - Browser Back/Forward, bookmarks, and page reloads restore the exact view.

2. **Playback Session Persistence**:
   - Persist current `Track` ID, `PlaybackQueue`, current playback time (throttled), shuffle, and repeat mode in `localStorage` so refreshing the page restores the mini-player and paused resume position cleanly.
   - When nothing is queued, clicking Play gracefully starts playback (e.g., resuming last session or shuffling library) instead of remaining disabled.

3. **Desktop Layout & Interaction Polish (`1440×900`)**:
   - **Mini-player breathing room**: Move secondary actions (`Edit Metadata`, `Assign Vibes`, `Add to Playlist`) into a `⋯` menu so track titles/artists don't truncate to 3–4 chars and long EQ pills (`Over-Ear Headphones`) never collide with `Repeat`.
   - **Lyrics vs. Queue occlusion**: Ensure toggling the Lyrics side panel never hides or pushes `Playback Queue` actions (`Save as Playlist`, `Clear Queue`, row actions) off-screen.
   - **Expanded Now Playing**: Remove duplicate `[Lyrics] [Queue]` tab bars, add a solid backdrop during the open animation so the library doesn't bleed through, collapse the Lyrics column cleanly when a track has no lyrics (with a discreet `Find Lyrics` button), and disambiguate the lyric offset reset button (e.g., `Reset (+0.25s)` instead of two adjacent `+0.25s` buttons).
   - **EQ Panel**: Prevent layout shift when toggling master EQ on/off, stop silently enabling Auto-EQ/Loudness when toggling master EQ, and ensure the `Flat` profile displays `0.0 dB` totals when no override is active.
   - **Focus & Escape Stack**: Trap keyboard focus inside open dialogs (`New Playlist`, `Expanded Now Playing`) and make `Escape` dismiss only the topmost overlay/sheet (never closing nested sheets simultaneously).
   - **Artwork & Track Rows**: Hide the `OPUS` codec badge unless hovered or in metadata/audio info (fixing artist-column clipping), add subtle placeholder styling while lazy artwork loads, and remove redundant `Back` + `Cancel` buttons in `New Playlist` dialog.

4. **Mobile Layout & Interaction Polish (`390×844`)**:
   - Add a `Next` (`⏭`) button to the mobile mini-player (preserving `>= 44px` touch targets and keeping `Dislike` off the mini-player).
   - Fix inverted detail header hierarchy (hide top-level `Albums | Artists | Tracks` segmented control when drilled into an Album or Artist detail view).
   - Truncate long EQ preset names cleanly in the mobile EQ segmented tab and Expanded Now Playing bottom bar so buttons never clip or wrap onto two lines.
   - Pin `-0.25s` / `+0.25s` offset and `Fix Lyrics` controls cleanly inside the Mobile Lyrics tab, fix Mobile Recap subtitle truncation, and allow long Now Playing titles to wrap cleanly (up to 2 lines) instead of clipping mid-word.

## Acceptance Criteria

1. Browser Back/Forward and full page reloads preserve both the current view URL and the active `PlaybackQueue` + resume timestamp.
2. Desktop (`1440×900`) and Mobile (`390×844`) visual verification confirms zero overlap on mini-player EQ/`Repeat`, zero Lyrics-over-Queue occlusion, single-layer `Escape` dismissal, zero EQ panel shift, and clean mobile detail headers + mini-player Next.
3. All iOS WebKit guardrails (`index.html` viewport, safe-area padding, `>= 44px` touch targets) remain green.
4. `pnpm check` passes cleanly.
