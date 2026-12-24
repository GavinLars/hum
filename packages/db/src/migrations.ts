import type { DatabaseSync } from "node:sqlite";
import { HumDatabaseError } from "./errors.js";
import { LEGACY_HUM_MIGRATIONS, type MigrationDefinition } from "./migrations-legacy.js";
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
import { applyPersonalDeviceEqProfilesMigration } from "./migrations/0024-personal-device-eq-profiles.js";

export type { MigrationDefinition };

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

export interface MigrationResult {
  readonly appliedIds: readonly string[];
  readonly totalApplied: number;
}

export const HUM_MIGRATIONS: readonly MigrationDefinition[] = [
  ...LEGACY_HUM_MIGRATIONS,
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
  {
    id: "0024_personal_device_eq_profiles",
    description:
      "Idempotently seed Gavin's 3 personal device-tuned ListeningProfiles (AirPods Pro 3, Logitech G Pro X Headset, 2009 Mercedes SLK300) strictly onto Gavin's configured default Profile",
    sql: "",
    apply: applyPersonalDeviceEqProfilesMigration,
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
