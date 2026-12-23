import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  ArtworkHashSchema,
  type CleanVariantKind,
  ContentRatingSchema,
  ContentRatingSourceSchema,
  DEFAULT_PROFILE_ID,
  PLAY_EVENT_COUNT_MIN_RATIO,
  PLAY_EVENT_COUNT_MIN_SECONDS,
  PreferenceSchema,
  type SortDirection,
  type Track,
  VIBE_IDS,
  type VibeId,
  isVibeTagName,
} from "@hum/domain";
import { asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { type ListCursorPayload, type TrackListSortField, encodeListCursor } from "../cursor.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import {
  type HumSchema,
  cleanVariantsTable,
  tagsTable,
  trackGenresTable,
  trackTagsTable,
  tracksTable,
} from "../schema.js";

const SQLITE_IN_CHUNK_SIZE = 500;

export type TrackRow = typeof tracksTable.$inferSelect;

export const RawTrackRowSchema = z.strictObject({
  id: z.string(),
  library_root_id: z.string(),
  relative_path: z.string(),
  content_hash: z.string(),
  artwork_hash: ArtworkHashSchema.nullable(),
  last_played_at: z.string().nullable(),
  codec: z.string(),
  bitrate_kbps: z.number().nullable(),
  duration_seconds: z.number(),
  size_bytes: z.number(),
  mtime_ms: z.number(),
  title: z.string(),
  artist: z.string().nullable(),
  album: z.string().nullable(),
  album_artist: z.string().nullable(),
  disc_number: z.number().nullable(),
  track_number: z.number().nullable(),
  year: z.number().nullable(),
  preference: PreferenceSchema,
  play_count: z.number(),
  added_at: z.string(),
  updated_at: z.string(),
  missing: z.number(),
  content_rating: ContentRatingSchema,
  content_rating_source: ContentRatingSourceSchema,
});

export const TRACK_SELECT_COLUMNS: string = Object.keys(RawTrackRowSchema.shape)
  .map((column) => `t.${column}`)
  .join(", ");

export interface ProfileTrackQueryParts {
  readonly selectColumnsSql: string;
  readonly joinsSql: string;
  readonly joinParams: readonly SQLInputValue[];
  readonly preferenceExpr: string;
  readonly playCountExpr: string;
  readonly lastPlayedAtExpr: string;
}

export const PROFILE_PREFERENCE_EXPR = "COALESCE(ptp.preference, 'neutral')";

export function buildProfilePreferenceJoinSql(): string {
  return "LEFT JOIN profile_track_preferences ptp ON ptp.track_id = t.id AND ptp.profile_id = ?";
}

export function buildProfileTrackQueryParts(profileId: string): ProfileTrackQueryParts {
  const isDefault = profileId === DEFAULT_PROFILE_ID;
  const preferenceExpr = PROFILE_PREFERENCE_EXPR;
  const playCountExpr = isDefault
    ? "MAX(t.play_count, COALESCE(ppe.play_count, 0))"
    : "COALESCE(ppe.play_count, 0)";
  const lastPlayedAtExpr = isDefault
    ? "CASE WHEN ppe.last_played_at IS NULL THEN t.last_played_at WHEN t.last_played_at IS NULL THEN ppe.last_played_at WHEN ppe.last_played_at > t.last_played_at THEN ppe.last_played_at ELSE t.last_played_at END"
    : "ppe.last_played_at";

  const selectColumnsSql = Object.keys(RawTrackRowSchema.shape)
    .map((column) => {
      if (column === "preference") {
        return `${preferenceExpr} AS preference`;
      }
      if (column === "play_count") {
        return `${playCountExpr} AS play_count`;
      }
      if (column === "last_played_at") {
        return `${lastPlayedAtExpr} AS last_played_at`;
      }
      return `t.${column}`;
    })
    .join(", ");

  const joinsSql = `${buildProfilePreferenceJoinSql()}
    LEFT JOIN (
      SELECT
        pe.track_id AS track_id,
        COALESCE(SUM(CASE WHEN pe.completed = 1 OR pe.listened_seconds >= ? OR (pt.duration_seconds > 0 AND pe.listened_seconds >= pt.duration_seconds * ?) THEN 1 ELSE 0 END), 0) AS play_count,
        MAX(CASE WHEN pe.completed = 1 OR pe.listened_seconds >= ? OR (pt.duration_seconds > 0 AND pe.listened_seconds >= pt.duration_seconds * ?) THEN pe.played_at ELSE NULL END) AS last_played_at
      FROM play_events pe
      INNER JOIN tracks pt ON pt.id = pe.track_id
      WHERE pe.profile_id = ?
      GROUP BY pe.track_id
    ) ppe ON ppe.track_id = t.id`;

  const joinParams: readonly SQLInputValue[] = [
    profileId,
    PLAY_EVENT_COUNT_MIN_SECONDS,
    PLAY_EVENT_COUNT_MIN_RATIO,
    PLAY_EVENT_COUNT_MIN_SECONDS,
    PLAY_EVENT_COUNT_MIN_RATIO,
    profileId,
  ];

  return {
    selectColumnsSql,
    joinsSql,
    joinParams,
    preferenceExpr,
    playCountExpr,
    lastPlayedAtExpr,
  };
}

