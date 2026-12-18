# Coding Standards (`hum`)

These standards are enforced by adversarial `code-review` and ratcheted into deterministic tooling (`tsc`, Biome, Vitest) whenever possible.

## 1. TypeScript Straitjacket

- **Strict mode everywhere**: `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `noImplicitOverride: true`.
- **Every `any` is a leak**: `any` is banned (enforced by Biome `noExplicitAny: "error"`). Use `unknown` + narrowing or Zod/schema validation at I/O boundaries.
- **No unsafe type assertions**: Avoid `as SomeType` except `as const` or when immediately justified by an invariant. Parse untrusted input at the boundary instead of casting.
- **Explicit return types on public module interfaces**: Every exported function/method at a package boundary must have explicit parameter and return types.

## 2. Ubiquitous Language

- Always use exact terms from [docs/glossary.md](docs/glossary.md) (`Track`, `LibraryRoot`, `Preference`, `Tag`, `SmartPlaylist`, `RuleGroup`, `PlaybackQueue`, `StreamProfile`, `OfflineBundle`).
- Never mix synonyms (e.g., do not call a `Track` a `Song` in the DB, `AudioFile` in the API, and `Item` in React).

## 3. Deep Modules & Locality

- **Narrow public entry points**: Each workspace package (`packages/*`) exports its public API strictly through `src/index.ts`. Cross-package deep imports (e.g., `@hum/playlist-engine/src/internal/...`) are forbidden.
- **No I/O in `packages/domain`**: `@hum/domain` must remain 100% pure TypeScript with zero filesystem, network, or database dependencies.
- **Thin HTTP & UI layers**: `apps/server` translates HTTP <-> module calls. `apps/web` renders state and calls the API/audio engine. Business logic belongs in `packages/*`.
- **Locality of behavior**: Keep related types, helpers, and tests close together so a change doesn't scatter across 10 files.

## 4. Safety & Non-Destructive Invariants

- **Never modify original audio files on disk**: All `TrackMetadata` edits, `Preference` votes, and `Tag` assignments live strictly in SQLite (see ADR 002).
- **No shell string interpolation for FFmpeg**: Always spawn `ffmpeg` with an explicit argument array (`spawn("ffmpeg", [...args], { shell: false })`) to prevent command injection.
- **Path containment**: File streaming and uploads must validate canonicalized paths against configured `LibraryRoot` directories to prevent path traversal.
- **Parameterized SQL only**: Never interpolate user-supplied strings into SQL queries; `SmartPlaylist` compilation must output parameterized queries.

## 5. Testing Philosophy

- **Test behavior at module boundaries, not implementation lines**: Avoid shallow tests that mirror private helpers or constants.
- **Fast runtime tests**: Unit and boundary integration tests run via `pnpm test` (Vitest) using in-memory SQLite and temp directories so the suite stays fast.
- **Execution-based evidence**: UI and playback changes must be verified against a running app (screenshots, API responses, or real playback trace) before merge.

## 6. Performance Guardrails (5k–30k+ Track Library)

- **Never load the entire library into memory in the browser**: Track lists must be paginated or cursor-fetched from the server and virtualized in the UI.
- **Incremental scanning**: Library scans must skip unchanged files (stat mtime + size check before hashing/reading tags).
- **SQLite WAL mode**: Always enable `PRAGMA journal_mode = WAL` and `PRAGMA foreign_keys = ON`.
