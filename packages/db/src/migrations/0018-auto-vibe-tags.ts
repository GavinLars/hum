import type { DatabaseSync } from "node:sqlite";

const VIBE_SLUGS_SQL_LIST = "'car', 'flight', 'focus', 'gym', 'late-night', 'chill', 'hype'";

const TRACK_VIBE_OVERRIDES_SQL = `
CREATE TABLE IF NOT EXISTS track_vibe_overrides (
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  vibe_slug TEXT NOT NULL CHECK (vibe_slug IN (${VIBE_SLUGS_SQL_LIST})),
  state TEXT NOT NULL CHECK (state IN ('pinned', 'suppressed')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (track_id, vibe_slug)
);

CREATE INDEX IF NOT EXISTS idx_track_vibe_overrides_vibe_state
  ON track_vibe_overrides(vibe_slug, state);
`;

/**
 * Migration `0018_auto_vibe_tags`: adds `source` provenance (`'manual' | 'auto'`)
 * to `track_tags` and creates `track_vibe_overrides` for permanent user pin/suppression
 * protection across repeated automatic Vibe tagging runs.
 */
export function applyAutoVibeTagsMigration(client: DatabaseSync): void {
  const existingColumns = new Set(
    client
      .prepare('PRAGMA table_info("track_tags")')
      .all()
      .map((row) => row.name)
      .filter((name): name is string => typeof name === "string"),
  );

  if (!existingColumns.has("source")) {
    client.exec(
      "ALTER TABLE track_tags ADD COLUMN source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'auto'));",
    );
  }

  client.exec(TRACK_VIBE_OVERRIDES_SQL);
}