export const RawSearchTrackRowSchema = z.strictObject({
  ...RawTrackRowSchema.shape,
  rank: z.number(),
});

export function rawRowToTrackRow(raw: z.infer<typeof RawTrackRowSchema>): TrackRow {
  return {
    id: raw.id,
    libraryRootId: raw.library_root_id,
    relativePath: raw.relative_path,
    contentHash: raw.content_hash,
    artworkHash: raw.artwork_hash,
    lastPlayedAt: raw.last_played_at,
    codec: raw.codec,
    bitrateKbps: raw.bitrate_kbps,
    durationSeconds: raw.duration_seconds,
    sizeBytes: raw.size_bytes,
    mtimeMs: raw.mtime_ms,
    title: raw.title,
    artist: raw.artist,
    album: raw.album,
    albumArtist: raw.album_artist,
    discNumber: raw.disc_number,
    trackNumber: raw.track_number,
    year: raw.year,
    preference: raw.preference,
    playCount: raw.play_count,
    addedAt: raw.added_at,
    updatedAt: raw.updated_at,
    missing: raw.missing === 1,
    contentRating: raw.content_rating,
    contentRatingSource: raw.content_rating_source,
  };
}

export function hydrateTrackRows(
  db: NodeSQLiteDatabase<HumSchema>,
  rows: readonly TrackRow[],
): readonly Track[] {
  if (rows.length === 0) {
    return [];
  }

  const trackIds = rows.map((row) => row.id);
  const genresByTrack = new Map<string, string[]>();
  const tagsByTrack = new Map<string, string[]>();
  const autoVibeSetByTrack = new Map<string, Set<VibeId>>();
  const cleanVariantKindByTrack = new Map<string, CleanVariantKind>();

  for (let start = 0; start < trackIds.length; start += SQLITE_IN_CHUNK_SIZE) {
    const chunk = trackIds.slice(start, start + SQLITE_IN_CHUNK_SIZE);

    const genreRows = db
      .select({
        trackId: trackGenresTable.trackId,
        genre: trackGenresTable.genre,
        position: trackGenresTable.position,
      })
      .from(trackGenresTable)
      .where(inArray(trackGenresTable.trackId, chunk))
      .orderBy(asc(trackGenresTable.position), asc(trackGenresTable.genre))
      .all();

    for (const row of genreRows) {
      const list = genresByTrack.get(row.trackId);
      if (list) {
        list.push(row.genre);
      } else {
        genresByTrack.set(row.trackId, [row.genre]);
      }
    }

    const tagRows = db
      .select({
        trackId: trackTagsTable.trackId,
        tagName: tagsTable.name,
        source: trackTagsTable.source,
      })
      .from(trackTagsTable)
      .innerJoin(tagsTable, eq(trackTagsTable.tagId, tagsTable.id))
      .where(inArray(trackTagsTable.trackId, chunk))
      .orderBy(asc(tagsTable.name))
      .all();

    for (const row of tagRows) {
      const list = tagsByTrack.get(row.trackId);
      if (list) {
        list.push(row.tagName);
      } else {
        tagsByTrack.set(row.trackId, [row.tagName]);
      }
      if (row.source === "auto" && isVibeTagName(row.tagName)) {
        let autoSet = autoVibeSetByTrack.get(row.trackId);
        if (!autoSet) {
          autoSet = new Set<VibeId>();
          autoVibeSetByTrack.set(row.trackId, autoSet);
        }
        autoSet.add(row.tagName);
      }
    }

    const variantRows = db
      .select({
        trackId: cleanVariantsTable.trackId,
        kind: cleanVariantsTable.kind,
        linkedTrackId: cleanVariantsTable.linkedTrackId,
      })
      .from(cleanVariantsTable)
      .where(inArray(cleanVariantsTable.trackId, chunk))
      .all();

    const linkedIds: string[] = [];
    for (const row of variantRows) {
      if (row.kind === "linked_track" && row.linkedTrackId !== null) {
        linkedIds.push(row.linkedTrackId);
      }
    }
    const activeLinkedIds = new Set<string>();
    if (linkedIds.length > 0) {
      const linkedRows = db
        .select({
          id: tracksTable.id,
          missing: tracksTable.missing,
          contentRating: tracksTable.contentRating,
        })
        .from(tracksTable)
        .where(inArray(tracksTable.id, linkedIds))
        .all();
      for (const linked of linkedRows) {
        if (!linked.missing && linked.contentRating !== "explicit") {
          activeLinkedIds.add(linked.id);
        }
      }
    }

    for (const row of variantRows) {
      if (row.kind === "generated_audio") {
        cleanVariantKindByTrack.set(row.trackId, row.kind);
      } else if (row.linkedTrackId !== null && activeLinkedIds.has(row.linkedTrackId)) {
        cleanVariantKindByTrack.set(row.trackId, row.kind);
      }
    }
  }

  return rows.map((row) => ({
    id: row.id,
    libraryRootId: row.libraryRootId,
    relativePath: row.relativePath,
    contentHash: row.contentHash,
    artworkHash: row.artworkHash,
    codec: row.codec,
    bitrateKbps: row.bitrateKbps,
    durationSeconds: row.durationSeconds,
    sizeBytes: row.sizeBytes,
    mtimeMs: row.mtimeMs,
    metadata: {
      title: row.title,
      artist: row.artist,
      album: row.album,
      albumArtist: row.albumArtist,
      discNumber: row.discNumber,
      trackNumber: row.trackNumber,
      year: row.year,
      genres: genresByTrack.get(row.id) ?? [],
    },
    preference: row.preference,
    tags: tagsByTrack.get(row.id) ?? [],
    ...(autoVibeSetByTrack.has(row.id)
      ? {
          autoVibeIds: VIBE_IDS.filter((vibeId) => autoVibeSetByTrack.get(row.id)?.has(vibeId)),
        }
      : {}),
    playCount: row.playCount,
    addedAt: row.addedAt,
    updatedAt: row.updatedAt,
    missing: row.missing,
    contentRating: row.contentRating,
    contentRatingSource: row.contentRatingSource,
    cleanVariantKind: cleanVariantKindByTrack.get(row.id) ?? null,
  }));
}

