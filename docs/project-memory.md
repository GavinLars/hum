# `hum` Project Memory & Handoff Context

> Permanent living memory for fresh planning/implementation sessions in `C:\Users\gavin\workspace\hum`.
> Read alongside [AGENTS.md](../AGENTS.md), [docs/glossary.md](glossary.md), and [coding-standards.md](../coding-standards.md).

## 1. Environment & Live Deployment Topology

- **Repo**: `C:\Users\gavin\workspace\hum` (pnpm monorepo, Node v26+, FFmpeg installed on PATH)
- **Database**: `C:\Users\gavin\workspace\hum\apps\server\hum.sqlite` (~2,772 tracks, ~99% `.opus`, ~206 albums, ~115 primary artists)
- **Watched Music Folder**: `C:\Users\gavin\Music` (registered as a `watched` `LibraryRoot`; auto-scans on boot and watches continuously via `WatcherManager`)
- **Silent Background Server (Windows)**:
  - Task Scheduler logon task **`HumMusicServer`** runs `scripts/windows/start-hum-hidden.vbs` → `scripts/windows/run-hum-server.mjs` (zero terminal pop-ups; logs rotate at `data/hum-server.log`).
  - Always deploy web/server updates with:
    ```powershell
    pnpm build:web
    powershell -ExecutionPolicy Bypass -File scripts/windows/manage-hum-service.ps1 -Action restart
    ```
  - *(Important: `manage-hum-service.ps1` uses `Start-ScheduledTask` so the background server stays detached outside terminal/tool job objects.)*
- **Remote & iPhone Access (Tailscale HTTPS)**:
  - Exposed on dedicated port `4173` via `tailscale serve --bg --https=4173 http://127.0.0.1:4173` → `https://gavins-pc.tail892ada.ts.net:4173`.
  - *(Do NOT use port 443/4310/8080—other Tailscale services already run on those ports.)*
  - Installed on Gavin's iPhone (`iphone184`) as a **Home Screen PWA**.

## 2. Hard-Won Technical Lessons & iOS PWA Guardrails

1. **iOS WebKit & Web Audio API**: Never attach `AudioContext` / `createMediaElementSource` to `<audio>` on iOS WebKit—iOS suspends `AudioContext` on app switch/screen lock and silences audio. iOS stays on pure native `<audio>` (`use-equalizer.ts` guards `isIosWebKit()`); full live Web Audio EQ runs on PC/laptop.
2. **iOS Lock Screen Controls**: Never register `seekbackward` or `seekforward` on `navigator.mediaSession`—doing so causes iOS to replace `<<` / `>>` track skip buttons with `↺10` / `↻10`. Keep `play`, `pause`, `nexttrack`, `previoustrack`, `seekto`, and sync `playbackState`.
3. **iOS Lock Screen Artwork**: Embedded covers in `.opus` files can be 16:9 widescreen; always pass `/api/artwork/:hash?square=1` (`512x512` center-cropped JPEG) to `MediaSession` so Lock Screen covers have zero side bars.
4. **iOS Offline Downloads**: Because ~99% of tracks are `.opus` (not natively playable in iOS Safari), iPhone offline downloads MUST use **`Compact AAC` (`mobile-compact`)**, and should be sized in focused bundles (~150–250 tracks each) to stay safely inside iOS PWA storage quotas.
5. **Loudness & Auto-EQ**: Default loudness target is **`-11 LUFS`** (max cut `-4 dB`, max lift `+6 dB`) with vocal midrange protection (`230Hz`/`910Hz` cuts capped at `-0.8 dB`, `14kHz` boost capped at `+1.5 dB`) so punchy modern/live tracks never sound thin or lifeless.
6. **iOS Viewport & Safe Areas**: Keep `maximum-scale=1.0, user-scalable=no, viewport-fit=cover` in `index.html`, `16px` minimum font-size on mobile inputs (prevents Safari search-bar auto-zoom), and `env(safe-area-inset-top)` padding on all full-screen mobile headers/drawers so close buttons never hide behind the Dynamic Island.
7. **Deterministic Guardrails (`pnpm check`)**: Runs `typecheck`, `biome check` (with `.gitattributes` + `lineEnding: "lf"` eliminating Windows CRLF friction), `deps:check`, `arch:check` (deep imports, raw `SELECT *`, glossary synonyms, 700-line TS & 1,500-line CSS ceilings with shrink-only legacy caps on `track-repository.ts` at 825 and `app.css` at 8,200, consumer-UI dev-copy leak blocker, plus iOS WebKit Web Audio/MediaSession/`index.html` viewport invariants), `subprocess:check` (FFmpeg spawns strictly inside `packages/media-streamer/src` with `shell: false`), `public:check`, `build:web`, `bundle:check` (<= 500 kB per JS chunk), `boot:check`, and `vitest run` (including fresh + upgraded legacy DB seed & table-rebuild parity and 100% `HumApiClient` real-server contract coverage).

## 3. Working Style & Development Workflow (Matt Pocock PDF)

- **Loop**: `Grill (grill-with-docs) -> Spec & Smart-Zone Tickets -> Implement (fresh chat per ticket) -> Adversarial Code Review (Spec + Standards + Security) -> Batch Retro (~every 5 tickets)`.
- **Model/Effort Defaults in Antigravity**:
  - `Gemini 4 Neon (Medium)` for standard UI/feature tickets
  - `Gemini 4 Neon (High)` for one-way doors (DB migrations, FFmpeg/security, iOS audio lifecycle, architecture audits, and batch retros)
- **Safe Experimentation**: For major UI redesigns, tag the current stable commit on `main` and work on a dedicated branch (`feat/ui-redesign`) so reverting to `main` takes 5 seconds if the redesign doesn't feel right. *(The v5 Hybrid UI redesign is merged on `main`; rollback tag `v5-pre-redesign` remains available.)*
- **Bug Tracking**: Keep a running list of bugs noticed during daily use in `docs/bugs.md` (or bring them to the planning chat).

## 4. Current Milestone State (v5 Complete — Ticket 040)

- **Shipped in v5 (`Tickets 026–040`)**: iOS synchronous `ended` playback handoff + silent-stall watchdog + Diagnostics Playback Log; Batch Retro (`019–025`); Manual `Playlist`s (duplicate-free, drag-reorder, mosaic/gradient/custom covers, offline download); 7 built-in `Vibe`s inside Smart Playlists with multi-vibe tagging; Hybrid Apple Music/Spotify UI redesign (audited by Claude, Codex & Antigravity) with Quick-Access Hub, mobile `•••` track action sheet, in-sheet mobile Queue, and Desktop Expanded Now Playing (independent Lyrics & Queue toggles); LRCLIB candidate ranking + Fix Lyrics picker + 60fps word-by-word sync + ±0.25s offset nudge; Global **"Hide Live Recordings"** toggle (with `liked` override); Recap math & `.opus` track-number fixes; MusicBrainz retry pass; and isolated one-time local AI forced lyrics aligner (`scripts/lyrics/align-lyrics.py` in gitignored `.venv-lyrics/`).
- **Next Recommended Housekeeping**: Batch Retro `003` (`Tickets 028–040`) completed (`docs/retros/003-tickets-028-to-040.md`); ready for v6 grilling (backlog item: Explicit/Clean "Family Mode" toggle, plus proactive decomposition of `app.css` and files near the 700-line ceiling).
