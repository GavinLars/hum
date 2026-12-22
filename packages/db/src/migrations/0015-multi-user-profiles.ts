import type { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_PROFILE_AVATAR_COLOR,
  DEFAULT_PROFILE_ID,
  DEFAULT_PROFILE_NAME,
  FAMILY_MODE_SETTING_KEY,
  HIDE_LIVE_RECORDINGS_SETTING_KEY,
} from "@hum/domain";

const PROFILES_CORE_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  avatar_color TEXT NOT NULL DEFAULT 'indigo' CHECK (
    avatar_color IN ('indigo', 'emerald', 'rose', 'amber', 'sky', 'violet', 'teal', 'coral')
  ),
  pin_hash TEXT,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_name_nocase
  ON profiles(name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS profile_track_preferences (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  preference TEXT NOT NULL DEFAULT 'neutral' CHECK (preference IN ('liked', 'neutral', 'disliked')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (profile_id, track_id)
);

CREATE INDEX IF NOT EXISTS idx_profile_track_preferences_track_id
  ON profile_track_preferences(track_id);
CREATE INDEX IF NOT EXISTS idx_profile_track_preferences_profile_pref
  ON profile_track_preferences(profile_id, preference);

CREATE TABLE IF NOT EXISTS profile_settings (
  profile_id TEXT PRIMARY KEY NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  family_mode INTEGER NOT NULL DEFAULT 0 CHECK (family_mode IN (0, 1)),
  hide_live_recordings INTEGER NOT NULL DEFAULT 0 CHECK (hide_live_recordings IN (0, 1)),
  crossfade_seconds INTEGER NOT NULL DEFAULT 0 CHECK (crossfade_seconds >= 0 AND crossfade_seconds <= 10),
  smart_crossfade INTEGER NOT NULL DEFAULT 1 CHECK (smart_crossfade IN (0, 1)),
  updated_at TEXT NOT NULL
);
`;

const PLAYLISTS_REBUILD_SQL = `
CREATE TABLE playlists_v2 (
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
  profile_id TEXT NOT NULL DEFAULT 'default' REFERENCES profiles(id) ON DELETE CASCADE,
  CHECK (cover_style != 'gradient' OR cover_preset IS NOT NULL),
  CHECK (cover_style != 'custom' OR cover_image_hash IS NOT NULL)
);

INSERT INTO playlists_v2 (
  id, name, description, cover_style, cover_preset, cover_image_hash, created_at, updated_at, profile_id
)
SELECT
  id, name, description, cover_style, cover_preset, cover_image_hash, created_at, updated_at, 'default'
FROM playlists;

DROP TABLE playlists;
ALTER TABLE playlists_v2 RENAME TO playlists;

CREATE INDEX IF NOT EXISTS idx_playlists_profile_id
  ON playlists(profile_id);
`;

const SMART_PLAYLISTS_REBUILD_SQL = `
CREATE TABLE smart_playlists_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  rule_group_json TEXT NOT NULL,
  sort_field TEXT NOT NULL CHECK (sort_field IN ('addedAt', 'playCount', 'title', 'artist', 'random')),
  sort_direction TEXT NOT NULL CHECK (sort_direction IN ('asc', 'desc')),
  track_limit INTEGER CHECK (track_limit IS NULL OR track_limit > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  profile_id TEXT NOT NULL DEFAULT 'default' REFERENCES profiles(id) ON DELETE CASCADE
);

INSERT INTO smart_playlists_v2 (
  id, name, rule_group_json, sort_field, sort_direction, track_limit, created_at, updated_at, profile_id
)
SELECT
  id, name, rule_group_json, sort_field, sort_direction, track_limit, created_at, updated_at, 'default'
FROM smart_playlists;

DROP TABLE smart_playlists;
ALTER TABLE smart_playlists_v2 RENAME TO smart_playlists;

CREATE UNIQUE INDEX IF NOT EXISTS idx_smart_playlists_profile_name_nocase
  ON smart_playlists(profile_id, name COLLATE NOCASE);
`;

const PLAY_EVENTS_REBUILD_SQL = `
CREATE TABLE play_events_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  played_at TEXT NOT NULL,
  listened_seconds REAL NOT NULL CHECK (listened_seconds > 0),
  completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1)),
  profile_id TEXT NOT NULL DEFAULT 'default' REFERENCES profiles(id) ON DELETE CASCADE
);

