# Ticket 011: UI Library Folders Manager & Scan Status Panel

- **Spec**: [002-v2-artwork-and-library-ui.md](../specs/002-v2-artwork-and-library-ui.md)
- **Package**: `apps/web`
- **Door Type**: Two-way door | **Blast Radius**: Small

## Scope

Add a clean "Folders" (or "Library Roots") view/panel in `apps/web` (accessible from the desktop Sidebar and mobile navigation):
1. List all registered `LibraryRoot`s (`name`, `path`, `kind`: `watched` / `uploads`).
2. Add a new `LibraryRoot` form (validating name, folder path, and kind) wired to `POST /api/library-roots`.
3. One-click **Rescan** per root (and **Scan All**) wired to `POST /api/scans`, showing live scanning state and recent `ScanRun` history (`GET /api/scans`: added, updated, missing, error count, timestamp).
4. Remove a `LibraryRoot` with a confirmation guard (since deleting a root removes its indexed tracks from SQLite, while never deleting files on disk).

## Acceptance Criteria

1. User can view `C:\Users\gavin\Music`, trigger a manual rescan, inspect recent `ScanRun` counts, and add/remove roots purely from the web UI.
2. Verified against the running app with desktop and mobile viewport screenshots.
3. `pnpm check` passes cleanly.
