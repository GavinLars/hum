# Ticket 057: Batch Retro 006 (Tickets 052–056)

- **Packages**: Repo-wide audit, `scripts/check-architecture.mjs`, `docs/retros/006-tickets-052-to-056.md`, `docs/project-memory.md`, `coding-standards.md`
- **Door Type**: Guardrail ratchet (mid-milestone audit before Playback Flow, Crossfade, and `hum` DJ) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Run an adversarial mid-milestone Batch Retro across Tickets `052–056` (Multi-User `Profile`s, Metadata Cleanup, `AudioFeatures` + Python DSP CLI, and Auto-Assigned `Vibe`s) to catch any cross-profile leaks, PIN/session edge cases, SQLite parity gaps, or file-size creep, and ratchet recurring lessons into deterministic `pnpm check` guardrails before starting Tickets `058–060`.

## Scope

1. **Adversarial Audit (`052–056`)**:
   - Audit every SQL query and HTTP route touched in `052–053` for missing `profile_id` scoping or cross-profile cache/session leaks (including `FamilyMode`, `Recap`, `Home`, `SmartPlaylist`, `OfflineBundle`, and `localStorage`).
   - Verify PIN hashing (`scrypt` + `timingSafeEqual`), cookie flags (`HttpOnly`, `SameSite=Lax`, `Secure`), and zero `pin_hash` leakage.
   - Audit `MetadataCleanupPlan` transactionality and undo fidelity (`054`).
   - Audit `scripts/audio-features/` FFmpeg flags, WAL/`busy_timeout`, and `AudioFeatures` range invariants (`055`), plus Auto-Vibe suppression durability (`056`).
2. **Deterministic Guardrail Ratchets**:
   - Add targeted regression tests and/or `scripts/check-architecture.mjs` checks for any pattern caught in the audit.
3. **File-Size, CSS & Bundle Headroom Audit**:
   - Report all non-test TS files `>= 600` lines, stylesheet sizes, and `index-*.js` chunk headroom entering Tickets `058–060`.
   - Record findings in `docs/retros/006-tickets-052-to-056.md` and update `docs/project-memory.md`.

## Acceptance Criteria

1. All audit findings fixed and backed by deterministic tests or `arch:check` rules.
2. `docs/retros/006-tickets-052-to-056.md` written with headroom audit and guidance for Tickets `058–060`.
3. `pnpm check` passes cleanly.
