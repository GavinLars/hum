import type { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_PROFILE_ID,
  PLAY_EVENT_COUNT_MIN_RATIO,
  PLAY_EVENT_COUNT_MIN_SECONDS,
} from "@hum/domain";

const PLAY_EVENT_DEDUP_INDEX_SQL = `
DROP INDEX IF EXISTS idx_play_events_profile_track_played;
CREATE INDEX IF NOT EXISTS idx_play_events_profile_track_played_at
  ON play_events(profile_id, track_id, played_at);
`;

/**
 * Migration `0020a_play_event_dedup`:
 * 1. Idempotently deletes exact duplicate rows in `play_events` sharing
 *    `(profile_id, track_id, played_at, listened_seconds)`, keeping the lowest `rowid`.
 * 2. Syncs `tracks.play_count` for affected `default` profile tracks when qualified duplicates
 *    are removed so track play counts stay consistent with `play_events`.
 * 3. Creates `idx_play_events_profile_track_played_at` on `play_events(profile_id, track_id, played_at)`.
 */
export function applyPlayEventDedupMigration(client: DatabaseSync): void {
  const defaultDuplicateRows = client
    .prepare(
      `SELECT
         pe.track_id AS track_id,
         COALESCE(SUM(
           CASE
             WHEN pe.completed = 1
               OR pe.listened_seconds >= ?
               OR (t.duration_seconds > 0 AND pe.listened_seconds >= t.duration_seconds * ?)
             THEN 1
             ELSE 0
           END
         ), 0) AS dup_qualified_count
       FROM play_events pe
       INNER JOIN tracks t ON t.id = pe.track_id
       WHERE pe.profile_id = ?
         AND pe.rowid NOT IN (
           SELECT MIN(rowid)
           FROM play_events
           GROUP BY profile_id, track_id, played_at, listened_seconds
         )
       GROUP BY pe.track_id`,
    )
    .all(PLAY_EVENT_COUNT_MIN_SECONDS, PLAY_EVENT_COUNT_MIN_RATIO, DEFAULT_PROFILE_ID);

  client.exec(`
    DELETE FROM play_events
    WHERE rowid NOT IN (
      SELECT MIN(rowid)
      FROM play_events
      GROUP BY profile_id, track_id, played_at, listened_seconds
    );
  `);

  const remainingStmt = client.prepare(
    `SELECT
       COALESCE(SUM(
         CASE
           WHEN pe.completed = 1
             OR pe.listened_seconds >= ?
             OR (t.duration_seconds > 0 AND pe.listened_seconds >= t.duration_seconds * ?)
           THEN 1
           ELSE 0
         END
       ), 0) AS remaining_play_count
     FROM play_events pe
     INNER JOIN tracks t ON t.id = pe.track_id
     WHERE pe.profile_id = ? AND pe.track_id = ?`,
  );
  const currentTrackStmt = client.prepare("SELECT play_count FROM tracks WHERE id = ?");
  const updateTrackStmt = client.prepare("UPDATE tracks SET play_count = ? WHERE id = ?");

  for (const row of defaultDuplicateRows) {
    const trackId = row.track_id;
    const dupQualifiedCount = row.dup_qualified_count;
    if (
      typeof trackId !== "string" ||
      typeof dupQualifiedCount !== "number" ||
      dupQualifiedCount <= 0
    ) {
      continue;
    }
    const current = currentTrackStmt.get(trackId);
    const currentPlayCount = typeof current?.play_count === "number" ? current.play_count : 0;
    const remaining = remainingStmt.get(
      PLAY_EVENT_COUNT_MIN_SECONDS,
      PLAY_EVENT_COUNT_MIN_RATIO,
      DEFAULT_PROFILE_ID,
      trackId,
    );
    const remainingPlayCount =
      typeof remaining?.remaining_play_count === "number" ? remaining.remaining_play_count : 0;
    const nextPlayCount = Math.max(
      remainingPlayCount,
      Math.max(0, currentPlayCount - dupQualifiedCount),
    );
    updateTrackStmt.run(nextPlayCount, trackId);
  }

  client.exec(PLAY_EVENT_DEDUP_INDEX_SQL);
}
