# Ticket 082: Personal Device-Tuned `ListeningProfile`s (`0024`), iOS EQ UI & Automatic `AudioRouteBinding` Switching

- **Packages**: `packages/domain`, `packages/db`, `apps/server`, `apps/ios` (`HumKit`, `HumApp`)
- **Door Type**: One-way door (SQLite migration `0024` + personal profile scoping + iOS EQ & Bluetooth/CarPlay route switching; implements [ADR 009](../adr/009-avaudioengine-progressive-streaming-and-editorial-v10.md)) | **Blast Radius**: Medium-High
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Deliver Gavin's three personal device-tuned `ListeningProfile`s (**AirPods Pro 3**, **Logitech G Pro X Headset**, and **2009 Mercedes SLK300**) strictly scoped to Gavin's `Profile` without overwriting any existing EQ curves, and wire full native iOS EQ controls + automatic Bluetooth/CarPlay/headphone route switching (`AudioRouteBinding`) across Settings, Now Playing, and CarPlay.

## Scope

1. **Pre-Split `packages/db/src/migrations.ts` (`698/700` lines) & Add Migration `0024_personal_device_eq_profiles`**:
   - Extract earlier migration SQL definitions (e.g., `0001`–`0015`) into a helper module (`packages/db/src/migrations-legacy.ts`) so `migrations.ts` drops well below 400 lines while maintaining identical migration order and checksums.
   - Add idempotent migration `0024_personal_device_eq_profiles`:
     - Strictly checks `SELECT id FROM profiles WHERE id = 'default' AND (lower(coalesce(username, '')) = 'gavin' OR lower(name) = 'gavin')`.
     - If matched, runs `INSERT OR IGNORE` (never `UPDATE`, never touching any existing `listening_profiles` row, and never inserting for any other `Profile` or newly created `'member'` account!) for three custom profiles (`is_built_in = 0`):
       1. `personal-airpods-pro-3` — **`AirPods Pro 3`**: `60 Hz: +1.0`, `230 Hz: -0.5`, `910 Hz: +0.5`, `3.6 kHz: +1.2`, `14 kHz: +1.8`, `preampDb: -1.5`
       2. `personal-logitech-g-pro-x` — **`Logitech G Pro X Headset`**: `60 Hz: +1.5`, `230 Hz: -2.0`, `910 Hz: +0.8`, `3.6 kHz: +2.2`, `14 kHz: +2.5`, `preampDb: -2.0`
       3. `personal-2009-mercedes-slk300` — **`2009 Mercedes SLK300`** (Harman Kardon Logic 7 11-speaker roadster cabin via aftermarket CarPlay/Bluetooth): `60 Hz: +2.5`, `230 Hz: -2.2`, `910 Hz: +1.5`, `3.6 kHz: +2.4`, `14 kHz: +1.5`, `preampDb: -2.0`
   - Update `schema-parity.test.ts` and add a dedicated Vitest test verifying:
     - On a DB where `default` profile is Gavin (`username = 'gavin'`), all 3 personal profiles are inserted with exact curves, existing customized curves (like `+3 dB` 60 Hz on `Over-Ear Headphones`) are untouched, and running migration again is idempotent.
     - On a fresh DB or secondary `'member'` account, personal profiles are NOT created or leaked across profiles.

