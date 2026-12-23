# Ticket 058: `FlowOrder` Smart Transitions & Cross-Platform `SleepTimer`

- **Packages**: `packages/domain`, `packages/playlist-engine`, `apps/server`, `apps/web`
- **Door Type**: Two-way door (transition-ordering engine + cross-platform Sleep Timer UI) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Let tracks naturally flow into each other on **every device** (Desktop + iPhone PWA) via harmonic/BPM/energy **`FlowOrder`** sequencing, and ship a cross-platform **`SleepTimer`** with smooth Desktop fade-out and clean iOS pause.

## Scope

1. **`FlowOrder` Transition Engine (`packages/domain`, `packages/playlist-engine`)**:
   - Implement Camelot wheel harmonic compatibility scoring (`scoreTransition(trackA, trackB)`):
     - Exact key match, ±1 Camelot step (`8A ↔ 9A`), or relative major/minor (`8A ↔ 8B`) score highest.
     - BPM compatibility: smooth match within `±8%` (plus half-time / double-time tolerance, e.g., `70 BPM ↔ 140 BPM`).
     - Energy & valence continuity: penalize jarring sudden jumps (e.g., quiet acoustic ballad straight into max-energy hype) while allowing gentle arcs and avoiding back-to-back tracks by the exact same artist unless unavoidable.
   - Implement `computeFlowOrder(tracks, { anchorTrackId?, mode?: 'smooth' | 'build' | 'wind_down' })` using greedy nearest-neighbor + 2-opt refinement so a 50–250 track playlist sequences in `< 20ms`.
   - Gracefully handle tracks missing `AudioFeatures` (falling back to genre/LUFS similarity without crashing or stranding tracks).

2. **Server & Client `FlowOrder` Actions (`apps/server`, `apps/web`)**:
   - Add `POST /api/queue/flow-order` (accepts `trackIds`, optional `anchorTrackId` + `mode`, returns ordered `trackIds` + transition quality summary) covered by `web-client-contract.test.ts`.
   - Add a **Smart Flow** button in:
     - `PlaybackQueue` (reorders upcoming tracks keeping the currently playing track anchored, with existing **Undo Toast** support!)
     - `Playlist` / `SmartPlaylist` / `Vibe` headers (**Play in Flow Order**).

3. **Cross-Platform `SleepTimer` (`apps/web`)**:
   - Dedicated hook `apps/web/src/player/use-sleep-timer.ts` (keeping `use-audio-player.ts` well below the 700-line cap).
   - Presets: `Off`, `15 min`, `30 min`, `45 min`, `60 min`, `End of current track`.
   - When expiring on Desktop (`!isIosWebKit()`): smoothly ramp volume down over the final 5 seconds, pause, and restore user volume for the next session.
   - When expiring on iOS WebKit: pause cleanly at timer expiry (or immediately after `ended` in `End of current track` mode) without touching `AudioContext` or `<audio>.volume`.
   - Accessible Sleep Timer popover/sheet reachable from Mini-Player, Expanded Now Playing, and Mobile Now Playing (registered via `useEscapeLayer`) with a subtle live countdown pill (e.g., `14m`) while active.

## Acceptance Criteria

1. Pure `FlowOrder` unit tests verify Camelot harmonic scoring, BPM half/double-time tolerance, anchor preservation, deterministic output, and graceful handling of tracks without `AudioFeatures`.
2. `use-sleep-timer.ts` unit tests verify countdown expiry, `end_of_track` pause, cancel/reset, and Desktop fade-out vs. iOS clean pause behavior.
3. `web-client-contract.test.ts` covers `POST /api/queue/flow-order`.
4. `pnpm check` passes cleanly.
