# ADR 001: Self-Hosted Home Server + Installable PWA Architecture

- **Status**: Accepted
- **Date**: 2026-12-17
- **Door Type**: One-way door (core runtime & deployment topology)

## Context

`hum` must play a large personal music library (5,000–30,000+ tracks, mixed formats) across a Windows PC, a laptop, and an iPhone (iOS), with dynamic Smart Playlists and offline playlist caching.

## Decision

Run `hum` as a **self-hosted Node.js (Hono) server** on the user's PC/home machine serving a **React + Vite Progressive Web App (PWA)** accessible over LAN and Tailscale HTTPS.

- Single-user by default with an optional passphrase/PIN session cookie (network access protected primarily by LAN / Tailscale).
- Served over HTTPS (e.g., via `tailscale serve` or local TLS) so iOS Safari enables PWA Home Screen installation, Service Workers, Cache Storage, and `MediaSession` lock-screen controls.

## Alternatives Considered

1. **Native Desktop (Tauri/Electron) + Native iOS (Swift/React Native)**:
   - Rejected for v1: Requires Apple Developer signing/TestFlight renewal, two separate UI codebases, and custom sync infrastructure.
2. **Cloud-hosted storage (S3/R2 + hosted API)**:
   - Rejected: Ongoing storage/egress costs for 30k+ tracks and unnecessary upload friction when the library already lives on the host PC.
3. **Pure offline folder-sync (Syncthing + local player)**:
   - Rejected: Difficult to sync a 30k+ track library onto iPhone storage cleanly; no centralized server-side Smart Playlist query engine.

## Consequences

- **Positive**: One TypeScript codebase for PC, laptop, and iPhone; zero cloud storage costs; instant access to existing local folders on the host PC.
- **Negative / Constraints**: iOS Safari requires HTTPS for PWA install/offline caching, has stricter codec support (addressed in ADR 003), and requires careful `<audio>` lifecycle management for background playback.
