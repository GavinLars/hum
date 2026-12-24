import type { DatabaseSync } from "node:sqlite";

const ARTIST_MEDIA_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS artist_media (
  artist_key TEXT PRIMARY KEY NOT NULL,
  display_name TEXT NOT NULL,
  bio TEXT,
  portrait_path TEXT,
  hero_image_path TEXT,
  wordmark_path TEXT,
  hero_video_path TEXT,
  accent_hex TEXT,
  source TEXT NOT NULL DEFAULT 'none' CHECK (source IN ('none', 'deezer', 'wikipedia', 'theaudiodb', 'mixed', 'manual')),
  manual_override INTEGER NOT NULL DEFAULT 0 CHECK (manual_override IN (0, 1)),
  enriched_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_artist_media_enriched_at
  ON artist_media(enriched_at);

CREATE TABLE IF NOT EXISTS artist_similar_artists (
  artist_key TEXT NOT NULL,
  similar_artist_key TEXT NOT NULL,
  score REAL NOT NULL CHECK (score >= 0 AND score <= 1),
  source TEXT NOT NULL CHECK (source IN ('deezer', 'local_features', 'hybrid')),
  PRIMARY KEY (artist_key, similar_artist_key),
  CHECK (artist_key != similar_artist_key)
);

CREATE INDEX IF NOT EXISTS idx_artist_similar_artists_score
  ON artist_similar_artists(artist_key, score DESC);
`;

/**
 * Migration `0022_artist_media`: creates `artist_media` and `artist_similar_artists`
 * tables for cached editorial artist portraits, hero imagery, looping hero videos,
 * bios, manual overrides, and owned `SimilarArtist` links (ADR 008, Ticket 074).
 */
export function applyArtistMediaMigration(client: DatabaseSync): void {
  client.exec(ARTIST_MEDIA_MIGRATION_SQL);
}
