import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  DEFAULT_FEATURED_ARTIST_LIMIT,
  DEFAULT_HEAVY_ROTATION_LIMIT,
  DEFAULT_UNHEARD_GEMS_COLLECTION_LIMIT,
  DEFAULT_YOUR_ESSENTIALS_LIMIT,
  EDITORIAL_COLLECTION_IDS,
  EDITORIAL_COLLECTION_PREVIEW_LIMIT,
  type EditorialCollection,
  type EditorialCollectionId,
  type EditorialCollectionPaletteKey,
  PLAY_EVENT_COUNT_MIN_RATIO,
  PLAY_EVENT_COUNT_MIN_SECONDS,
  type Track,
  extractFeaturedArtistNames,
  extractPrimaryArtist,
} from "@hum/domain";
import { z } from "zod";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import type { HumSchema } from "../schema.js";
import {
  type ProfileTrackQueryParts,
  RawTrackRowSchema,
  hydrateTrackRows,
  rawRowToTrackRow,
} from "./track-query-helpers.js";

const MS_PER_DAY = 86_400_000;
const HEAVY_ROTATION_RECENT_DAYS = 30;
const HEAVY_ROTATION_WINDOW_DAYS = 60;
const HEAVY_ROTATION_TOP_WINDOW = 25;
const HEAVY_ROTATION_TOP_WINDOW_ARTIST_CAP = 4;
const HEAVY_ROTATION_OVERALL_ARTIST_CAP = 6;
const YOUR_ESSENTIALS_ARTIST_CAP = 3;
const UNHEARD_GEMS_PRIMARY_ARTIST_CAP = 2;
const UNHEARD_GEMS_FALLBACK_ARTIST_CAP = 3;

interface EditorialCollectionDescriptor {
  readonly id: EditorialCollectionId;
  readonly title: string;
  readonly subtitle: string;
  readonly paletteKey: EditorialCollectionPaletteKey;
  readonly defaultLimit: number;
}

const EDITORIAL_COLLECTION_DESCRIPTORS: Record<
  EditorialCollectionId,
  EditorialCollectionDescriptor
> = {
  "heavy-rotation": {
    id: "heavy-rotation",
    title: "Heavy Rotation",
    subtitle: "Your most-played tracks lately",
    paletteKey: "amber-gold",
    defaultLimit: DEFAULT_HEAVY_ROTATION_LIMIT,
  },
  "your-essentials": {
    id: "your-essentials",
    title: "Your Essentials",
    subtitle: "All-time staples and defining artists",
    paletteKey: "violet-rose",
    defaultLimit: DEFAULT_YOUR_ESSENTIALS_LIMIT,
  },
  "unheard-gems": {
    id: "unheard-gems",
    title: "Unheard Gems",
    subtitle: "Fresh picks waiting in your library",
    paletteKey: "emerald-cyan",
    defaultLimit: DEFAULT_UNHEARD_GEMS_COLLECTION_LIMIT,
  },
};

const RawHeavyRotationRowSchema = z.strictObject({
  ...RawTrackRowSchema.shape,
  recent_score: z.number(),
  recent_play_count: z.number(),
  recent_last_played_at: z.string().nullable(),
});

const RawEssentialsRowSchema = z.strictObject({
  ...RawTrackRowSchema.shape,
  completed_plays: z.number(),
});

const RawUnheardGemsRowSchema = z.strictObject({
  ...RawTrackRowSchema.shape,
  artist_affinity_score: z.number(),
  genre_affinity_score: z.number(),
});

export interface EditorialCollectionResult {
  readonly collection: EditorialCollection;
  readonly tracks: readonly Track[];
}

function getArtistBucketKey(track: Track): string {
  const primary = extractPrimaryArtist(track.metadata.artist, track.metadata.albumArtist).trim();
  if (primary.length === 0 || primary.toLowerCase() === "unknown artist") {
    return `track:${track.id}`;
  }
  return primary.toLowerCase();
}

