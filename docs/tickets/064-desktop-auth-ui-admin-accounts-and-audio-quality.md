# Ticket 064: Desktop Auth UI, Admin Accounts & Invites Panel, and `AudioQualityTier` (`256k` High AAC)

- **Packages**: `packages/domain`, `packages/media-streamer`, `apps/server`, `apps/web`
- **Door Type**: Two-way door (Desktop Web UI auth/admin views + additive stream quality tier) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Update the Desktop web app to use the new persistent Account Login / Invite Registration flow and Admin Accounts & Impersonation panel (keeping Desktop web working seamlessly for Gavin and any invited members), and add the `AudioQualityTier` (`direct` lossless passthrough, `high` `256 kbps` AAC-LC, `compact` `128 kbps` AAC-LC) streaming support needed by the native iOS app.

## Scope

1. **`AudioQualityTier` Streaming (`packages/domain`, `packages/media-streamer`, `apps/server`)**:
   - Add `AudioQualityTierSchema` (`"direct" | "high" | "compact"`) in `@hum/domain`.
   - Extend `packages/media-streamer` to support `high` (`256k` AAC-LC, `aac` codec, `-b:a 256k`, `-movflags +frag_keyframe+empty_moov` or clean streamable AAC/MP4 container) alongside existing `compact` (`128k` AAC) and `direct` byte-range passthrough for iOS-native/lossless formats (`FLAC`, `ALAC`, `M4A`, `MP3`, `WAV`), preserving FFmpeg `-protocol_whitelist file` + `-format_whitelist` and `shell: false` invariants.
   - Accept `?quality=direct|high|compact` on `GET /api/tracks/:id/stream` (keeping backwards compatibility with existing `?profile=` / `?format=` query parameters so Desktop web & existing offline bundles keep working).
   - Add Vitest boundary tests verifying `quality=high`, `quality=compact`, `quality=direct` (including safe fallback to `high` when a client requests `direct` with `ios=1` on an `.opus` track), and fail-closed `FamilyMode` variant checks across all tiers.

2. **Desktop Web Persistent Auth & Sign-Up UI (`apps/web`)**:
   - Update `HumApiClient` (and `web-client-contract.test.ts` with 100% real-server coverage) for the new `/api/auth/*` and `/api/admin/*` endpoints.
   - Replace the old open Netflix-style Profile Picker with a clean **Auth Gate** screen supporting:
     - **First-Run Admin Setup** (when `state === "needs_admin_setup"` — lets Gavin set his username & password once).
     - **Sign In** (username + password, persistent "stay signed in" cookie).
     - **Create Account** tab (Invite Code + username + display name + password).
   - Keep cold-start offline playback (`"offline-local"`) strictly separate from `"authenticated"` per `coding-standards.md`.
   - Hide admin-only navigation/actions (Library Folders/Scan, Upload, Metadata Cleanup, Clean Audio Admin, Accounts) from `'member'` accounts.

3. **Admin Accounts, Invites & Impersonation UI (`apps/web`)**:
   - Add a strictly `React.lazy(...)` **Accounts & Invites** panel inside Settings (visible only to `'admin'` so eager `index-*.js` bundle stays well below the `500 kB` cap):
     - Generate new `InviteCode` (label, max uses, optional expiry) with 1-click Copy and Revoke.
     - View all member accounts, reset passwords, disable/enable accounts, revoke active sessions.
     - **"View as `<user>`"** button that enters Admin Impersonation, displays a prominent top banner (`Viewing as <name> · Return to Admin`), and refreshes profile-scoped views cleanly.

## Acceptance Criteria

1. Desktop web Sign In, First-Run Admin Setup, Invite-Code Create Account, and Sign Out work end-to-end against the real server, and active sessions persist across browser restarts.
2. `'member'` accounts see only their own playlists/likes/DJ/Recap and zero admin controls; `'admin'` can generate an `InviteCode`, impersonate a `'member'`, and return to Admin cleanly.
3. `GET /api/tracks/:id/stream?quality=high` streams `256 kbps` AAC-LC for `.opus` tracks while `quality=direct` serves byte-range lossless/iOS-native files without transcoding, respecting `FamilyMode` fail-closed.
4. `pnpm check` (including `web-client-contract.test.ts`, `bundle:check`, and `arch:check`) passes cleanly with zero file-size or bundle-cap regressions.
