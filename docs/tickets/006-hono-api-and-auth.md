# Ticket 006: Hono HTTP API & Optional Passphrase Auth

- **Spec**: [001-v1-core-player.md](../specs/001-v1-core-player.md)
- **Package**: `apps/server`
- **Door Type**: Two-way door | **Blast Radius**: Medium

## Scope

Wire all deep modules into a thin Hono HTTP server:
- Health & server info endpoint (`/api/health`)
- Optional single-user passphrase/PIN auth (enabled when `HUM_PASSPHRASE` is set; HMAC-signed `HttpOnly` session cookie + `/api/auth/login` & `/api/auth/logout`)
- Library Roots & Scan endpoints (`/api/library-roots`, `POST /api/scans`, `POST /api/uploads`)
- Paginated Track listing, FTS5 search, `TrackMetadata` patch, `Preference` toggle, `Tag` management (`/api/tracks/...`)
- `SmartPlaylist` CRUD & evaluation (`/api/smart-playlists/...`)
- Audio streaming endpoint (`/api/tracks/:id/stream`) delegating to `packages/media-streamer`
- Serves built `apps/web` static PWA assets in production mode

## Acceptance Criteria

1. All request bodies and query params validated via `@hum/domain` Zod schemas.
2. API integration tests cover auth gating (on & off), track pagination/search, preference & tag updates, smart playlist evaluation, and byte-range streaming.
3. `pnpm check` passes cleanly.
