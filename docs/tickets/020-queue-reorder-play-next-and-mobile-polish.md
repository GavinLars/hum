# Ticket 020: Queue Reorder, "Play Next" & Mobile Polish

- **Packages**: `packages/db`, `apps/web`
- **Door Type**: Two-way door (plus additive seed migration for new built-in EQ profiles) | **Blast Radius**: Small

## Scope

1. **Queue Controls — "Play Next", "Add to Queue" & Drag-to-Reorder (`apps/web`)**:
   - Add pure queue operations in `apps/web/src/player/playback-queue.ts`:
     - `playTrackNext(state, trackId)`: inserts `trackId` immediately after `currentIndex` (or starts playback if queue is empty).
     - `reorderQueueTrack(state, fromIndex, toIndex)`: moves a track cleanly while preserving `currentIndex` on the actively playing track.
   - Surface **"Play Next"** and **"Add to Queue"** actions on track rows (TrackList / Album Detail / Artist Detail / Smart Playlists).
   - Add smooth **drag-to-reorder** (supporting both desktop pointer drag and iPhone touch drag via drag handle, plus quick "Move to Next" button) in `QueuePanel` and the mobile Queue view.

2. **Hide `Folders` Tab on Mobile (`apps/web`)**:
   - Remove `Folders` from `MobileTabBar` so the iPhone bottom bar stays clean and spacious (**Library | Playlists | Offline | Recap**), while keeping `Folders` in the desktop `Sidebar` for PC & laptop.

3. **iOS Lock Screen Pause → Resume Reliability (`apps/web`)**:
   - Explicitly keep `navigator.mediaSession.playbackState` synced (`"playing"` / `"paused"` / `"none"`) on `<audio>` `play`, `pause`, `ended`, and `visibilitychange` events.
   - In the `MediaSession` `play` action handler and `togglePlayPause`, ensure if `<audio>` is paused/stalled after a background pause on iOS, it resumes cleanly (nudging `currentTime` or reloading from the exact saved position if iOS reports `readyState < 2` after background suspension).

4. **Seed New Built-In EQ Profiles on Existing DBs (`packages/db`, `apps/web`)**:
   - Add an idempotent migration in `packages/db/src/migrations.ts` that `INSERT OR IGNORE`s all `BUILT_IN_LISTENING_PROFILES` (ensuring `AirPods / Earbuds` and `Phone Speaker` appear on existing `hum.sqlite` databases) and renames `builtin-headphones` from `"Headphones"` to `"Over-Ear Headphones"` when still at the old default name.
   - Add matching icons for `builtin-airpods` and `builtin-phone-speaker` in `EqualizerDrawer.tsx`.

## Acceptance Criteria

1. Pure unit tests in `playback-queue.test.ts` verify `playTrackNext` (empty queue, active queue, duplicate handling) and `reorderQueueTrack` (moving before/after/across `currentIndex` without losing the active track).
2. DB migration test verifies an already-migrated DB with the original 5 profiles cleanly gains `AirPods / Earbuds` and `Phone Speaker` without touching custom profiles.
3. Browser verification shows desktop & mobile screenshots of Play Next, queue reorder, 4-tab mobile bottom bar, and all 7 EQ profiles.
4. `pnpm check` passes cleanly.
