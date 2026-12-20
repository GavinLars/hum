# Ticket 027: Batch Retro (Tickets 019–025)

- **Packages**: `docs/`, repo guardrails (`scripts/`, `biome.json`, `coding-standards.md`)
- **Door Type**: Guardrail ratchet | **Blast Radius**: Low
- **Recommended Model**: Gemini 4 Neon (High)

## Scope

Following the Matt Pocock workflow (*"How do we improve the environment so this mistake can never happen again?"*), run a focused batch retrospective across Tickets `019`–`025`:

1. **Review Git History & Diffs (`019`–`025`)**:
   - Inspect commits and any follow-up fixups across Auto-EQ/loudness (`019`), queue reorder/mobile polish (`020`–`021`), Smart Playlist builder overhaul & pill redesign (`022`, `025`), album offline downloads (`023`), and MusicBrainz enrichment (`024`).
   - Identify recurring friction points, bugs caught only in manual testing, or patterns that risked breaking iOS PWA / deep-module boundaries.

2. **Ratchet Deterministically**:
   - Promote any repeatable guardrail into `pnpm check` (`scripts/arch-check.*`, Biome rules, or Vitest invariants) wherever possible.
   - Update [coding-standards.md](../../coding-standards.md) and [docs/project-memory.md](../project-memory.md) concisely with only high-signal lessons (no bloat).

3. **Record Brief Retro Note**:
   - Add a short retro summary (e.g., `docs/retros/002-tickets-019-to-025.md`) listing what broke, what was ratcheted into tooling, and what to watch for in v5.

## Acceptance Criteria

1. Any new deterministic rule/check added to `pnpm check` is verified against the current codebase with zero false positives.
2. Retro summary is concise and actionable.
3. `pnpm check` passes cleanly.
