# Ticket 017: Per-Song & Per-Output-Profile Equalizer

- **Spec**: [004-v4-lockscreen-browse-eq-and-stats.md](../specs/004-v4-lockscreen-browse-eq-and-stats.md)
- **Packages**: `packages/domain`, `packages/db`, `apps/server`, `apps/web`
- **Door Type**: One-way door (additive SQLite tables) | **Blast Radius**: Medium

## Scope

1. **Domain & SQLite Persistence (`packages/domain`, `packages/db`, `apps/server`)**:
   - Define 5-band `EqBands` (`hz60`, `hz230`, `hz910`, `hz3600`, `hz14000`, each `-12` to `+12` dB) + `preampDb` (`-12` to `+12`).
   - Add `listening_profiles` table seeded with built-in profiles (`Flat`, `Car`, `Headphones`, `Bluetooth Speaker`, `Desktop`) plus user-created custom profiles.
   - Add `track_eq_overrides` table storing optional per-track fine-tuning (`track_id` + `bands` + `preamp_db`, clamped safely when combined with active `ListeningProfile`).
   - Add API routes: `GET/POST/PATCH/DELETE /api/eq/profiles`, `GET/PUT/DELETE /api/tracks/:id/eq`.
2. **Web Audio EQ Engine & UI (`apps/web`)**:
   - Build a clean Web Audio API EQ controller (`BiquadFilterNode` chain: lowshelf 60Hz, peaking 230Hz/910Hz/3600Hz, highshelf 14kHz + GainNode preamp) with a clear **EQ On / Bypass** toggle (only attaches `AudioContext` when EQ is enabled so bypassed mode keeps pure native `<audio>` behavior on iOS).
   - Persist selected `ListeningProfile` per device in `localStorage` so your iPhone can default to `Car` or `Headphones` while your PC uses `Desktop`.
   - Add a sleek **EQ & Output Mode** drawer/popover accessible from the desktop Player Bar and `MobileNowPlaying`:
     - One-tap Output Mode switcher (`Car`, `Headphones`, `Bluetooth Speaker`, `Desktop`, `Flat`)
     - Toggle between editing the **Output Profile** vs **This Song's Fine-Tune** (with Reset button) and live audible feedback as you drag sliders.

## Acceptance Criteria

1. Pure helper tests verify effective EQ band clamping (`clamp(-12, 12, profileBand + trackOverrideBand)`).
2. Server API tests verify seeded profiles, custom profile CRUD, and per-track EQ save/reset.
3. Browser verification confirms profile switching, per-song EQ persistence across reload, and clean bypass toggle.
4. `pnpm check` passes cleanly.
