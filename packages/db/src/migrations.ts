import type { DatabaseSync } from "node:sqlite";
import { BUILT_IN_LISTENING_PROFILES } from "@hum/domain";
import { HumDatabaseError } from "./errors.js";
import { applyMultiUserProfilesMigration } from "./migrations/0015-multi-user-profiles.js";
import { applyAudioFeaturesMigration } from "./migrations/0017-audio-features.js";
import { applyAutoVibeTagsMigration } from "./migrations/0018-auto-vibe-tags.js";
import { applyAudioAnalysisLoudnessFlagMigration } from "./migrations/0019-audio-analysis-loudness-flag.js";
import { applyDjFeedbackMigration } from "./migrations/0020-dj-feedback.js";
import { applyPlayEventDedupMigration } from "./migrations/0020a-play-event-dedup.js";
import { applyFeedbackNotesMigration } from "./migrations/0020b-feedback-notes.js";
import { applyAccountAuthSessionsAndInvitesMigration } from "./migrations/0021-account-auth-sessions-and-invites.js";
import { applyArtistMediaMigration } from "./migrations/0022-artist-media.js";
import { applyLyricsSyncOffsetMigration } from "./migrations/0023-lyrics-sync-offset.js";

export interface MigrationDefinition {
  readonly id: string;
  readonly description: string;
  readonly sql: string;
  readonly apply?: ((client: DatabaseSync) => void) | undefined;
  /**
   * When true, temporarily disables `PRAGMA foreign_keys` outside the migration transaction
   * (SQLite's canonical 12-step table-rebuild pattern) and enforces `PRAGMA foreign_key_check`
   * before committing, always restoring `PRAGMA foreign_keys = ON` afterward.
   */
  readonly disableForeignKeys?: boolean | undefined;
}

