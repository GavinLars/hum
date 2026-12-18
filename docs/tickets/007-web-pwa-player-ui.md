# Ticket 007: Web PWA — Dark UI, Virtualized Library & Audio Player

- **Spec**: [001-v1-core-player.md](../specs/001-v1-core-player.md)
- **Package**: `apps/web`
- **Door Type**: Two-way door | **Blast Radius**: Medium

## Scope

Build the dark-mode React + Vite PWA client (`hum` aesthetic: minimal, atmospheric, fast):
- Responsive layout: desktop sidebar + main view + persistent bottom player bar; mobile (iPhone) bottom navigation tabs + sticky mini-player + expandable full-screen Now Playing sheet
- Virtualized `Track` list (`@tanstack/react-virtual` or equivalent) backed by paginated server queries & debounced search
- Inline `Preference` controls (`liked` / `neutral` / `disliked`), `Tag` chips, metadata edit drawer, and drag-and-drop audio upload
- Persistent single `<audio>` Playback Queue engine with shuffle, repeat, seek, and `navigator.mediaSession` metadata + lock-screen action handlers
- PWA web manifest + icons configured for iOS Home Screen installation

## Acceptance Criteria

1. Smoothly renders and scrolls 5,000+ tracks without UI jank (virtualized).
2. Execution-based evidence: desktop & mobile-viewport screenshots + verified playback, like/dislike, and search against the running server.
3. `pnpm check` passes cleanly.
