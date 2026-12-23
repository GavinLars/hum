# Ticket 063: Account Auth API, Invite Registration, Persistent Sessions & Admin Impersonation

- **Packages**: `apps/server`, `packages/domain`
- **Door Type**: One-way door (HTTP authentication, RBAC, persistent Bearer/Cookie sessions, and Admin Impersonation; implements [ADR 007](../adr/007-user-accounts-native-ios-and-carplay-architecture.md)) | **Blast Radius**: High
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Implement real account authentication on `apps/server` supporting both **Desktop Web** (rolling persistent `HttpOnly` cookie) and **Native iOS** (`Authorization: Bearer <token>`), invite-code self-registration, strict `'admin'` vs. `'member'` RBAC isolation, and **Admin Impersonation** so Gavin can view/manage any account while members have zero access to other accounts or admin endpoints.

## Scope

1. **Password Hashing & Token Primitives (`apps/server`)**:
   - Hash passwords with `node:crypto` `scrypt` (random salt + `timingSafeEqual`), generate 32-byte cryptographically random opaque session tokens (`base64url`) and human-friendly `InviteCode`s, storing only `sha256` hashes in SQLite.
   - Apply sliding-window rate limiting (`429` + `Retry-After`) on `POST /api/auth/login`, `POST /api/auth/register`, and `POST /api/auth/setup-admin`.

2. **Auth & Session Endpoints (`apps/server/src/routes/auth.ts`)**:
   - `GET /api/auth/status` / `GET /api/auth/me`: Returns discriminated state (`{ state: "needs_admin_setup" | "unauthenticated" | "authenticated", actor, effectiveProfile, isImpersonating }`, `Cache-Control: no-store`).
   - `POST /api/auth/setup-admin`: One-time bootstrap when the default `'admin'` profile has `password_hash IS NULL` — sets username + password and issues a persistent `AccountSession`. Returns `409 Conflict` once any admin password exists.
   - `POST /api/auth/register`: Validates `InviteCode`, `username`, `displayName`, and `password`, atomically consumes the invite and creates a `'member'` `Profile`, and issues a persistent `AccountSession`.
   - `POST /api/auth/login`: Verifies `username` + `password` (rejects disabled accounts), creates a persistent `AccountSession` with `deviceLabel`, sets rolling `HttpOnly; SameSite=Lax` (`Secure` on HTTPS, `Max-Age=34560000`) `hum_session` cookie, and returns `{ token, profile }` when client requests bearer mode (`includeToken: true` for `NativeClient`).
   - `POST /api/auth/logout`: Revokes the current `AccountSession` in SQLite and clears `hum_session` + impersonation cookies.
   - `POST /api/auth/change-password`: Verifies current password, updates `password_hash`, and revokes other active sessions.

3. **Dual-Transport Session Middleware & Strict RBAC (`apps/server`)**:
   - Authenticate every protected `/api/*` request from either `Authorization: Bearer <token>` or `hum_session` cookie (validating `sha256(token)` against `account_sessions` where `revoked_at IS NULL` and `profile.disabled_at IS NULL`).
   - Roll/refresh the `hum_session` cookie `Max-Age` and throttle `last_used_at` updates (e.g., once per hour) so active users stay signed in forever without SQLite write churn.
   - Enforce **`requireAdmin`** on all admin-only routes: library roots/scanning (`/api/library/*` mutations), track uploads & deletion, `MetadataCleanupPlan` (`/api/metadata-cleanup/*`), clean-audio/admin mutations, and `/api/admin/*`.
   - Remove/lock down the old open `GET /api/profiles` / `POST /api/profiles/:id/select` household switcher so `'member'` accounts can NEVER enumerate or switch into other profiles.

4. **Admin Account Management & Impersonation (`apps/server/src/routes/admin-accounts.ts`)**:
   - `GET /api/admin/accounts`: List all accounts (with role, disabled status, active session count, never password/token hashes).
   - `POST /api/admin/invites`, `GET /api/admin/invites`, `DELETE /api/admin/invites/:id`: Create (returns plaintext code once), list, and revoke `InviteCode`s.
   - `POST /api/admin/accounts/:id/reset-password`, `POST /api/admin/accounts/:id/disable`, `POST /api/admin/accounts/:id/enable`, `POST /api/admin/accounts/:id/revoke-sessions`, `DELETE /api/admin/accounts/:id` (forbids deleting self or the last active admin).
   - **Admin Impersonation**:
     - `POST /api/admin/impersonate` (`{ profileId }`): Sets signed `HttpOnly` `hum_impersonate_profile` cookie (or honors `X-Hum-Impersonate-Profile` header strictly when `actor.role === 'admin'`).
     - `POST /api/admin/impersonate/stop`: Clears impersonation and returns to `actor`.
     - All profile-scoped endpoints (`playlists`, `smart-playlists`, `preferences`, `home`, `dj`, `stats`, `settings`, `eq`) resolve `getEffectiveProfileId(c)` seamlessly while `requireAdmin` always checks `actor.role === 'admin'`.

## Acceptance Criteria

1. Full Vitest auth & RBAC boundary suite verifies:
   - First-run admin setup works once and returns `409` thereafter.
   - Invite registration creates an isolated `'member'` account; expired/revoked/used-up invites fail closed (`400`/`403`).
   - Both cookie auth and `Authorization: Bearer <token>` auth work across all API routes and `/api/tracks/:id/stream`.
   - `'member'` receives `403 Forbidden` on every admin route, cannot list other profiles, and cannot spoof `X-Hum-Impersonate-Profile`.
   - `'admin'` can impersonate a `'member'` to see/edit that member's playlists/likes/settings and stop impersonating cleanly.
   - Logout, password change, and admin session revocation immediately invalidate tokens (`401`).
2. `Cache-Control: no-store` is set on all auth and admin responses; zero `passwordHash` / `tokenHash` / `codeHash` leakage.
3. Existing server test suites are updated cleanly for authenticated sessions and `pnpm check` passes.