function getAlbumBucketKey(track: Track): string | null {
  const trimmed = track.metadata.album?.trim().toLowerCase() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

function buildEditorialCollectionSummary(
  id: EditorialCollectionId,
  tracks: readonly Track[],
): EditorialCollection {
  const descriptor = EDITORIAL_COLLECTION_DESCRIPTORS[id];
  return {
    id: descriptor.id,
    title: descriptor.title,
    subtitle: descriptor.subtitle,
    paletteKey: descriptor.paletteKey,
    artistNames: extractFeaturedArtistNames(tracks, DEFAULT_FEATURED_ARTIST_LIMIT),
    trackCount: tracks.length,
    previewTracks: tracks.slice(0, EDITORIAL_COLLECTION_PREVIEW_LIMIT),
  };
}

function queryHeavyRotationTracks(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
  parts: ProfileTrackQueryParts,
  visibilityClauses: readonly string[],
  profileId: string,
  now: Date,
  limit: number,
): readonly Track[] {
  const thirtyDaysAgoIso = new Date(
    now.getTime() - HEAVY_ROTATION_RECENT_DAYS * MS_PER_DAY,
  ).toISOString();
  const sixtyDaysAgoIso = new Date(
    now.getTime() - HEAVY_ROTATION_WINDOW_DAYS * MS_PER_DAY,
  ).toISOString();
  const candidateLimit = Math.max(limit * 4, 160);
  const whereClauses = [...visibilityClauses, `${parts.preferenceExpr} != 'disliked'`];

  const countedPlaySql =
    "(pe.completed = 1 OR pe.listened_seconds >= ? OR (pt.duration_seconds > 0 AND pe.listened_seconds >= pt.duration_seconds * ?))";

  const sql = `
    SELECT
      ${parts.selectColumnsSql},
      COALESCE(rpe.recent_score, 0) AS recent_score,
      COALESCE(rpe.recent_play_count, 0) AS recent_play_count,
      rpe.recent_last_played_at AS recent_last_played_at
    FROM tracks t
    ${parts.joinsSql}
    LEFT JOIN (
      SELECT
        pe.track_id AS track_id,
        COALESCE(SUM(
          CASE
            WHEN ${countedPlaySql}
            THEN CASE
              WHEN pe.played_at >= ? THEN CASE WHEN pe.completed = 1 THEN 3.0 ELSE 1.8 END
              ELSE CASE WHEN pe.completed = 1 THEN 1.5 ELSE 0.9 END
            END
            ELSE 0
          END
        ), 0) AS recent_score,
        COALESCE(SUM(CASE WHEN ${countedPlaySql} THEN 1 ELSE 0 END), 0) AS recent_play_count,
        MAX(CASE WHEN ${countedPlaySql} THEN pe.played_at ELSE NULL END) AS recent_last_played_at
      FROM play_events pe
      INNER JOIN tracks pt ON pt.id = pe.track_id
      WHERE pe.profile_id = ? AND pe.played_at >= ?
      GROUP BY pe.track_id
    ) rpe ON rpe.track_id = t.id
    WHERE ${whereClauses.join(" AND ")}
      AND (COALESCE(rpe.recent_play_count, 0) > 0 OR ${parts.playCountExpr} > 0)
    ORDER BY
      (COALESCE(rpe.recent_score, 0) > 0) DESC,
      COALESCE(rpe.recent_score, 0) DESC,
      ${parts.playCountExpr} DESC,
      (${parts.preferenceExpr} = 'liked') DESC,
      COALESCE(rpe.recent_last_played_at, ${parts.lastPlayedAtExpr}) DESC,
      t.id ASC
    LIMIT ?
  `;

  const params: SQLInputValue[] = [
    ...parts.joinParams,
    PLAY_EVENT_COUNT_MIN_SECONDS,
    PLAY_EVENT_COUNT_MIN_RATIO,
    thirtyDaysAgoIso,
    PLAY_EVENT_COUNT_MIN_SECONDS,
    PLAY_EVENT_COUNT_MIN_RATIO,
    PLAY_EVENT_COUNT_MIN_SECONDS,
    PLAY_EVENT_COUNT_MIN_RATIO,
    profileId,
    sixtyDaysAgoIso,
    candidateLimit,
  ];

  const rawRows = rawClient.prepare(sql).all(...params);
  const trackRows = rawRows.map((raw) => rawRowToTrackRow(RawHeavyRotationRowSchema.parse(raw)));
  const candidates = hydrateTrackRows(db, trackRows);

  // Soft per-artist cap: max 4 per artist in top 25, max 6 overall, backfilling overflow if sparse.
  const selected: Track[] = [];
  const overflow: Track[] = [];
  const countsByArtist = new Map<string, number>();

  for (const track of candidates) {
    if (selected.length >= limit) {
      break;
    }
    const artistKey = getArtistBucketKey(track);
    const currentCount = countsByArtist.get(artistKey) ?? 0;
    const cap =
      selected.length < HEAVY_ROTATION_TOP_WINDOW
        ? HEAVY_ROTATION_TOP_WINDOW_ARTIST_CAP
        : HEAVY_ROTATION_OVERALL_ARTIST_CAP;
    if (currentCount < cap) {
      selected.push(track);
      countsByArtist.set(artistKey, currentCount + 1);
    } else {
      overflow.push(track);
    }
  }

  for (const track of overflow) {
    if (selected.length >= limit) {
      break;
    }
    selected.push(track);
  }

  return selected;
}

function queryYourEssentialsTracks(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
  parts: ProfileTrackQueryParts,
  visibilityClauses: readonly string[],
  profileId: string,
  limit: number,
): readonly Track[] {
  const candidateLimit = Math.max(limit * 8, 400);
  const whereClauses = [...visibilityClauses, `${parts.preferenceExpr} != 'disliked'`];

  const sql = `
    SELECT
      ${parts.selectColumnsSql},
      COALESCE(cpe.completed_plays, 0) AS completed_plays
    FROM tracks t
    ${parts.joinsSql}
    LEFT JOIN (
      SELECT
        pe.track_id AS track_id,
        COUNT(*) AS completed_plays
      FROM play_events pe
      WHERE pe.profile_id = ? AND pe.completed = 1
      GROUP BY pe.track_id
    ) cpe ON cpe.track_id = t.id
    WHERE ${whereClauses.join(" AND ")}
      AND (${parts.preferenceExpr} = 'liked' OR ${parts.playCountExpr} > 0)
    ORDER BY
      (${parts.preferenceExpr} = 'liked') DESC,
      ${parts.playCountExpr} DESC,
      COALESCE(cpe.completed_plays, 0) DESC,
      t.added_at DESC,
      t.id ASC
    LIMIT ?
  `;

  const params: SQLInputValue[] = [...parts.joinParams, profileId, candidateLimit];
  const rawRows = rawClient.prepare(sql).all(...params);
  const parsedRows = rawRows.map((raw) => RawEssentialsRowSchema.parse(raw));
  const completedByTrackId = new Map<string, number>();
  for (const row of parsedRows) {
    completedByTrackId.set(row.id, row.completed_plays);
  }

  const candidates = hydrateTrackRows(
    db,
    parsedRows.map((row) => rawRowToTrackRow(row)),
  );

  // Compute per-artist lifetime affinity from liked status + play count + completed plays.
  const artistAffinity = new Map<string, number>();
  for (const track of candidates) {
    const artistKey = getArtistBucketKey(track);
    const completed = completedByTrackId.get(track.id) ?? 0;
    const contribution =
      (track.preference === "liked" ? 6 : 0) + track.playCount * 1.5 + completed * 1.0;
    artistAffinity.set(artistKey, (artistAffinity.get(artistKey) ?? 0) + contribution);
  }

  const scored = candidates.map((track) => {
    const artistKey = getArtistBucketKey(track);
    const completed = completedByTrackId.get(track.id) ?? 0;
    const affinity = artistAffinity.get(artistKey) ?? 0;
    const score =
      (track.preference === "liked" ? 35 : 0) +
      Math.min(track.playCount, 50) * 2.5 +
      Math.min(completed, 50) * 1.5 +
      Math.min(affinity, 120) * 0.25;
    return { track, artistKey, score };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    if (b.track.playCount !== a.track.playCount) {
      return b.track.playCount - a.track.playCount;
    }
    const likedDiff =
      (b.track.preference === "liked" ? 1 : 0) - (a.track.preference === "liked" ? 1 : 0);
    if (likedDiff !== 0) {
      return likedDiff;
    }
    const addedDiff = b.track.addedAt.localeCompare(a.track.addedAt);
    if (addedDiff !== 0) {
      return addedDiff;
    }
    return a.track.id.localeCompare(b.track.id);
  });

  // Strict per-artist cap (max 3 tracks per artist) so one album never crowds out other defining artists.
  const selected: Track[] = [];
  const countsByArtist = new Map<string, number>();
  for (const entry of scored) {
    if (selected.length >= limit) {
      break;
    }
    const currentCount = countsByArtist.get(entry.artistKey) ?? 0;
    if (currentCount >= YOUR_ESSENTIALS_ARTIST_CAP) {
      continue;
    }
    selected.push(entry.track);
    countsByArtist.set(entry.artistKey, currentCount + 1);
  }

  return selected;
}

function queryUnheardGemsCollectionTracks(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
  parts: ProfileTrackQueryParts,
  visibilityClauses: readonly string[],
  limit: number,
): readonly Track[] {
  const candidateLimit = Math.max(limit * 5, 200);
  const whereClauses = [...visibilityClauses, `${parts.preferenceExpr} != 'disliked'`];

  const sql = `
    WITH profile_engaged AS (
      SELECT
        t.id AS track_id,
        LOWER(COALESCE(NULLIF(TRIM(t.album_artist), ''), NULLIF(TRIM(t.artist), ''), '')) AS artist_key,
        (CASE WHEN ${parts.preferenceExpr} = 'liked' THEN 6.0 ELSE 0.0 END) +
        (CASE WHEN ${parts.playCountExpr} > 20 THEN 20.0 ELSE ${parts.playCountExpr} * 1.0 END) AS engagement_score
      FROM tracks t
      ${parts.joinsSql}
      WHERE t.missing = 0
        AND ${parts.preferenceExpr} != 'disliked'
        AND (${parts.preferenceExpr} = 'liked' OR ${parts.playCountExpr} > 0)
    ),
    artist_affinity AS (
      SELECT
        artist_key,
        SUM(engagement_score) AS artist_score
      FROM profile_engaged
      WHERE artist_key != ''
      GROUP BY artist_key
    ),
    genre_affinity AS (
      SELECT
        tg.genre_normalized AS genre_normalized,
        SUM(pe.engagement_score) AS genre_score
      FROM profile_engaged pe
      INNER JOIN track_genres tg ON tg.track_id = pe.track_id
      GROUP BY tg.genre_normalized
    )
    SELECT
      ${parts.selectColumnsSql},
      COALESCE(aa.artist_score, 0) AS artist_affinity_score,
      COALESCE((
        SELECT MAX(ga.genre_score)
        FROM track_genres utg
        INNER JOIN genre_affinity ga ON ga.genre_normalized = utg.genre_normalized
        WHERE utg.track_id = t.id
      ), 0) AS genre_affinity_score
    FROM tracks t
    ${parts.joinsSql}
    LEFT JOIN artist_affinity aa
      ON aa.artist_key = LOWER(COALESCE(NULLIF(TRIM(t.album_artist), ''), NULLIF(TRIM(t.artist), ''), ''))
    WHERE ${whereClauses.join(" AND ")}
      AND ${parts.playCountExpr} = 0
    ORDER BY
      (CASE WHEN ${parts.preferenceExpr} = 'liked' THEN 40.0 ELSE 0.0 END) +
      (CASE WHEN COALESCE(aa.artist_score, 0) > 0 THEN 25.0 + MIN(COALESCE(aa.artist_score, 0), 40.0) * 0.5 ELSE 0.0 END) +
      (CASE WHEN COALESCE((
        SELECT MAX(ga.genre_score)
        FROM track_genres utg
        INNER JOIN genre_affinity ga ON ga.genre_normalized = utg.genre_normalized
        WHERE utg.track_id = t.id
      ), 0) > 0 THEN 12.0 ELSE 0.0 END) DESC,
      t.added_at DESC,
      t.id ASC
    LIMIT ?
  `;

  const params: SQLInputValue[] = [...parts.joinParams, ...parts.joinParams, candidateLimit];
  const rawRows = rawClient.prepare(sql).all(...params);
  const trackRows = rawRows.map((raw) => rawRowToTrackRow(RawUnheardGemsRowSchema.parse(raw)));
  const candidates = hydrateTrackRows(db, trackRows);

  const selected: Track[] = [];
  const overflow: Track[] = [];
  const countsByArtist = new Map<string, number>();
  const seenAlbums = new Set<string>();

  for (const track of candidates) {
    if (selected.length >= limit) {
      break;
    }
    const artistKey = getArtistBucketKey(track);
    const albumKey = getAlbumBucketKey(track);
    const artistCount = countsByArtist.get(artistKey) ?? 0;

    if (
      artistCount < UNHEARD_GEMS_PRIMARY_ARTIST_CAP &&
      (albumKey === null || !seenAlbums.has(albumKey))
    ) {
      selected.push(track);
      countsByArtist.set(artistKey, artistCount + 1);
      if (albumKey !== null) {
        seenAlbums.add(albumKey);
      }
    } else {
      overflow.push(track);
    }
  }

  for (const track of overflow) {
    if (selected.length >= limit) {
      break;
    }
    const artistKey = getArtistBucketKey(track);
    const artistCount = countsByArtist.get(artistKey) ?? 0;
    if (artistCount < UNHEARD_GEMS_FALLBACK_ARTIST_CAP) {
      selected.push(track);
      countsByArtist.set(artistKey, artistCount + 1);
    }
  }

  return selected;
}

export function queryEditorialCollection(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
  parts: ProfileTrackQueryParts,
  visibilityClauses: readonly string[],
  profileId: string,
  id: EditorialCollectionId,
  now: Date,
  limitOverride?: number,
): EditorialCollectionResult {
  const descriptor = EDITORIAL_COLLECTION_DESCRIPTORS[id];
  const limit = limitOverride ?? descriptor.defaultLimit;

  let tracks: readonly Track[];
  switch (id) {
    case "heavy-rotation":
      tracks = queryHeavyRotationTracks(
        db,
        rawClient,
        parts,
        visibilityClauses,
        profileId,
        now,
        limit,
      );
      break;
    case "your-essentials":
      tracks = queryYourEssentialsTracks(db, rawClient, parts, visibilityClauses, profileId, limit);
      break;
    case "unheard-gems":
      tracks = queryUnheardGemsCollectionTracks(db, rawClient, parts, visibilityClauses, limit);
      break;
  }

  return {
    collection: buildEditorialCollectionSummary(id, tracks),
    tracks,
  };
}

export function queryAllEditorialCollections(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
  parts: ProfileTrackQueryParts,
  visibilityClauses: readonly string[],
  profileId: string,
  now: Date,
): readonly EditorialCollection[] {
  return EDITORIAL_COLLECTION_IDS.map(
    (id) =>
      queryEditorialCollection(db, rawClient, parts, visibilityClauses, profileId, id, now)
        .collection,
  );
}
