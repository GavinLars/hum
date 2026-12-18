# Coding Standards (`hum`)

These standards are enforced by adversarial `code-review` and ratcheted into deterministic tooling (`tsc`, Biome, Vitest) whenever possible.

## 1. TypeScript Straitjacket

- **Strict mode everywhere**: `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `noImplicitOverride: true`.
- **Every `any` is a leak**: `any` is banned (enforced by Biome `noExplicitAny: "error"`). Use `unknown` + narrowing or Zod/schema validation at I/O boundaries.
- **No unsafe type assertions**: Avoid `as SomeType` except `as const` or when immediately justified by an invariant. Parse untrusted input at the boundary instead of casting, and prefer `in`-narrowing or tuple membership loops over `Set.has()` + `as` casts.
- **Explicit return types on public module interfaces**: Every exported function/method at a package boundary must have explicit parameter and return types.
- **Single source of truth for Zod schemas & types**: Never maintain uncoupled parallel `interface` + `z.object()` definitions or duplicate cross-package `z.enum()` contracts (lift shared query/API enums such as `TrackListSortFieldSchema` and `TranscodeFormatSchema` into `@hum/domain`). Either infer the type (`z.infer<typeof Schema>`) or statically bind the schema with `: z.ZodType<T>` / `satisfies z.ZodType<T>`.
- **Discriminated unions for mode-dependent state & canonical domain parsing**: Model mode-dependent return types as discriminated unions (e.g., `ResolvedStream` discriminated on `profile: "direct" | "transcoded"`, `OpenStreamResult` on `status: 200 | 206 | 416`) so illegal states are unrepresentable and callers never need `??` fallback masks. Validate domain enum inputs via `@hum/domain` Zod schemas (`StreamProfileSchema.safeParse`) instead of hand-rolled string guards.

## 2. Ubiquitous Language

- Always use exact terms from [docs/glossary.md](docs/glossary.md) (`Track`, `LibraryRoot`, `Preference`, `Tag`, `SmartPlaylist`, `RuleGroup`, `PlaybackQueue`, `StreamProfile`, `OfflineBundle`).
- Never mix synonyms (e.g., do not call a `Track` a `Song` in the DB, `AudioFile` in the API, and `Item` in React).

## 3. Deep Modules & Locality

- **Narrow public entry points**: Each workspace package (`packages/*`) exports its public API strictly through `src/index.ts`. Cross-package deep imports (e.g., `@hum/playlist-engine/src/internal/...`) are forbidden.
- **No I/O in `packages/domain`**: `@hum/domain` must remain 100% pure TypeScript with zero filesystem, network, or database dependencies (enforced by Biome `correctness/noNodejsModules` on `packages/domain/**` and `apps/web/**`).
- **Thin HTTP & UI layers**: `apps/server` translates HTTP <-> module calls. `apps/web` renders state and calls the API/audio engine. Business logic belongs in `packages/*`; direct `node:sqlite` / `drizzle-orm` imports outside `packages/db` are blocked by Biome `noRestrictedImports`.
- **Keep ORM & SQLite internals inside `@hum/db`**: Database access must flow through `openHumDatabase`, its narrow repository interfaces, or its read-only `queryClient` seam (`SELECT`-only). Avoid re-exporting raw Drizzle table definitions on the default package entry point unless required by a dedicated persistence-engine contract.
- **Locality of behavior**: Keep related types, helpers, and tests close together so a change doesn't scatter across 10 files.

## 4. Safety & Non-Destructive Invariants

- **Never modify original audio files on disk**: All `TrackMetadata` edits, `Preference` votes, and `Tag` assignments live strictly in SQLite (see ADR 002).
- **No shell string interpolation & sandboxed FFmpeg demuxers**: Subprocess spawning (`node:child_process`) is restricted to `packages/media-streamer` (enforced by Biome `noRestrictedImports` and `pnpm subprocess:check` inside `pnpm check`), which forbids `exec`/`execSync` and requires explicit `shell: false` on every `spawn`/`spawnSync` call. Every FFmpeg invocation must pass `-protocol_whitelist file` and an explicit audio `-format_whitelist` allowlist before `-i` (never rely on file extensions to constrain demuxing) and cover playlist/polyglot rejection (`ffconcat`, `#EXTM3U`) in Vitest.
- **Path containment**: Pure lexical relative-path validation (traversal segments, null bytes, control characters, Windows reserved basenames including sub-extensions and trailing dots/spaces like `CON.wav` / `NUL .dir`) lives in a single canonical helper in `@hum/domain`. File streaming, scanning, and uploads must layer canonicalized (`realpath`) containment against configured `LibraryRoot` directories on top of that helper to prevent path traversal and symlink escapes. Never call `mkdir(..., { recursive: true })` on untrusted relative paths before verifying segment-by-segment `realpath` containment, and require an adversarial Vitest traversal + symlink-escape boundary test on every filesystem-touching package.
- **Parameterized SQL only**: Never interpolate user-supplied strings into SQL queries; `SmartPlaylist` compilation must output parameterized queries. Any raw SQL fragment assembly (`prepare`) is restricted to `packages/db` and `packages/playlist-engine`, must only interpolate exhaustive-switch allowlisted clauses, must parse returned rows with `z.strictObject` whose keys are the single source of truth for the `SELECT` column list, and requires a Vitest adversarial-input + `?`-placeholder-parity matrix test driven from the canonical domain operator enums.
- **Schema-vs-migration parity & zero hand-copied test schemas**: Whenever SQL migrations are maintained alongside Drizzle table definitions, a Vitest parity test must verify the migrated SQLite schema (`PRAGMA table_info`, `sqlite_master`) matches the Drizzle schema 1:1 (tables, columns, nullability, primary keys, and indexes). Downstream packages that execute SQL against `hum` tables (e.g., `packages/playlist-engine`) must test against `@hum/db`'s real `openHumDatabase({ path: ":memory:" })`, never a hand-copied `CREATE TABLE` string.
- **HTTP API, auth & upload boundary hygiene**: Compare passphrases and HMAC signatures in constant time (`timingSafeEqual` over equal-length buffers), issue `HttpOnly` + `SameSite=Lax` cookies (with `Secure` on HTTPS), check `file.size` against `maxUploadBytes` before buffering `arrayBuffer()`, never return host `absolutePath` values in HTTP JSON responses, cover both encoded-slash traversal (`..%2f`) and symlink escapes in static-asset boundary tests, and fail closed on client auth bootstrap errors (model `"loading" | "error" | "ready"` as a discriminated union; never default to `authenticated: true` on network failure).
- **React external-resource & state-updater hygiene**: Singleton browser resources (`<audio>`, `MediaSession`) must use stable `[]`-dependency refs so reactive UI state changes (`volume`, `muted`) never tear down listeners or pause playback. Never mutate outer variables or trigger sibling `setState` calls from inside a React `setState(prev => ...)` updater; keep coupled view state (`tracks`, `totalCount`, `nextCursor`) in a single `useReducer` state object. Biome enforces `useExhaustiveDependencies`, `useHookAtTopLevel`, and `noDangerouslySetInnerHtml` as errors.

## 5. Testing Philosophy

- **Test behavior at module boundaries, not implementation lines**: Avoid shallow tests that mirror private helpers or constants.
- **Fast runtime tests**: Unit and boundary integration tests run via `pnpm test` (Vitest) using in-memory SQLite and temp directories so the suite stays fast.
- **Execution-based evidence**: UI and playback changes must be verified against a running app (screenshots, API responses, or real playback trace) before merge.
- **Exhaustive enum/sort matrix tests**: Drive cursor pagination and sort tests from the canonical schema enum (`.options`) × all directions so adding a new field automatically extends test coverage.
- **Clean-commit isolation**: Never commit a ticket that depends on uncommitted changes in another workspace package. Commit upstream packages first (or isolate parallel tickets in git worktrees) so every commit passes `pnpm check` on a clean checkout.
- **No unused workspace dependencies**: Every runtime dependency declared in `packages/*/package.json` and `apps/*/package.json` must be imported by its `src/` code (enforced by `pnpm deps:check` inside `pnpm check`).
- **Server-backed HTTP client contract tests & web build gate**: Typed HTTP clients (`@hum/web/api-client`) must be verified in Vitest against the real Hono `createServerApp` (with in-memory SQLite), not only mock JSON fixtures. `pnpm check` also runs `pnpm build:web` (`vite build`) so production bundle regressions fail deterministically.

## 6. Performance Guardrails (5k–30k+ Track Library)

- **Never load the entire library into memory in the browser**: Track lists must be paginated or cursor-fetched from the server and virtualized in the UI.
- **Incremental scanning**: Library scans must skip unchanged files (stat mtime + size check before hashing/reading tags).
- **SQLite WAL mode**: Always enable `PRAGMA journal_mode = WAL` and `PRAGMA foreign_keys = ON`.
