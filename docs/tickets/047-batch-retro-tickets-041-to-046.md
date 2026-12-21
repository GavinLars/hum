# Ticket 047: Batch Retro (Tickets 041–046)

- **Packages**: `docs/retros/`, `coding-standards.md`, `docs/project-memory.md`, `scripts/`
- **Door Type**: Two-way door (guardrail ratchet & process retro) | **Blast Radius**: Low
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Run the scheduled mid-milestone Matt Pocock Batch Retro across Tickets `041–046` before introducing the one-way-door DB migrations in Tickets `048` (`artist_top_tracks`) and `049` (`content_rating` + `clean_variants`).

## Scope

1. Inspect git history, review findings, and any friction encountered across Tickets `041–046` (CSS decomposition, URL routing, session persistence, Universal Search, Unified Settings, Smarter Queue, Autoplay/Radio).
2. Write `docs/retros/004-tickets-041-to-046.md` summarizing:
   - What broke or caused friction
   - What was ratcheted deterministically (`scripts/check-architecture.mjs`, Biome, Vitest, or `coding-standards.md`)
   - File-size & CSS-size audit to confirm healthy headroom going into Tickets `048–051`
3. Update `coding-standards.md` and `docs/project-memory.md` with any newly discovered invariants.

## Acceptance Criteria

1. `docs/retros/004-tickets-041-to-046.md` is created and concise.
2. Any recurring mistake from `041–046` is ratcheted into a deterministic check in `pnpm check` wherever feasible.
3. `pnpm check` passes cleanly.