export function normalizeGenres(
  genres: readonly string[],
): Array<{ genre: string; normalized: string }> {
  const seen = new Set<string>();
  const normalizedList: Array<{ genre: string; normalized: string }> = [];
  for (const raw of genres) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const normalized = trimmed.toLowerCase();
    if (seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    normalizedList.push({ genre: trimmed, normalized });
  }
  return normalizedList;
}

export function defaultSortDirection(sortBy: TrackListSortField): SortDirection {
  return sortBy === "title" || sortBy === "artist" || sortBy === "trackNumber" ? "asc" : "desc";
}

export function buildListCursorFromRow(
  row: TrackRow,
  sortBy: TrackListSortField,
  sortDirection: SortDirection,
): string {
  switch (sortBy) {
    case "addedAt":
      return encodeListCursor({
        kind: "list",
        sortBy,
        sortDirection,
        value: row.addedAt,
        id: row.id,
      });
    case "title":
      return encodeListCursor({
        kind: "list",
        sortBy,
        sortDirection,
        value: row.title,
        id: row.id,
      });
    case "artist":
      return encodeListCursor({
        kind: "list",
        sortBy,
        sortDirection,
        value: row.artist,
        id: row.id,
      });
    case "playCount":
      return encodeListCursor({
        kind: "list",
        sortBy,
        sortDirection,
        value: row.playCount,
        id: row.id,
      });
    case "trackNumber":
      return encodeListCursor({
        kind: "list",
        sortBy,
        sortDirection,
        discNumber: row.discNumber,
        value: row.trackNumber,
        title: row.title,
        id: row.id,
      });
  }
}

