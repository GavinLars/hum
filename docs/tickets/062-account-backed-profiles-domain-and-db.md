# Ticket 062: Account-Backed `Profile`s, `InviteCode`s & Persistent `AccountSession`s — Domain & DB (`0021`)

- **Packages**: `packages/domain`, `packages/db`
- **Door Type**: One-way door (SQLite account/session/invite schema migration; implements [ADR 007](../adr/007-user-accounts-native-ios-and-carplay-architecture.md)) | **Blast Radius**: High
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Upgrade `hum`'s `Profile` model from a household switcher to real isolated user accounts (`username`, `passwordHash`, `role: 'admin' | 'member'`, `disabledAt`) backed by revocable, persistent `AccountSession`s and admin-generated `InviteCode`s — with a zero-data-loss SQLite migration (`0021`) preserving all existing `Gavin` data as `'admin'`.

## Scope

1. **Domain Schemas (`packages/domain`)**:
   - Add `ProfileRoleSchema` (`"admin" | "member"`), `UsernameSchema` (3–32 chars, lowercase alphanumeric + `_`/`-`, trimmed/normalized), `PasswordSchema` (8–128 chars), `InviteCodeInputSchema`, `CreateInviteCodeInputSchema`, `InviteCodeSummarySchema`, `AccountSessionSummarySchema`, and `AuthUserSchema` (explicitly excluding `passwordHash`/`pinHash` and `tokenHash`).
   - Update `ProfileSchema` to include `username: string | null`, `role: ProfileRole`, `hasPassword: boolean`, `disabledAt: string | null`.
   - Export all new schemas/types cleanly from `packages/domain/src/index.ts` (keep `packages/domain/src/index.ts` well below the 700-line cap by placing account schemas in a dedicated `packages/domain/src/accounts.ts` module).

2. **Zero-Data-Loss SQLite Migration `0021` & Drizzle Schema (`packages/db`)**:
   - Place migration `0021_account_auth_sessions_and_invites.sql` in `packages/db/src/migrations/` (keeping `packages/db/src/migrations.ts` under the 700-line cap).
   - Extend `profiles` table:
     - `username TEXT` (unique case-insensitive index `idx_profiles_username_unique` where `username IS NOT NULL`)
     - `password_hash TEXT`
     - `role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member'))`
     - `disabled_at TEXT`
     - Set existing `is_default = 1` profile (`id = 'default'`, `Gavin`) to `role = 'admin'` and `username = COALESCE(username, 'gavin')`.
   - Add `account_sessions` table:
     - `id TEXT PRIMARY KEY`, `profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE`, `token_hash TEXT NOT NULL UNIQUE`, `device_label TEXT NOT NULL DEFAULT 'Unknown Device'`, `created_at TEXT NOT NULL`, `last_used_at TEXT NOT NULL`, `revoked_at TEXT`.
     - Indexes on `(profile_id, revoked_at)` and `token_hash`.
   - Add `invite_codes` table:
     - `id TEXT PRIMARY KEY`, `code_hash TEXT NOT NULL UNIQUE`, `code_prefix TEXT NOT NULL`, `label TEXT NOT NULL DEFAULT ''`, `created_by_profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE`, `max_uses INTEGER NOT NULL DEFAULT 1 CHECK (max_uses >= 1)`, `used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0)`, `expires_at TEXT`, `revoked_at TEXT`, `created_at TEXT NOT NULL`.
   - Update Drizzle `schema.ts` 1:1 with `0021` and verify both fresh DBs and legacy upgraded DBs in `schema-parity.test.ts`.

3. **Account, Session & Invite Repositories (`packages/db`)**:
   - Add dedicated repository module (`packages/db/src/repositories/account-repository.ts`) exposing:
     - `getProfileAuthByUsername`, `getProfileAuthById`, `hasAnyAdminWithPassword`, `setProfileCredentials` (transactional update + optional revoke all sessions), `setProfileDisabled` (revokes active sessions when disabling), `createAccountProfile` (creates `'member'` profile + seeds starter `SmartPlaylist`s and `ListeningProfile`s).
     - `createSession`, `findActiveSessionByTokenHash` (verifies `revoked_at IS NULL` and parent `profile.disabled_at IS NULL`), `touchSessionLastUsed`, `revokeSessionById`, `revokeAllSessionsForProfile`, `listActiveSessionsForProfile`.
     - `createInviteCode`, `listInviteCodes`, `revokeInviteCode`, and atomic `consumeInviteCodeAndCreateAccount` (inside a single SQLite transaction so concurrent registrations can never exceed `max_uses`, rejecting expired/revoked/exhausted codes).

## Acceptance Criteria

1. `schema-parity.test.ts` passes 1:1 against Drizzle for both fresh DBs and upgraded legacy DBs, verifying `default` (`Gavin`) is migrated to `role = 'admin'` with zero data loss across preferences, playlists, play events, and DJ feedback.
2. Repository boundary tests cover: case-insensitive unique usernames, atomic `InviteCode` consumption (rejecting expired, revoked, and over-limit codes), persistent `AccountSession` lookup/touch/revocation, and disabling a profile immediately invalidating its active sessions.
3. No raw password, `password_hash`, `token_hash`, or `code_hash` ever leaks from public profile/session/invite summary mappers.
4. `pnpm check` passes cleanly across all workspace packages.
