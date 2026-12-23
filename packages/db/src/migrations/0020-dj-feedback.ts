import type { DatabaseSync } from "node:sqlite";

const DJ_FEEDBACK_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS dj_feedback (
  id TEXT PRIMARY KEY NOT NULL,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  chapter_kind TEXT NOT NULL CHECK (
    chapter_kind IN (
      'heavy_rotation',
      'time_of_day_vibe',
      'rediscover_liked',
      'energy_lift',
      'artist_spotlight',
      'genre_deep_dive',
      'fresh_additions'
    )
  ),
  vibe_slug TEXT CHECK (
    vibe_slug IS NULL
    OR vibe_slug IN ('car', 'flight', 'focus', 'gym', 'late-night', 'chill', 'hype')
  ),
  artist TEXT,
  genre TEXT,
  track_id TEXT REFERENCES tracks(id) ON DELETE SET NULL,
  event TEXT NOT NULL CHECK (event IN ('completed', 'early_skip', 'pivot_set')),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dj_feedback_profile_created
  ON dj_feedback(profile_id, created_at);
CREATE INDEX IF NOT EXISTS idx_dj_feedback_profile_chapter
  ON dj_feedback(profile_id, chapter_kind);
CREATE INDEX IF NOT EXISTS idx_dj_feedback_track_id
  ON dj_feedback(track_id);
`;

/**
 * Migration `0020_dj_feedback`: creates the `Profile`-scoped `dj_feedback` table powering
 * adaptive `hum` DJ chapter curation (`completed`, `early_skip`, `pivot_set` events).
 */
export function applyDjFeedbackMigration(client: DatabaseSync): void {
  client.exec(DJ_FEEDBACK_MIGRATION_SQL);
}