const ARTWORK_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS artwork (
  hash TEXT PRIMARY KEY NOT NULL,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tracks_artwork_hash ON tracks(artwork_hash);
`;

const TRACK_LYRICS_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS track_lyrics (
  track_id TEXT PRIMARY KEY NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  source TEXT CHECK (source IS NULL OR source IN ('embedded', 'sidecar', 'lrclib')),
  plain_lyrics TEXT,
  synced_lrc TEXT,
  status TEXT NOT NULL CHECK (status IN ('found', 'not_found')),
  fetched_at TEXT NOT NULL,
  CHECK (
    (status = 'not_found' AND source IS NULL AND plain_lyrics IS NULL AND synced_lrc IS NULL)
    OR (status = 'found' AND source IS NOT NULL AND (plain_lyrics IS NOT NULL OR synced_lrc IS NOT NULL))
  )
);
`;

const MANUAL_LYRICS_SOURCE_MIGRATION_SQL = `
CREATE TABLE track_lyrics_v2 (
  track_id TEXT PRIMARY KEY NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  source TEXT CHECK (source IS NULL OR source IN ('embedded', 'sidecar', 'lrclib', 'manual')),
  plain_lyrics TEXT,
  synced_lrc TEXT,
  status TEXT NOT NULL CHECK (status IN ('found', 'not_found')),
  fetched_at TEXT NOT NULL,
  CHECK (
    (status = 'not_found' AND source IS NULL AND plain_lyrics IS NULL AND synced_lrc IS NULL)
    OR (status = 'found' AND source IS NOT NULL AND (plain_lyrics IS NOT NULL OR synced_lrc IS NOT NULL))
  )
);

INSERT INTO track_lyrics_v2 (track_id, source, plain_lyrics, synced_lrc, status, fetched_at)
SELECT track_id, source, plain_lyrics, synced_lrc, status, fetched_at
FROM track_lyrics;

DROP TABLE track_lyrics;
ALTER TABLE track_lyrics_v2 RENAME TO track_lyrics;
`;

const BROWSE_INDEXES_MIGRATION_SQL = `
CREATE INDEX IF NOT EXISTS idx_tracks_album_nocase ON tracks(album COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_tracks_album_artist_nocase ON tracks(album_artist COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_tracks_missing_album_artist ON tracks(missing, album COLLATE NOCASE, artist COLLATE NOCASE);
`;

const EQUALIZER_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS listening_profiles (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  is_built_in INTEGER NOT NULL DEFAULT 0 CHECK (is_built_in IN (0, 1)),
  hz_60 REAL NOT NULL DEFAULT 0 CHECK (hz_60 >= -12 AND hz_60 <= 12),
  hz_230 REAL NOT NULL DEFAULT 0 CHECK (hz_230 >= -12 AND hz_230 <= 12),
  hz_910 REAL NOT NULL DEFAULT 0 CHECK (hz_910 >= -12 AND hz_910 <= 12),
  hz_3600 REAL NOT NULL DEFAULT 0 CHECK (hz_3600 >= -12 AND hz_3600 <= 12),
  hz_14000 REAL NOT NULL DEFAULT 0 CHECK (hz_14000 >= -12 AND hz_14000 <= 12),
  preamp_db REAL NOT NULL DEFAULT 0 CHECK (preamp_db >= -12 AND preamp_db <= 12),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_listening_profiles_name
  ON listening_profiles(name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS track_eq_overrides (
  track_id TEXT PRIMARY KEY NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  hz_60 REAL NOT NULL DEFAULT 0 CHECK (hz_60 >= -12 AND hz_60 <= 12),
  hz_230 REAL NOT NULL DEFAULT 0 CHECK (hz_230 >= -12 AND hz_230 <= 12),
  hz_910 REAL NOT NULL DEFAULT 0 CHECK (hz_910 >= -12 AND hz_910 <= 12),
  hz_3600 REAL NOT NULL DEFAULT 0 CHECK (hz_3600 >= -12 AND hz_3600 <= 12),
  hz_14000 REAL NOT NULL DEFAULT 0 CHECK (hz_14000 >= -12 AND hz_14000 <= 12),
  preamp_db REAL NOT NULL DEFAULT 0 CHECK (preamp_db >= -12 AND preamp_db <= 12),
  updated_at TEXT NOT NULL
);
`;

const PLAY_EVENTS_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS play_events (
  id TEXT PRIMARY KEY NOT NULL,
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  played_at TEXT NOT NULL,
  listened_seconds REAL NOT NULL CHECK (listened_seconds > 0),
  completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_play_events_played_at ON play_events(played_at);
CREATE INDEX IF NOT EXISTS idx_play_events_track_id ON play_events(track_id);
`;

const TRACK_AUDIO_ANALYSIS_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS track_audio_analysis (
  track_id TEXT PRIMARY KEY NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  integrated_lufs REAL NOT NULL,
  recommended_preamp_db REAL NOT NULL CHECK (recommended_preamp_db >= -6 AND recommended_preamp_db <= 6),
  hz60 REAL NOT NULL CHECK (hz60 >= -3.5 AND hz60 <= 3.5),
  hz230 REAL NOT NULL CHECK (hz230 >= -3.5 AND hz230 <= 3.5),
  hz910 REAL NOT NULL CHECK (hz910 >= -3.5 AND hz910 <= 3.5),
  hz3600 REAL NOT NULL CHECK (hz3600 >= -3.5 AND hz3600 <= 3.5),
  hz14000 REAL NOT NULL CHECK (hz14000 >= -3.5 AND hz14000 <= 3.5),
  analyzed_at TEXT NOT NULL
);
`;

const MANUAL_PLAYLISTS_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS playlists (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  cover_style TEXT NOT NULL DEFAULT 'mosaic' CHECK (cover_style IN ('mosaic', 'gradient', 'custom')),
  cover_preset TEXT CHECK (
    cover_preset IS NULL
    OR cover_preset IN ('sunset', 'ocean', 'midnight', 'emerald', 'rose', 'amber', 'violet', 'slate')
  ),
  cover_image_hash TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (cover_style != 'gradient' OR cover_preset IS NOT NULL),
  CHECK (cover_style != 'custom' OR cover_image_hash IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS playlist_tracks (
  playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  added_at TEXT NOT NULL,
  PRIMARY KEY (playlist_id, track_id)
);

CREATE INDEX IF NOT EXISTS idx_playlist_tracks_playlist_position
  ON playlist_tracks(playlist_id, position);
CREATE INDEX IF NOT EXISTS idx_playlist_tracks_track_id
  ON playlist_tracks(track_id);
`;

const ARTIST_TOP_TRACKS_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS artist_top_tracks (
  artist_key TEXT NOT NULL,
  rank INTEGER NOT NULL CHECK (rank >= 0),
  track_title_normalized TEXT NOT NULL,
  raw_title TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('deezer', 'listenbrainz', 'not_found')),
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (artist_key, rank),
  CHECK (
    (source = 'not_found' AND rank = 0 AND track_title_normalized = '' AND raw_title = '')
    OR (source IN ('deezer', 'listenbrainz') AND rank >= 1 AND track_title_normalized != '' AND raw_title != '')
  )
);

CREATE INDEX IF NOT EXISTS idx_artist_top_tracks_artist_fetched
  ON artist_top_tracks(artist_key, fetched_at);
`;

const FAMILY_MODE_CLEAN_VARIANTS_MIGRATION_SQL = `
CREATE INDEX IF NOT EXISTS idx_tracks_content_rating ON tracks(content_rating);

CREATE TABLE IF NOT EXISTS clean_variants (
  track_id TEXT PRIMARY KEY NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('linked_track', 'generated_audio')),
  linked_track_id TEXT REFERENCES tracks(id) ON DELETE CASCADE,
  generated_audio_path TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (kind = 'linked_track' AND linked_track_id IS NOT NULL AND linked_track_id != track_id AND generated_audio_path IS NULL)
    OR (kind = 'generated_audio' AND generated_audio_path IS NOT NULL AND TRIM(generated_audio_path) != '' AND linked_track_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_clean_variants_linked_track_id
  ON clean_variants(linked_track_id);
`;

const METADATA_CLEANUP_BATCHES_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS metadata_cleanup_batches (
  id TEXT PRIMARY KEY NOT NULL,
  summary TEXT NOT NULL,
  before_json TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_metadata_cleanup_batches_applied_at
  ON metadata_cleanup_batches(applied_at);
`;

function seedBuiltInListeningProfiles(client: DatabaseSync, now: string): void {
  const insertProfile = client.prepare(`
    INSERT OR IGNORE INTO listening_profiles (
      id, name, is_built_in, hz_60, hz_230, hz_910, hz_3600, hz_14000, preamp_db, created_at, updated_at
    ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const seed of BUILT_IN_LISTENING_PROFILES) {
    insertProfile.run(
      seed.id,
      seed.name,
      seed.bands.hz60,
      seed.bands.hz230,
      seed.bands.hz910,
      seed.bands.hz3600,
      seed.bands.hz14000,
      seed.preampDb,
      now,
      now,
    );
  }
}

export interface MigrationResult {
  readonly appliedIds: readonly string[];
  readonly totalApplied: number;
}

export const HUM_MIGRATIONS: readonly MigrationDefinition[] = [
  {
    id: "0001_initial_schema",
    description:
      "Create library_roots, tracks, track_genres, tags, track_tags, smart_playlists, scan_runs, settings, and tracks_fts with sync triggers",
    sql: `
CREATE TABLE IF NOT EXISTS library_roots (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('watched', 'uploads')),
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_library_roots_path ON library_roots(path);

CREATE TABLE IF NOT EXISTS tracks (
  id TEXT PRIMARY KEY NOT NULL,
  library_root_id TEXT NOT NULL REFERENCES library_roots(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  codec TEXT NOT NULL,
  bitrate_kbps REAL CHECK (bitrate_kbps IS NULL OR bitrate_kbps >= 0),
  duration_seconds REAL NOT NULL CHECK (duration_seconds >= 0),
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  mtime_ms REAL NOT NULL CHECK (mtime_ms >= 0),
  title TEXT NOT NULL,
  artist TEXT,
  album TEXT,
  album_artist TEXT,
  track_number INTEGER CHECK (track_number IS NULL OR track_number > 0),
  year INTEGER CHECK (year IS NULL OR (year >= 1000 AND year <= 9999)),
  preference TEXT NOT NULL DEFAULT 'neutral' CHECK (preference IN ('liked', 'neutral', 'disliked')),
  play_count INTEGER NOT NULL DEFAULT 0 CHECK (play_count >= 0),
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  missing INTEGER NOT NULL DEFAULT 0 CHECK (missing IN (0, 1))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tracks_root_relative_path
  ON tracks(library_root_id, relative_path);
CREATE INDEX IF NOT EXISTS idx_tracks_content_hash ON tracks(content_hash);
CREATE INDEX IF NOT EXISTS idx_tracks_preference ON tracks(preference);
CREATE INDEX IF NOT EXISTS idx_tracks_added_at_id ON tracks(added_at, id);
CREATE INDEX IF NOT EXISTS idx_tracks_title_id ON tracks(title COLLATE NOCASE, id);
CREATE INDEX IF NOT EXISTS idx_tracks_artist_id ON tracks(artist COLLATE NOCASE, id);
CREATE INDEX IF NOT EXISTS idx_tracks_play_count_id ON tracks(play_count, id);
CREATE INDEX IF NOT EXISTS idx_tracks_missing ON tracks(missing);

CREATE TABLE IF NOT EXISTS track_genres (
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  genre TEXT NOT NULL,
  genre_normalized TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (track_id, genre_normalized)
);

CREATE INDEX IF NOT EXISTS idx_track_genres_normalized ON track_genres(genre_normalized);

CREATE TABLE IF NOT EXISTS tags (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tags_name ON tags(name);

CREATE TABLE IF NOT EXISTS track_tags (
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (track_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_track_tags_tag_id ON track_tags(tag_id);

CREATE TABLE IF NOT EXISTS smart_playlists (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  rule_group_json TEXT NOT NULL,
  sort_field TEXT NOT NULL CHECK (sort_field IN ('addedAt', 'playCount', 'title', 'artist', 'random')),
  sort_direction TEXT NOT NULL CHECK (sort_direction IN ('asc', 'desc')),
  track_limit INTEGER CHECK (track_limit IS NULL OR track_limit > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scan_runs (
  id TEXT PRIMARY KEY NOT NULL,
  library_root_ids_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  added_count INTEGER NOT NULL DEFAULT 0 CHECK (added_count >= 0),
  updated_count INTEGER NOT NULL DEFAULT 0 CHECK (updated_count >= 0),
  missing_count INTEGER NOT NULL DEFAULT 0 CHECK (missing_count >= 0),
  error_count INTEGER NOT NULL DEFAULT 0 CHECK (error_count >= 0),
  error_message TEXT,
  CHECK (
    (status = 'running' AND finished_at IS NULL)
    OR (status IN ('completed', 'failed') AND finished_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_scan_runs_started_at ON scan_runs(started_at);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS tracks_fts USING fts5(
  title,
  artist,
  album,
  content='tracks',
  content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS tracks_fts_ai AFTER INSERT ON tracks BEGIN
  INSERT INTO tracks_fts(rowid, title, artist, album)
  VALUES (new.rowid, new.title, COALESCE(new.artist, ''), COALESCE(new.album, ''));
END;

CREATE TRIGGER IF NOT EXISTS tracks_fts_ad AFTER DELETE ON tracks BEGIN
  INSERT INTO tracks_fts(tracks_fts, rowid, title, artist, album)
  VALUES ('delete', old.rowid, old.title, COALESCE(old.artist, ''), COALESCE(old.album, ''));
END;

CREATE TRIGGER IF NOT EXISTS tracks_fts_au AFTER UPDATE OF title, artist, album ON tracks BEGIN
  INSERT INTO tracks_fts(tracks_fts, rowid, title, artist, album)
  VALUES ('delete', old.rowid, old.title, COALESCE(old.artist, ''), COALESCE(old.album, ''));
  INSERT INTO tracks_fts(rowid, title, artist, album)
  VALUES (new.rowid, new.title, COALESCE(new.artist, ''), COALESCE(new.album, ''));
END;
`,
  },
  {
    id: "0002_artwork_support",
    description: "Add nullable artwork_hash column to tracks and create artwork metadata table",
    sql: ARTWORK_MIGRATION_SQL,
    apply(client: DatabaseSync): void {
      const columns = client.prepare('PRAGMA table_info("tracks")').all();
      const hasArtworkHash = columns.some((row) => row.name === "artwork_hash");
      if (!hasArtworkHash) {
        client.exec("ALTER TABLE tracks ADD COLUMN artwork_hash TEXT;");
      }
      client.exec(ARTWORK_MIGRATION_SQL);
    },
  },
  {
    id: "0003_track_lyrics",
    description: "Create track_lyrics table for cached plain and synced LRC lyrics",
    sql: TRACK_LYRICS_MIGRATION_SQL,
  },
  {
    id: "0004_browse_indexes",
    description: "Add album and artist browse indexes on tracks for fast aggregation queries",
    sql: BROWSE_INDEXES_MIGRATION_SQL,
  },
  {
    id: "0005_equalizer",
    description:
      "Create listening_profiles and track_eq_overrides tables and seed built-in profiles",
    sql: EQUALIZER_MIGRATION_SQL,
    apply(client: DatabaseSync): void {
      client.exec(EQUALIZER_MIGRATION_SQL);
      seedBuiltInListeningProfiles(client, new Date().toISOString());
    },
  },
  {
    id: "0006_play_events",
    description: "Add nullable last_played_at column to tracks and create play_events table",
    sql: PLAY_EVENTS_MIGRATION_SQL,
    apply(client: DatabaseSync): void {
      const columns = client.prepare('PRAGMA table_info("tracks")').all();
      const hasLastPlayedAt = columns.some((row) => row.name === "last_played_at");
      if (!hasLastPlayedAt) {
        client.exec("ALTER TABLE tracks ADD COLUMN last_played_at TEXT;");
      }
      client.exec(PLAY_EVENTS_MIGRATION_SQL);
    },
  },
  {
    id: "0007_track_audio_analysis",
    description:
      "Create track_audio_analysis table for cached EBU R128 loudness and 5-band Auto-EQ analysis",
    sql: TRACK_AUDIO_ANALYSIS_MIGRATION_SQL,
  },
  {
    id: "0008_seed_mobile_eq_profiles",
    description:
      "Seed AirPods / Earbuds and Phone Speaker built-in profiles and rename legacy Headphones profile to Over-Ear Headphones",
    sql: "",
    apply(client: DatabaseSync): void {
      const now = new Date().toISOString();
      const headphonesSeed = BUILT_IN_LISTENING_PROFILES.find(
        (seed) => seed.id === "builtin-headphones",
      );
      if (headphonesSeed) {
        client
          .prepare(`
            UPDATE listening_profiles
            SET name = ?, updated_at = ?
            WHERE id = 'builtin-headphones'
              AND is_built_in = 1
              AND name = 'Headphones'
              AND NOT EXISTS (
                SELECT 1 FROM listening_profiles
                WHERE name = ? COLLATE NOCASE AND id != 'builtin-headphones'
              )
          `)
          .run(headphonesSeed.name, now, headphonesSeed.name);
      }
      seedBuiltInListeningProfiles(client, now);
    },
  },
  {
    id: "0009_manual_playlists",
    description:
      "Create playlists and playlist_tracks tables for ordered, duplicate-free manual Playlists",
    sql: MANUAL_PLAYLISTS_MIGRATION_SQL,
  },
  {
    id: "0010_manual_lyrics_source",
    description: "Allow source = 'manual' on track_lyrics for user-selected and custom lyrics",
    sql: MANUAL_LYRICS_SOURCE_MIGRATION_SQL,
  },
  {
    id: "0011_track_disc_number",
    description:
      "Add nullable disc_number column to tracks for canonical multi-disc album track ordering",
    sql: "",
    apply(client: DatabaseSync): void {
      const columns = client.prepare('PRAGMA table_info("tracks")').all();
      const hasDiscNumber = columns.some((row) => row.name === "disc_number");
      if (!hasDiscNumber) {
        client.exec(
          "ALTER TABLE tracks ADD COLUMN disc_number INTEGER CHECK (disc_number IS NULL OR disc_number > 0);",
        );
      }
    },
  },
  {
    id: "0012_deduplicate_smart_playlists",
    description:
      "Deduplicate case-insensitively identical SmartPlaylist names (keeping canonical earliest row) and add unique name index",
    sql: `
DELETE FROM smart_playlists
WHERE id NOT IN (
  SELECT id FROM (
    SELECT
      id,
      ROW_NUMBER() OVER (
        PARTITION BY LOWER(TRIM(name))
        ORDER BY created_at ASC, id ASC
      ) AS rn
    FROM smart_playlists
  )
  WHERE rn = 1
);

UPDATE smart_playlists
SET name = TRIM(name)
WHERE name != TRIM(name);

CREATE UNIQUE INDEX IF NOT EXISTS idx_smart_playlists_name_nocase
  ON smart_playlists(name COLLATE NOCASE);
`,
  },
  {
    id: "0013_artist_top_tracks",
    description: "Create artist_top_tracks table for cached real-world artist popularity rankings",
    sql: ARTIST_TOP_TRACKS_MIGRATION_SQL,
  },
  {
    id: "0014_family_mode_and_clean_variants",
    description:
      "Add content_rating and content_rating_source columns on tracks and create clean_variants table for FamilyMode",
    sql: FAMILY_MODE_CLEAN_VARIANTS_MIGRATION_SQL,
    apply(client: DatabaseSync): void {
      const columns = client.prepare('PRAGMA table_info("tracks")').all();
      const hasContentRating = columns.some((row) => row.name === "content_rating");
      if (!hasContentRating) {
        client.exec(
          "ALTER TABLE tracks ADD COLUMN content_rating TEXT NOT NULL DEFAULT 'unknown' CHECK (content_rating IN ('explicit', 'clean', 'unknown'));",
        );
      }
      const hasContentRatingSource = columns.some((row) => row.name === "content_rating_source");
      if (!hasContentRatingSource) {
        client.exec(
          "ALTER TABLE tracks ADD COLUMN content_rating_source TEXT NOT NULL DEFAULT 'unknown' CHECK (content_rating_source IN ('tag', 'lyrics', 'manual', 'unknown'));",
        );
      }
      client.exec(FAMILY_MODE_CLEAN_VARIANTS_MIGRATION_SQL);
    },
  },
  {
    id: "0015_multi_user_profiles",
    description:
      "Create profiles, profile_track_preferences, and profile_settings tables and scope personal tables by profile_id with zero-data-loss migration to default Gavin profile",
    sql: "",
    disableForeignKeys: true,
    apply: applyMultiUserProfilesMigration,
  },
  {
    id: "0016_metadata_cleanup_batches",
    description:
      "Create metadata_cleanup_batches table for transactional non-destructive MetadataCleanupPlan undo snapshots",
    sql: METADATA_CLEANUP_BATCHES_MIGRATION_SQL,
  },
  {
    id: "0017_audio_features",
    description:
      "Extend track_audio_analysis with nullable AudioFeatures columns (bpm, musical_key, energy, valence, intro_silence_ms, outro_silence_ms, features_source) and range CHECK constraints",
    sql: "",
    apply: applyAudioFeaturesMigration,
  },
  {
    id: "0018_auto_vibe_tags",
    description:
      "Add source provenance ('manual' | 'auto') to track_tags and create track_vibe_overrides for permanent manual Vibe pin/suppression protection",
    sql: "",
    apply: applyAutoVibeTagsMigration,
  },
  {
    id: "0019_audio_analysis_loudness_flag",
    description:
      "Add loudness_analyzed flag on track_audio_analysis so AudioFeatures-only rows never suppress FFmpeg EBU R128 / Auto-EQ analysis",
    sql: "",
    apply: applyAudioAnalysisLoudnessFlagMigration,
  },
  {
    id: "0020_dj_feedback",
    description:
      "Create Profile-scoped dj_feedback table for adaptive hum DJ chapter completions, early skips, and pivots",
    sql: "",
    apply: applyDjFeedbackMigration,
  },
  {
    id: "0020a_play_event_dedup",
    description:
      "Idempotently collapse exact duplicate play_events rows and add idx_play_events_profile_track_played_at",
    sql: "",
    apply: applyPlayEventDedupMigration,
  },
  {
    id: "0020b_feedback_notes",
    description:
      "Create Profile-scoped feedback_notes table for cross-device bugs, ideas, and thoughts in Settings",
    sql: "",
    apply: applyFeedbackNotesMigration,
  },
  {
    id: "0021_account_auth_sessions_and_invites",
    description:
      "Extend profiles with username, password_hash, role, and disabled_at; promote default profile to admin; create account_sessions and invite_codes",
    sql: "",
    apply: applyAccountAuthSessionsAndInvitesMigration,
  },
  {
    id: "0022_artist_media",
    description:
      "Create artist_media and artist_similar_artists tables for editorial artist visuals, bios, looping hero videos, and owned SimilarArtist links",
    sql: "",
    apply: applyArtistMediaMigration,
  },
  {
    id: "0023_lyrics_sync_offset",
    description:
      "Add sync_offset_ms (-5000..5000) column to track_lyrics for server-persisted synced lyrics timing adjustments",
    sql: "",
    apply: applyLyricsSyncOffsetMigration,
  },
];

export function runMigrations(client: DatabaseSync): MigrationResult {
  client.exec(`
    CREATE TABLE IF NOT EXISTS __hum_migrations (
      id TEXT PRIMARY KEY NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = client.prepare("SELECT id FROM __hum_migrations ORDER BY id ASC").all();
  const alreadyApplied = new Set<string>();
  for (const row of appliedRows) {
    const id = row.id;
    if (typeof id === "string") {
      alreadyApplied.add(id);
    }
  }

  const appliedIds: string[] = [];
  const insertMigration = client.prepare(
    "INSERT INTO __hum_migrations (id, applied_at) VALUES (?, ?)",
  );

  for (const migration of HUM_MIGRATIONS) {
    if (alreadyApplied.has(migration.id)) {
      continue;
    }

    const prevForeignKeys = migration.disableForeignKeys
      ? client.prepare("PRAGMA foreign_keys").get()?.foreign_keys === 1
      : false;
    if (migration.disableForeignKeys) {
      client.exec("PRAGMA foreign_keys = OFF;");
    }

    client.exec("BEGIN IMMEDIATE");
    try {
      if (migration.apply) {
        migration.apply(client);
      } else {
        client.exec(migration.sql);
      }
      if (migration.disableForeignKeys) {
        const violations = client.prepare("PRAGMA foreign_key_check").all();
        if (violations.length > 0) {
          throw new Error(`Foreign key integrity check failed (${violations.length} violation(s))`);
        }
      }
      insertMigration.run(migration.id, new Date().toISOString());
      client.exec("COMMIT");
      appliedIds.push(migration.id);
      alreadyApplied.add(migration.id);
    } catch (err) {
      if (client.isTransaction) {
        client.exec("ROLLBACK");
      }
      throw new HumDatabaseError(
        "MIGRATION_ERROR",
        `Failed to apply migration "${migration.id}": ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    } finally {
      if (migration.disableForeignKeys && prevForeignKeys) {
        client.exec("PRAGMA foreign_keys = ON;");
      }
    }
  }

  return {
    appliedIds,
    totalApplied: alreadyApplied.size,
  };
}
