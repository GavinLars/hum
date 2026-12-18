# ADR 004: Deep Modules and Strict TypeScript Guardrails

- **Status**: Accepted
- **Date**: 2026-12-17
- **Door Type**: Two-way door (code organization & tooling)

## Context

To avoid "vibe-coded slop" and keep AI-assisted sessions fast, reliable, and within the ~150k-token smart zone, the codebase needs deterministic guardrails and clean architectural boundaries (per John Ousterhout's *A Philosophy of Software Design* and Matt Pocock's workflow).

## Decision

1. **pnpm TypeScript Monorepo**:
   - `packages/domain` — Pure domain types, glossary models, and `SmartPlaylist` AST schemas (zero I/O).
   - `packages/library-indexer` — Incremental scanner, watcher, tag extractor, and upload ingestor behind a narrow `LibraryIndexer` interface.
   - `packages/playlist-engine` — Compiles `RuleGroup` trees into parameterized SQLite queries with default `disliked` exclusion.
   - `packages/media-streamer` — Path-safe HTTP byte-range streaming and FFmpeg transcoding behind a narrow `MediaStreamer` interface.
   - `apps/server` — Thin Hono API wiring modules + optional passphrase auth.
   - `apps/web` — React + Vite PWA frontend.
2. **Automated Straitjacket (`pnpm check`)**:
   - `tsc --noEmit` with `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`.
   - **Biome** for linting & formatting with `noExplicitAny: "error"`.
   - **Vitest** for fast boundary tests (testing each deep module through its public interface, not shallow implementation mocks).

## Alternatives Considered

1. **Single flat Next.js app**:
   - Rejected: Blurs server/domain/UI boundaries and complicates long-lived local folder watchers + FFmpeg streaming processes on Windows.
2. **Effect-TS**:
   - Considered, but plain strict TypeScript + explicit Result/error types keeps onboarding friction low while still enforcing full type safety.

## Consequences

- **Positive**: Agents can work on one deep module or ticket per session in isolation, refactor internals freely without breaking boundary tests, and get instant deterministic feedback from `pnpm check`.
- **Negative**: Slightly more initial boilerplate (`package.json` + `tsconfig.json` per workspace), paid once at scaffolding time.
