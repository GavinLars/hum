# Ticket 004: Smart Playlist Engine (SQL Compiler)

- **Spec**: [001-v1-core-player.md](../specs/001-v1-core-player.md)
- **Package**: `packages/playlist-engine`
- **Door Type**: Two-way door | **Blast Radius**: Medium

## Scope

Build the `PlaylistEngine` deep module that compiles a validated `SmartPlaylist` (`RuleGroup` + `SortOrder` + `limit`) into a safe, **parameterized** SQLite query and evaluates it:
- Supports nested `AND`/`OR` `RuleGroup`s
- Supports conditions on: `preference`, `genre`, `tag`, `artist`, `album`, `title`, `year`, `durationSeconds`, `playCount`, `addedAt`
- Enforces default exclusion of `preference = 'disliked'` unless `ruleGroupTargetsDisliked(ruleGroup)` is `true`
- Supports sort orders (`addedAt`, `playCount`, `title`, `artist`, `random`) and optional `limit`

## Acceptance Criteria

1. Zero raw string interpolation of user values into SQL (all values bound as parameters).
2. Boundary tests against in-memory SQLite verify nested `AND`/`OR` logic, multi-tag & multi-genre matching, default `disliked` exclusion, explicit `disliked` inclusion, sort orders, and limits.
3. `pnpm check` passes cleanly.
