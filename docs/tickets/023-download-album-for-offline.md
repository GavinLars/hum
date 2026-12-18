# Ticket 023: One-Tap "Download Album for Offline"

- **Packages**: `apps/web`
- **Door Type**: Two-way door | **Blast Radius**: Small

## Scope

Allow downloading any full album directly into an `OfflineBundle` from the Album Detail view (so you don't have to create a Smart Playlist just to cache an album for a flight):

1. **Album Bundle Support (`apps/web/src/offline/offline-manager.ts`, `use-offline-bundles.ts`)**:
   - Add `getBundleIdForAlbum(artist: string, album: string)` producing a deterministic bundle ID (e.g., `album:<normalized-artist>::<normalized-album>`).
   - Add `downloadAlbumBundle(albumSummary, tracks, quality)` reusing the exact existing `OfflineBundle` download/cache/artwork/lyrics pipeline (`mobile-compact` default on iPhone/mobile).
   - Display downloaded album bundles cleanly inside the **Offline** tab alongside playlist bundles (with Play Offline, cached size, track count, and Delete).

2. **Album Detail UI (`apps/web/src/components/LibraryBrowseView.tsx`)**:
   - Add a **Download Album** button right next to **Play Album** and **Shuffle** in the Album Detail header.
   - Show live download progress (`Caching 4/12…`), an **Offline Ready** badge + cached size when downloaded, and a quick **Remove Offline** option.
   - When offline, tapping a downloaded album in the Offline tab plays all tracks cleanly with cover art and synced lyrics.

## Acceptance Criteria

1. Unit tests in `offline-manager.test.ts` verify downloading, listing, playing, and deleting an album `OfflineBundle` without affecting Smart Playlist bundles.
2. Browser verification (desktop & mobile screenshots) shows the Download Album button, progress, Offline Ready badge, and listing inside the Offline tab.
3. `pnpm check` passes cleanly.
