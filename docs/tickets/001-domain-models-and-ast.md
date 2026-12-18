# Ticket 001: Domain Models & Smart Playlist AST

- **Spec**: [001-v1-core-player.md](../specs/001-v1-core-player.md)
- **Package**: `packages/domain`
- **Door Type**: Two-way door | **Blast Radius**: Medium (shared types)

## Scope

Define the pure TypeScript domain types and runtime validation schemas (using Zod) for every entity in `docs/glossary.md`:
- `LibraryRoot`, `Track`, `TrackMetadata`, `Preference` (`'liked' | 'neutral' | 'disliked'`), `Tag`, `ScanRun`
- `SmartPlaylist`, `RuleGroup` (recursive `and`/`or`), `RuleCondition` (field + operator + value), `SortOrder`
- `StreamProfile`, `OfflineBundle`
- Pure helper `ruleGroupTargetsDisliked(group: RuleGroup): boolean` so `packages/playlist-engine` knows whether to apply default `disliked` exclusion.

## Acceptance Criteria

1. `packages/domain` has zero I/O or Node-only dependencies.
2. Zod schemas reject malformed `RuleGroup` payloads (e.g., excessive nesting depth > 5, invalid operator for field type).
3. Boundary tests in `packages/domain` verify valid/invalid `SmartPlaylist` definitions and `ruleGroupTargetsDisliked` behavior.
4. `pnpm check` passes cleanly.
