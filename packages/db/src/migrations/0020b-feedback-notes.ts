import type { DatabaseSync } from "node:sqlite";

const FEEDBACK_NOTES_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS feedback_notes (
  id TEXT PRIMARY KEY NOT NULL,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('bug', 'idea', 'thought')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_feedback_notes_profile_status_created
  ON feedback_notes(profile_id, status, created_at DESC);
`;

/**
 * Migration `0020b_feedback_notes`: creates the `Profile`-scoped `feedback_notes` table
 * for cross-device bug reports, feature ideas, and listening thoughts in Settings.
 */
export function applyFeedbackNotesMigration(client: DatabaseSync): void {
  client.exec(FEEDBACK_NOTES_MIGRATION_SQL);
}
