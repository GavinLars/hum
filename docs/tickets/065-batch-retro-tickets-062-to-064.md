# Ticket 065: Batch Retro 008 (Tickets 062–064 — Account Auth, RBAC & Streaming Audit)

- **Packages**: `packages/domain`, `packages/db`, `packages/media-streamer`, `apps/server`, `apps/web`, `scripts`
- **Door Type**: Guardrail ratchet & adversarial audit | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Run a thorough adversarial **Spec + Standards + Security** audit across Tickets `062–064` before starting the native Swift iOS client, catching any auth, RBAC, impersonation, session-revocation, or `AudioQualityTier` edge cases and ratcheting deterministic guardrails into `pnpm check`.

## Scope

1. **Adversarial Security & Auth Audit**:
   - Audit every `/api/*` route in `apps/server/src/routes/` to confirm:
     - Zero unintended public routes (only health, auth bootstrap/login/register, and static web shell).
     - Every admin route strictly checks `actor.role === 'admin'` (never trusting `effectiveProfile` or client headers).
     - Impersonation cannot escalate a `'member'` into `'admin'`, cannot survive session revocation, and never leaks across profiles in caches or `localStorage`.
     - Raw passwords, `password_hash`, `token_hash`, and `code_hash` never appear in any HTTP response or log.
     - Rate limiting covers login, registration, and admin setup.
2. **Streaming & `FamilyMode` Audit**:
   - Verify `AudioQualityTier` (`direct`, `high`, `compact`) handles `.opus` vs. lossless/native formats cleanly, preserves FFmpeg `-protocol_whitelist` / `-format_whitelist` / `shell: false`, and fails closed under `FamilyMode` on every tier.
3. **Deterministic Ratchets & Headroom Check**:
   - Add `scripts/check-architecture.mjs` checks verifying admin route protection, `token_hash`/`password_hash` non-leakage, and `AudioQualityTier` single-source schema usage.
   - Audit TS file-size headroom (especially `use-audio-player.ts` and `use-dj-session.ts`) and eager `index-*.js` bundle size.
   - Record findings and ratchets in `docs/retros/008-tickets-062-to-064.md`.

## Acceptance Criteria

1. All security/auth/RBAC/streaming defects uncovered during audit are fixed with targeted Vitest regression tests.
2. `docs/retros/008-tickets-062-to-064.md` is written and committed.
3. `pnpm check` passes 100% cleanly on a clean checkout.
