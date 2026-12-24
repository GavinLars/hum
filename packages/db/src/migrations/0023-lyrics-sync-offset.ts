import type { DatabaseSync } from "node:sqlite";

/**
 * Migration `0023_lyrics_sync_offset`: adds `sync_offset_ms` (`-5000..5000`, default `0`) to
 * `track_lyrics` so per-track synced lyrics timing nudges persist cleanly on the `hum` server
 * across clients (Ticket 078).
 */
export function applyLyricsSyncOffsetMigration(client: DatabaseSync): void {
  const existingColumns = new Set(
    client
      .prepare('PRAGMA table_info("track_lyrics")')
      .all()
      .map((row) => row.name)
      .filter((name): name is string => typeof name === "string"),
  );

  if (!existingColumns.has("sync_offset_ms")) {
    client.exec(
      "ALTER TABLE track_lyrics ADD COLUMN sync_offset_ms INTEGER NOT NULL DEFAULT 0 CHECK (sync_offset_ms >= -5000 AND sync_offset_ms <= 5000);",
    );
  }
}
