# Ticket 053: Multi-User `Profile`s — Session/PIN API, `App.tsx` Pre-Split & Profile Picker UI

- **Packages**: `apps/server`, `apps/web`
- **Door Type**: One-way door (cookie-backed profile session, PIN verification, client session namespacing) | **Blast Radius**: High
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Wire end-to-end household **`Profile`** switching across the HTTP server and web/iPhone PWA—including optional 4-digit PIN protection, Netflix-style Profile Picker UI, profile-namespaced playback session persistence, and a proactive pre-split of `apps/web/src/App.tsx` (`678 / 700`).

## Scope

1. **Proactive `App.tsx` Headroom Split (`apps/web`)**:
   - Extract hook wiring / shell view composition helpers out of `apps/web/src/App.tsx` (`678 → <500` lines) with zero behavioral changes before adding Profile state.

2. **Server Profile Session & PIN API (`apps/server`)**:
   - Add `/api/profiles` endpoints:
     - `GET /api/profiles` (returns profiles with `hasPin: boolean`, never exposing `pin_hash`, plus `activeProfileId`)
     - `POST /api/profiles` (create profile with name, avatar color, optional 4-digit PIN hashed with `crypto.scryptSync` + per-profile random salt)
     - `PATCH /api/profiles/:id` (rename, change avatar color, set/change/clear PIN)
     - `DELETE /api/profiles/:id` (protected against deleting the last profile; resets cookie if active profile deleted)
     - `POST /api/profiles/:id/select` (verifies PIN in constant time via `crypto.timingSafeEqual` if `hasPin`, sets `HttpOnly`, `SameSite=Lax` cookie `hum_profile_id` with `Secure` on HTTPS)
   - Add server profile-resolution middleware reading `hum_profile_id` (falling back safely to default profile if unset or stale) and passing `profileId` into every profile-scoped route (`tracks`, `playlists`, `smart-playlists`, `recap`, `home`, `radio`, `settings`, `eq`, `family-mode` stream resolution).
   - Cover every new endpoint in `web-client-contract.test.ts` and add adversarial PIN/cookie boundary tests (wrong PIN `401`, malformed PIN `400`, missing/deleted profile cookie fallback, never leaking `pin_hash`).

3. **Profile Picker & Switcher UI (`apps/web`)**:
   - Netflix-style **Profile Picker** overlay/screen on first visit when `> 1` profiles exist (or via **Switch Profile** in Desktop sidebar/header & Mobile header/Settings), showing avatar circles with initials, color, and lock icon if PIN-protected.
   - Clean 4-digit PIN entry modal (accessible, Escape-layered via `useEscapeLayer`, mobile-friendly `>= 44px` buttons).
   - **Manage Profiles** section in `Settings` (add/edit/delete profiles, set/remove PIN).
   - Switching profiles cleanly reloads Home/Library/Playlists/Recap/Settings/EQ for the new profile, stops/replaces active playback session, and namespaces `localStorage` playback session persistence by `profileId` so Gavin and his brother never overwrite each other's Continue Listening queue.

## Acceptance Criteria

1. `apps/web/src/App.tsx` is `< 520` lines after adding Profile switching.
2. Server integration & security tests verify `scrypt` + `timingSafeEqual` PIN verification, `HttpOnly`/`SameSite=Lax` cookie flags, zero `pin_hash` exposure, and full profile isolation across HTTP routes.
3. `web-client-contract.test.ts` passes with 100% `HumApiClient` coverage.
4. Switching between two profiles in the UI cleanly swaps Playlists, Likes, Recap, `FamilyMode`, EQ, and Continue Listening without stale cross-profile bleed.
5. `pnpm check` passes cleanly.
