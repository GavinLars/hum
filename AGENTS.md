# hum — Agent & Engineering Guide

> **Harness-agnostic entry point** for Antigravity, Claude Code, and Codex.
> Every agent working in this repository MUST follow these rules and workflow.

## Core Philosophy

AI excels at *tactical programming* (solving today's task), but degrades codebases unless guided by *strategic programming* (domain language, deep modules, deterministic guardrails, and small context windows).

## Required Reading Before Making Changes

1. [docs/glossary.md](docs/glossary.md) — **Ubiquitous Language**. Never invent synonyms for domain entities. If a new concept is needed, mint it in the glossary first.
2. [docs/project-memory.md](docs/project-memory.md) — **Project Memory & Handoff Context** (live Windows/Tailscale setup, iOS PWA lessons, and workflow conventions).
3. [coding-standards.md](coding-standards.md) — Explicit TypeScript, module-boundary, and testing rules.
4. [docs/adr/](docs/adr/) — Architectural Decision Records. Do not reverse an ADR without creating a superseding ADR and getting explicit human approval.

## The Tactical Loop

All non-trivial work follows this 5-stage loop:

```
Grill -> (Spec & Tickets) -> Implement -> Code Review -> Retro
```

1. **Grill (`grill-with-docs`)**: Before writing code for any new feature, ask clarifying questions to close ambiguity, check the glossary, and record any hard-to-reverse decision as an ADR.
   - *Small change* (fits comfortably in one session): go straight to implementation.
   - *Large feature* (would push context past ~150k tokens / the "smart zone"): write a **Spec** in `docs/specs/` and break it into scoped **Tickets** in `docs/tickets/`.
2. **Spec & Tickets**: Each ticket MUST be scoped to fit cleanly inside a single focused session (~150k tokens max) with explicit acceptance criteria and boundary tests.
3. **Implement**: Work on one ticket at a time (or isolated git worktrees for parallel tickets). Keep all deterministic checks green:
   ```bash
   pnpm check
   ```
   (`pnpm check` runs typecheck, Biome lint/format check, and Vitest runtime tests.)
4. **Two-Axis (+ Security) Code Review**: Before opening a PR or declaring done, run an adversarial review across three axes:
   - **Spec Review**: Does the diff match the spec/ticket—nothing missing, no unrequested scope creep?
   - **Standards Review**: Does it strictly obey `coding-standards.md`, `docs/glossary.md`, and deep-module boundaries?
   - **Security Review**: Especially on one-way doors (file uploads, path traversal, FFmpeg shell args, SQL queries, auth).
5. **PR & Merge Danger Assessment**: Use [docs/pr-template.md](docs/pr-template.md). Every PR must include a visual/behavioral summary, execution-based evidence (test output, screenshots, or trace), and a **one-way vs. two-way door + blast radius** assessment.
6. **Retro**: After review/merge, ask: *"How do we improve the environment so this mistake can never happen again?"* Ratchet recurring review comments into deterministic lint rules, types, tests, or `coding-standards.md`.

## Golden Rule

**Always prefer determinism over non-determinism.** If a rule can be enforced by TypeScript, Biome, or Vitest, enforce it there instead of hoping prompts remember it.

## Deep Modules & Architecture

- Hide complexity behind narrow interfaces (`packages/domain`, `packages/library-indexer`, `packages/playlist-engine`, `packages/media-streamer`).
- Test modules from the **outside** through their public interface so internals can be refactored freely without test churn.
- Never let UI components or HTTP routes reach directly into SQLite or the filesystem—go through the module interfaces.