export function buildKeysetWhereClause(
  cursor: ListCursorPayload,
  playCountExpr = "t.play_count",
): {
  clause: string;
  params: SQLInputValue[];
} {
  const op = cursor.sortDirection === "asc" ? ">" : "<";
  switch (cursor.sortBy) {
    case "addedAt":
      return {
        clause: `(t.added_at ${op} ? OR (t.added_at = ? AND t.id ${op} ?))`,
        params: [cursor.value, cursor.value, cursor.id],
      };
    case "title":
      return {
        clause: `(t.title COLLATE NOCASE ${op} ? OR (t.title COLLATE NOCASE = ? AND t.id ${op} ?))`,
        params: [cursor.value, cursor.value, cursor.id],
      };
    case "artist":
      if (cursor.value === null) {
        return {
          clause: `(t.artist IS NULL AND t.id ${op} ?)`,
          params: [cursor.id],
        };
      }
      return {
        clause: `((t.artist IS NULL) OR (t.artist COLLATE NOCASE ${op} ?) OR (t.artist COLLATE NOCASE = ? AND t.id ${op} ?))`,
        params: [cursor.value, cursor.value, cursor.id],
      };
    case "playCount":
      return {
        clause: `(${playCountExpr} ${op} ? OR (${playCountExpr} = ? AND t.id ${op} ?))`,
        params: [cursor.value, cursor.value, cursor.id],
      };
    case "trackNumber": {
      const discKey = cursor.discNumber ?? 1;
      const trackKey = cursor.value ?? 999_999;
      return {
        clause: `(COALESCE(t.disc_number, 1) ${op} ? OR (COALESCE(t.disc_number, 1) = ? AND COALESCE(t.track_number, 999999) ${op} ?) OR (COALESCE(t.disc_number, 1) = ? AND COALESCE(t.track_number, 999999) = ? AND t.title COLLATE NOCASE ${op} ?) OR (COALESCE(t.disc_number, 1) = ? AND COALESCE(t.track_number, 999999) = ? AND t.title COLLATE NOCASE = ? AND t.id ${op} ?))`,
        params: [
          discKey,
          discKey,
          trackKey,
          discKey,
          trackKey,
          cursor.title,
          discKey,
          trackKey,
          cursor.title,
          cursor.id,
        ],
      };
    }
  }
}

/** SQL predicate that excludes unliked live recordings while always keeping `liked` live tracks (requires `ptp` LEFT JOIN). */
export const EXCLUDE_UNLIKED_LIVE_SQL =
  "(hum_is_live_recording(t.title, t.album) = 0 OR COALESCE(ptp.preference, 'neutral') = 'liked')";

/** SQL predicate matching only live recordings that are currently hidden (i.e. not `liked`; requires `ptp` LEFT JOIN). */
export const ONLY_HIDDEN_LIVE_SQL =
  "(hum_is_live_recording(t.title, t.album) = 1 AND COALESCE(ptp.preference, 'neutral') != 'liked')";

/**
 * SQL predicate for FamilyMode: excludes explicit Tracks that do NOT have an active CleanVariant
 * (either a `generated_audio` variant or a `linked_track` pointing to a non-missing, non-explicit Track).
 * Explicit Tracks with an active CleanVariant remain visible (their stream transparently swaps server-side).
 */
export const EXCLUDE_UNCLEANED_EXPLICIT_SQL =
  "(t.content_rating != 'explicit' OR EXISTS (SELECT 1 FROM clean_variants cv WHERE cv.track_id = t.id AND (cv.kind = 'generated_audio' OR EXISTS (SELECT 1 FROM tracks lt WHERE lt.id = cv.linked_track_id AND lt.missing = 0 AND lt.content_rating != 'explicit'))))";

export interface LiveRecordingCounts {
  readonly hiddenLiveTrackCount: number;
  readonly likedLiveTrackCount: number;
}

export function queryLiveRecordingCounts(
  rawClient: DatabaseSync,
  profileId: string = DEFAULT_PROFILE_ID,
): LiveRecordingCounts {
  const row = rawClient
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN ${PROFILE_PREFERENCE_EXPR} != 'liked' THEN 1 ELSE 0 END), 0) AS hidden_count,
         COALESCE(SUM(CASE WHEN ${PROFILE_PREFERENCE_EXPR} = 'liked' THEN 1 ELSE 0 END), 0) AS liked_count
       FROM tracks t
       ${buildProfilePreferenceJoinSql()}
       WHERE t.missing = 0 AND hum_is_live_recording(t.title, t.album) = 1`,
    )
    .get(profileId);
  return {
    hiddenLiveTrackCount: typeof row?.hidden_count === "number" ? row.hidden_count : 0,
    likedLiveTrackCount: typeof row?.liked_count === "number" ? row.liked_count : 0,
  };
}

export function buildOrderBySql(
  sortBy: TrackListSortField,
  sortDirection: SortDirection,
  playCountExpr = "t.play_count",
): string {
  const dir = sortDirection === "asc" ? "ASC" : "DESC";
  switch (sortBy) {
    case "addedAt":
      return `t.added_at ${dir}, t.id ${dir}`;
    case "title":
      return `t.title COLLATE NOCASE ${dir}, t.id ${dir}`;
    case "artist":
      return `(t.artist IS NULL) ASC, t.artist COLLATE NOCASE ${dir}, t.id ${dir}`;
    case "playCount":
      return `${playCountExpr} ${dir}, t.id ${dir}`;
    case "trackNumber":
      return `COALESCE(t.disc_number, 1) ${dir}, COALESCE(t.track_number, 999999) ${dir}, t.title COLLATE NOCASE ${dir}, t.id ${dir}`;
  }
}