INSERT INTO play_events_v2 (
  id, track_id, played_at, listened_seconds, completed, profile_id
)
SELECT
  id, track_id, played_at, listened_seconds, completed, 'default'
FROM play_events;

DROP TABLE play_events;
ALTER TABLE play_events_v2 RENAME TO play_events;

CREATE INDEX IF NOT EXISTS idx_play_events_played_at
  ON play_events(played_at);
CREATE INDEX IF NOT EXISTS idx_play_events_track_id
  ON play_events(track_id);
CREATE INDEX IF NOT EXISTS idx_play_events_profile_played_at
  ON play_events(profile_id, played_at);
CREATE INDEX IF NOT EXISTS idx_play_events_profile_track_played
  ON play_events(profile_id, track_id, played_at);
`;

const LISTENING_PROFILES_REBUILD_SQL = `
CREATE TABLE listening_profiles_v2 (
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
  updated_at TEXT NOT NULL,
  profile_id TEXT NOT NULL DEFAULT 'default' REFERENCES profiles(id) ON DELETE CASCADE
);

INSERT INTO listening_profiles_v2 (
  id, name, is_built_in, hz_60, hz_230, hz_910, hz_3600, hz_14000, preamp_db, created_at, updated_at, profile_id
)
SELECT
  id, name, is_built_in, hz_60, hz_230, hz_910, hz_3600, hz_14000, preamp_db, created_at, updated_at, 'default'
FROM listening_profiles;

DROP TABLE listening_profiles;
ALTER TABLE listening_profiles_v2 RENAME TO listening_profiles;

CREATE UNIQUE INDEX IF NOT EXISTS idx_listening_profiles_profile_name
  ON listening_profiles(profile_id, name COLLATE NOCASE);
`;

const TRACK_EQ_OVERRIDES_REBUILD_SQL = `
CREATE TABLE track_eq_overrides_v2 (
  profile_id TEXT NOT NULL DEFAULT 'default' REFERENCES profiles(id) ON DELETE CASCADE,
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  hz_60 REAL NOT NULL DEFAULT 0 CHECK (hz_60 >= -12 AND hz_60 <= 12),
  hz_230 REAL NOT NULL DEFAULT 0 CHECK (hz_230 >= -12 AND hz_230 <= 12),
  hz_910 REAL NOT NULL DEFAULT 0 CHECK (hz_910 >= -12 AND hz_910 <= 12),
  hz_3600 REAL NOT NULL DEFAULT 0 CHECK (hz_3600 >= -12 AND hz_3600 <= 12),
  hz_14000 REAL NOT NULL DEFAULT 0 CHECK (hz_14000 >= -12 AND hz_14000 <= 12),
  preamp_db REAL NOT NULL DEFAULT 0 CHECK (preamp_db >= -12 AND preamp_db <= 12),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (profile_id, track_id)
);

INSERT INTO track_eq_overrides_v2 (
  profile_id, track_id, hz_60, hz_230, hz_910, hz_3600, hz_14000, preamp_db, updated_at
)
SELECT
  'default', track_id, hz_60, hz_230, hz_910, hz_3600, hz_14000, preamp_db, updated_at
FROM track_eq_overrides;

DROP TABLE track_eq_overrides;
ALTER TABLE track_eq_overrides_v2 RENAME TO track_eq_overrides;

CREATE INDEX IF NOT EXISTS idx_track_eq_overrides_track_id
  ON track_eq_overrides(track_id);