2. **`HumKit` EQ API, Audio-Analysis Cache & `AudioRouteBinding` Monitor**:
   - Add `ListeningProfile`, `TrackEqOverride`, `TrackAudioAnalysis`, and `AudioRouteBinding` models (`Codable`, `Sendable`, `Equatable`) + `HumAPIClient` methods (`listListeningProfiles`, `createListeningProfile`, `updateListeningProfile`, `deleteListeningProfile`, `getTrackEqOverride`, `upsertTrackEqOverride`, `deleteTrackEqOverride`, `getTrackAudioAnalysis`).
   - Implement `AudioRouteMonitor` (`@MainActor`, `@Observable`) inspecting `AVAudioSession.sharedInstance().currentRoute.outputs` (`portType`, `portName`) on launch and `routeChangeNotification`:
     - Pure testable `AudioRouteMatcher.match(route:bindings:profiles:) -> ListeningProfile?` prioritizing exact `portNamePattern` matches (case-insensitive substring, e.g., `"airpods pro"`, `"slk"`, `"mercedes"`, `"pro x"`) before `portType` matches (`.carAudio`, `.bluetoothA2DP`, `.headphones`, `.builtInSpeaker`).
     - Ships sensible local default bindings for Gavin's 3 personal profiles (`AirPods Pro 3` → `"airpods pro"`, `2009 Mercedes SLK300` → `.carAudio` + `"slk"`/`"mercedes"`, `Logitech G Pro X Headset` → `"pro x"`/`"logitech"`) stored per-profile in `UserDefaults` (never containing secrets; cleared/scoped by `profileId`).
   - Implement `EqSettingsViewModel` (`@MainActor`, `@Observable`) coordinating:
     - Master EQ enabled toggle, Loudness Normalization (`-11 LUFS`, default ON), Per-Track Auto-EQ (default ON), Active `ListeningProfile`, per-track `TrackAudioAnalysis` caching (plus offline-cached analysis fallback when offline), live push into `HumAudioEngine.applyEqSettings(...)`, and **"Auto-Switch EQ by Output"** toggle (with subtle transient status toast, e.g., `"EQ switched to 2009 Mercedes SLK300"`).

3. **Native iOS EQ UI (`SettingsTabView`, `EqualizerSettingsView`, `NowPlayingSheet`)**:
   - Add an **Equalizer & Sound** navigation row in `SettingsTabView` showing the active profile name & current connected output route, opening `EqualizerSettingsView`:
     - Live connected output badge (e.g., `Output: Gavin's AirPods Pro · Bluetooth`).
     - Toggles for **Equalizer**, **Loudness Normalization (-11 LUFS)**, **Auto-EQ**, and **Auto-Switch EQ by Output**.
     - `ListeningProfile` picker list (highlighting personal & built-in curves), **5-band graphic/parametric EQ sliders** (`60 Hz`, `230 Hz`, `910 Hz`, `3.6 kHz`, `14 kHz`) + **Preamp** slider with live audio update + debounced `PATCH /api/eq/profiles/:id` sync, Reset button, and **"Create Custom Profile"** sheet.
     - **"Bind to Current Output"** 1-tap button on the selected profile (and clear binding option) so Gavin can bind any specific CarPlay dongle name or Bluetooth headset name permanently.
     - Respects visual dimming when master EQ is bypassed and keeps consumer-friendly copy (zero engineering jargon).
   - Add a sleek compact **EQ quick-picker pill/button** in `NowPlayingSheet` (alongside AirPlay and Sleep Timer) opening a fast half-sheet to switch profiles, toggle EQ / Loudness Normalization, or inspect active Auto-EQ adjustment mid-song.

## Acceptance Criteria

1. Vitest tests prove migration `0024` strictly inserts the 3 personal curves onto Gavin's `Profile` only, never mutates any existing `ListeningProfile`, never leaks to `'member'` profiles, and passes both fresh-DB and upgraded-legacy-DB `schema-parity.test.ts` checks.
2. SwiftPM `HumKitTests` verify:
   - `CodableContractTests` for `ListeningProfile`, `TrackEqOverride`, and `TrackAudioAnalysis` against real server JSON fixtures.
   - `AudioRouteMatcherTests`: AirPods Pro BT name match beats generic BT speaker; CarPlay `.carAudio` matches `2009 Mercedes SLK300`; manual user override respects toggle; custom `"Bind to Current Output"` takes top priority; disabling auto-switch preserves manual choice.
   - `EqSettingsViewModel` applies combined profile + `-11 LUFS` loudness + Auto-EQ immediately on track change and route change.
3. `pnpm check` (Windows) and GitHub Actions `swift test` + Simulator build pass 100%.
