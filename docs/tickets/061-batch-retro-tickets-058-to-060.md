# Ticket 061: Batch Retro 007 (Tickets 058–060 & Spec 007 Closeout)

- **Packages**: Repo-wide audit, `scripts/check-architecture.mjs`, `docs/retros/007-tickets-058-to-060.md`, `docs/project-memory.md`, `docs/specs/007-v7-profiles-cleanup-audio-flow-and-dj.md`, `coding-standards.md`
- **Door Type**: Guardrail ratchet (Spec 007 closeout audit) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Run an adversarial Batch Retro across Tickets `058–060` (`FlowOrder`, `SleepTimer`, Desktop Crossfade, and `hum` DJ), verify all iOS WebKit and `FamilyMode` invariants end-to-end, ratchet any recurring lessons into `pnpm check`, and update `docs/project-memory.md` and Spec `007` status for v8 planning.

## Scope

1. **Adversarial Audit (`058–060`)**:
   - Audit `FlowOrder` edge cases (empty/single-track queues, missing `AudioFeatures`, artist-clumping avoidance).
   - Audit `SleepTimer` cleanup on unmount, profile switch, and iOS background behavior.
   - Audit Desktop dual-deck Crossfade interaction with Web Audio EQ, Loudness Normalization, `FamilyMode` fail-closed stream variants, `PlayEvent` single-counting, and complete iOS WebKit bypass.
   - Audit `hum` DJ profile isolation, `FamilyMode` fail-closed enforcement, synchronous iOS chapter-boundary pre-fetch, and `dj_feedback` weighting bounds.
2. **Deterministic Guardrail Ratchets & Headroom Audit**:
   - Add targeted regression tests or `arch:check` rules for any audit findings.
   - Audit TS file sizes (`>= 600` lines), CSS module sizes, and `index-*.js` chunk budget (`<= 500 kB`).
   - Write `docs/retros/007-tickets-058-to-060.md`, mark Spec `007` Complete, and update `docs/project-memory.md`.

## Acceptance Criteria

1. All audit findings fixed and backed by deterministic tests or `arch:check` guardrails.
2. `docs/retros/007-tickets-058-to-060.md` and `docs/project-memory.md` updated cleanly.
3. `pnpm check` passes cleanly across the entire monorepo.