`;

function tableHasColumn(client: DatabaseSync, tableName: string, columnName: string): boolean {
  const columns = client.prepare(`PRAGMA table_info("${tableName}")`).all();
  return columns.some((row) => row.name === columnName);
}

function readBooleanSetting(client: DatabaseSync, key: string): number {
  const row = client.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  return row?.value === "true" ? 1 : 0;
}

export function applyMultiUserProfilesMigration(client: DatabaseSync): void {
  const now = new Date().toISOString();

  // 1. Create profiles, profile_track_preferences, and profile_settings tables.
  client.exec(PROFILES_CORE_TABLES_SQL);

  // 2. Seed the default household profile ("Gavin") before populating foreign-keyed profile_id columns.
  client
    .prepare(`
      INSERT OR IGNORE INTO profiles (
        id, name, avatar_color, pin_hash, is_default, created_at, updated_at
      ) VALUES (?, ?, ?, NULL, 1, ?, ?)
    `)
    .run(DEFAULT_PROFILE_ID, DEFAULT_PROFILE_NAME, DEFAULT_PROFILE_AVATAR_COLOR, now, now);

  // 3. Zero-data-loss migration of existing non-neutral Track Preferences to the default profile.
  client
    .prepare(`
      INSERT OR IGNORE INTO profile_track_preferences (profile_id, track_id, preference, updated_at)
      SELECT ?, id, preference, updated_at
      FROM tracks
      WHERE preference != 'neutral'
    `)
    .run(DEFAULT_PROFILE_ID);

  // 4. Zero-data-loss migration of existing global FamilyMode & Hide Live Recordings settings.
  const familyMode = readBooleanSetting(client, FAMILY_MODE_SETTING_KEY);
  const hideLiveRecordings = readBooleanSetting(client, HIDE_LIVE_RECORDINGS_SETTING_KEY);
  client
    .prepare(`
      INSERT OR IGNORE INTO profile_settings (
        profile_id, family_mode, hide_live_recordings, crossfade_seconds, smart_crossfade, updated_at
      ) VALUES (?, ?, ?, 0, 1, ?)
    `)
    .run(DEFAULT_PROFILE_ID, familyMode, hideLiveRecordings, now);

  // 5. Rebuild playlists with profile_id FK (ON DELETE CASCADE).
  if (!tableHasColumn(client, "playlists", "profile_id")) {
    client.exec(PLAYLISTS_REBUILD_SQL);
  } else {
    client.exec("CREATE INDEX IF NOT EXISTS idx_playlists_profile_id ON playlists(profile_id);");
  }

  // 6. Rebuild smart_playlists with profile_id FK and per-profile unique name index.
  if (!tableHasColumn(client, "smart_playlists", "profile_id")) {
    client.exec(SMART_PLAYLISTS_REBUILD_SQL);
  } else {
    client.exec(`
      DROP INDEX IF EXISTS idx_smart_playlists_name_nocase;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_smart_playlists_profile_name_nocase
        ON smart_playlists(profile_id, name COLLATE NOCASE);
    `);
  }

  // 7. Rebuild play_events with profile_id FK and profile-scoped indexes.
  if (!tableHasColumn(client, "play_events", "profile_id")) {
    client.exec(PLAY_EVENTS_REBUILD_SQL);
  } else {
    client.exec(`
      CREATE INDEX IF NOT EXISTS idx_play_events_profile_played_at
        ON play_events(profile_id, played_at);
      CREATE INDEX IF NOT EXISTS idx_play_events_profile_track_played
        ON play_events(profile_id, track_id, played_at);
    `);
  }

  // 8. Rebuild listening_profiles with profile_id FK and per-profile unique name index.
  if (!tableHasColumn(client, "listening_profiles", "profile_id")) {
    client.exec(LISTENING_PROFILES_REBUILD_SQL);
  } else {
    client.exec(`
      DROP INDEX IF EXISTS idx_listening_profiles_name;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_listening_profiles_profile_name
        ON listening_profiles(profile_id, name COLLATE NOCASE);
    `);
  }

  // 9. Rebuild track_eq_overrides with composite PRIMARY KEY (profile_id, track_id).
  if (!tableHasColumn(client, "track_eq_overrides", "profile_id")) {
    client.exec(TRACK_EQ_OVERRIDES_REBUILD_SQL);
  } else {
    client.exec(
      "CREATE INDEX IF NOT EXISTS idx_track_eq_overrides_track_id ON track_eq_overrides(track_id);",
    );
  }
}
