import { randomUUID } from "node:crypto";
import {
  type AudioFeatures,
  AudioFeaturesSchema,
  type CleanVariantKind,
  DEFAULT_PROFILE_ID,
  DjChapterKindSchema,
  DjFeedbackEventSchema,
  type DjNextSetRequest,
  DjNextSetRequestSchema,
  type DjNextSetResponse,
  type DjSet,
  EXCLUDED_SEASONAL_GENRE_TERMS,
  type FlowOrderTrackInput,
  type Track,
  VIBE_IDS,
  type VibeId,
  VibeIdSchema,
  computeFlowOrder,
  getTrackVibeIds,
  isVibeTagName,
} from "@hum/domain";
import { z } from "zod";
import {
  type DjCandidate,
  type DjFeedbackSignalRow,
  type DjProfileContext,
  type DjTrackPlayStats,
  buildDjFeedbackWeights,
  derivePrimaryArtistName,
  normalizeDjKey,
  selectBestDjChapter,
} from "./dj-scoring.js";
import type { SqliteQueryClient } from "./engine.js";
import { PlaylistEngineError } from "./errors.js";
import {
  type ProfilePlaylistTrackSql,
  RawTrackCleanVariantRowSchema,
  RawTrackGenreRowSchema,
  type RawTrackRow,
  RawTrackRowSchema,
  RawTrackTagRowSchema,
  buildPlaylistTrackSelectSql,
} from "./track-row.js";

const HYDRATION_CHUNK_SIZE = 500;
const RECENT_FEEDBACK_LIMIT = 200;
const RECENT_PLAY_WINDOW_DAYS = 30;
const MS_PER_DAY = 86_400_000;

export interface GenerateDjSetOptions {
  /** Profile ID scoping Preference, PlayEvent, and dj_feedback signals. Defaults to `DEFAULT_PROFILE_ID`. */
  readonly profileId?: string | undefined;
  /** When true, hides un-liked live recordings matching the Profile's Hide Live Recordings setting. */
  readonly hideLiveRecordings?: boolean | undefined;
  /** When true, excludes un-cleaned explicit tracks matching the Profile's FamilyMode setting. */
  readonly familyMode?: boolean | undefined;
  /** Optional clock override for deterministic tests. */
  readonly now?: (() => Date) | undefined;
}

const GenerateDjSetOptionsSchema = z.strictObject({
  profileId: z.string().trim().min(1).max(200).optional(),
  hideLiveRecordings: z.boolean().optional(),
  familyMode: z.boolean().optional(),
});

const RawDjAudioRowSchema = z.strictObject({
  track_id: z.string(),
  integrated_lufs: z.number(),
  loudness_analyzed: z.union([z.literal(0), z.literal(1)]),
  bpm: z.number().nullable(),
  musical_key: z.string().nullable(),
  energy: z.number().nullable(),
  valence: z.number().nullable(),
  intro_silence_ms: z.number().nullable(),
  outro_silence_ms: z.number().nullable(),
  features_source: z.string().nullable(),
});

const RawDjPlayEventSummaryRowSchema = z.strictObject({
  track_id: z.string(),
  completed_count: z.number(),
  recent_play_count: z.number(),
  last_played_at: z.string().nullable(),
});

const RawDjFeedbackRowSchema = z.strictObject({
  chapter_kind: DjChapterKindSchema,
  vibe_slug: VibeIdSchema.nullable(),
  artist: z.string().nullable(),
  genre: z.string().nullable(),
  track_id: z.string().nullable(),
  event: DjFeedbackEventSchema,
  created_at: z.string(),
});

const RawSuppressedVibeOverrideRowSchema = z.strictObject({
  track_id: z.string(),
  vibe_slug: VibeIdSchema,
});

const RawAnchorTrackRowSchema = z.strictObject({
  id: z.string(),
  artist: z.string().nullable(),
  album_artist: z.string().nullable(),
});

const DJ_AUDIO_SELECT_COLUMNS: string = Object.keys(RawDjAudioRowSchema.shape)
  .map((column) => `a.${column}`)
  .join(", ");

const DJ_FEEDBACK_SELECT_COLUMNS: string = Object.keys(RawDjFeedbackRowSchema.shape)
  .map((column) => `f.${column}`)
  .join(", ");

const ANCHOR_TRACK_SELECT_COLUMNS: string = Object.keys(RawAnchorTrackRowSchema.shape)
  .map((column) => `t.${column}`)
  .join(", ");

function parseStrictRows<T>(schema: z.ZodType<T>, rawRows: readonly unknown[], label: string): T[] {
  const parsed: T[] = [];
  for (const row of rawRows) {
    const result = schema.safeParse(row);
    if (!result.success) {
      throw new PlaylistEngineError(
        "EXECUTION_ERROR",
        `Unexpected SQLite row shape for ${label}: ${result.error.issues.map((i) => i.message).join("; ")}`,
      );
    }
    parsed.push(result.data);
  }
  return parsed;
}

function parseRowAudioFeatures(row: z.infer<typeof RawDjAudioRowSchema>): AudioFeatures | null {
  const hasAnyFeatureValue =
    row.features_source !== null ||
    row.bpm !== null ||
    row.musical_key !== null ||
    row.energy !== null ||
    row.valence !== null ||
    row.intro_silence_ms !== null ||
    row.outro_silence_ms !== null;

  if (!hasAnyFeatureValue) {
    return null;
  }

  const parsed = AudioFeaturesSchema.safeParse({
    bpm: row.bpm,
    musicalKey: row.musical_key,
    energy: row.energy,
    valence: row.valence,
    introSilenceMs: row.intro_silence_ms,
    outroSilenceMs: row.outro_silence_ms,
    featuresSource: row.features_source ?? "heuristic",
  });
  return parsed.success ? parsed.data : null;
}

function fetchEligibleTrackRows(
  sqlite: SqliteQueryClient,
  parts: ProfilePlaylistTrackSql,
  excludeTrackIds: readonly string[],
  hideLiveRecordings: boolean,
  familyMode: boolean,
  excludeSeasonal: boolean,
): RawTrackRow[] {
  const conditions: string[] = ["t.missing = 0", `${parts.preferenceExpr} != 'disliked'`];
  const params: (string | number)[] = [...parts.joinParams];

  if (hideLiveRecordings) {
    conditions.push(
      `(${parts.preferenceExpr} = 'liked' OR hum_is_live_recording(t.title, t.album) = 0)`,
    );
  }

  if (familyMode) {
    conditions.push(
      "(t.content_rating != ? OR EXISTS (SELECT 1 FROM clean_variants cv WHERE cv.track_id = t.id AND (cv.kind = 'generated_audio' OR EXISTS (SELECT 1 FROM tracks lt WHERE lt.id = cv.linked_track_id AND lt.missing = 0 AND lt.content_rating != ?))))",
    );
    params.push("explicit", "explicit");
  }

  if (excludeTrackIds.length > 0) {
    const placeholders = excludeTrackIds.map(() => "?").join(", ");
    conditions.push(`t.id NOT IN (${placeholders})`);
    params.push(...excludeTrackIds);
  }

  if (excludeSeasonal && EXCLUDED_SEASONAL_GENRE_TERMS.length > 0) {
    const seasonalLikes = EXCLUDED_SEASONAL_GENRE_TERMS.map(() => "tg.genre_normalized LIKE ?");
    conditions.push(
      `NOT EXISTS (SELECT 1 FROM track_genres tg WHERE tg.track_id = t.id AND (${seasonalLikes.join(" OR ")}))`,
    );
    for (const term of EXCLUDED_SEASONAL_GENRE_TERMS) {
      params.push(`%${term}%`);
    }
  }

  const sql = `SELECT ${parts.selectColumnsSql} FROM tracks t ${parts.joinsSql} WHERE ${conditions.join(" AND ")} ORDER BY t.id ASC`;
  const raw = sqlite.prepare(sql).all(...params);
  return parseStrictRows(RawTrackRowSchema, raw, "tracks");
}

function fetchProfilePlayStats(
  sqlite: SqliteQueryClient,
  profileId: string,
  recentCutoffIso: string,
): ReadonlyMap<string, DjTrackPlayStats> {
  const raw = sqlite
    .prepare(
      `SELECT
        pe.track_id AS track_id,
        COALESCE(SUM(CASE WHEN pe.completed = 1 THEN 1 ELSE 0 END), 0) AS completed_count,
        COALESCE(SUM(CASE WHEN pe.played_at >= ? THEN 1 ELSE 0 END), 0) AS recent_play_count,
        MAX(pe.played_at) AS last_played_at
      FROM play_events pe
      WHERE pe.profile_id = ?
      GROUP BY pe.track_id`,
    )
    .all(recentCutoffIso, profileId);

  const map = new Map<string, DjTrackPlayStats>();
  for (const row of parseStrictRows(RawDjPlayEventSummaryRowSchema, raw, "play_events")) {
    const parsedMs = row.last_played_at !== null ? Date.parse(row.last_played_at) : Number.NaN;
    map.set(row.track_id, {
      completedCount: row.completed_count,
      recentPlayCount: row.recent_play_count,
      lastPlayedAtMs: Number.isFinite(parsedMs) ? parsedMs : null,
    });
  }
  return map;
}

function fetchRecentDjFeedback(
  sqlite: SqliteQueryClient,
  profileId: string,
): readonly DjFeedbackSignalRow[] {
  const raw = sqlite
    .prepare(
      `SELECT ${DJ_FEEDBACK_SELECT_COLUMNS}
       FROM dj_feedback f
       WHERE f.profile_id = ?
       ORDER BY f.created_at DESC, f.id DESC
       LIMIT ?`,
    )
    .all(profileId, RECENT_FEEDBACK_LIMIT);

  return parseStrictRows(RawDjFeedbackRowSchema, raw, "dj_feedback").map((row) => ({
    chapterKind: row.chapter_kind,
    vibeSlug: row.vibe_slug,
    artist: row.artist,
    genre: row.genre,
    trackId: row.track_id,
    event: row.event,
    createdAt: row.created_at,
  }));
}

function fetchAnchorFlowInput(
  sqlite: SqliteQueryClient,
  anchorTrackId: string,
): FlowOrderTrackInput | null {
  const rawTrack = sqlite
    .prepare(`SELECT ${ANCHOR_TRACK_SELECT_COLUMNS} FROM tracks t WHERE t.id = ?`)
    .all(anchorTrackId);
  const trackRows = parseStrictRows(RawAnchorTrackRowSchema, rawTrack, "tracks");
  const trackRow = trackRows[0];
  if (!trackRow) {
    return null;
  }

  const rawGenres = sqlite
    .prepare(
      "SELECT track_id, genre FROM track_genres WHERE track_id = ? ORDER BY position ASC, genre ASC",
    )
    .all(anchorTrackId);
  const genres = parseStrictRows(RawTrackGenreRowSchema, rawGenres, "track_genres").map(
    (r) => r.genre,
  );

  const rawAudio = sqlite
    .prepare(`SELECT ${DJ_AUDIO_SELECT_COLUMNS} FROM track_audio_analysis a WHERE a.track_id = ?`)
    .all(anchorTrackId);
  const audioRow = parseStrictRows(RawDjAudioRowSchema, rawAudio, "track_audio_analysis")[0];

  return {
    id: trackRow.id,
    artist: trackRow.artist,
    albumArtist: trackRow.album_artist,
    genres,
    integratedLufs: audioRow && audioRow.loudness_analyzed === 1 ? audioRow.integrated_lufs : null,
    audioFeatures: audioRow ? parseRowAudioFeatures(audioRow) : null,
  };
}

function hydrateDjCandidates(
  sqlite: SqliteQueryClient,
  rows: readonly RawTrackRow[],
  playStatsByTrackId: ReadonlyMap<string, DjTrackPlayStats>,
): readonly DjCandidate[] {
  if (rows.length === 0) {
    return [];
  }

  const trackIds = rows.map((row) => row.id);
  const genresByTrack = new Map<string, string[]>();
  const tagsByTrack = new Map<string, string[]>();
  const autoVibeSetByTrack = new Map<string, Set<VibeId>>();
  const suppressedVibesByTrack = new Map<string, Set<VibeId>>();
  const audioFeaturesByTrack = new Map<string, AudioFeatures>();
  const lufsByTrack = new Map<string, number>();
  const cleanVariantKindByTrack = new Map<string, CleanVariantKind>();

  for (let start = 0; start < trackIds.length; start += HYDRATION_CHUNK_SIZE) {
    const chunk = trackIds.slice(start, start + HYDRATION_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");

    const rawGenreRows = sqlite
      .prepare(
        `SELECT track_id, genre FROM track_genres WHERE track_id IN (${placeholders}) ORDER BY position ASC, genre ASC`,
      )
      .all(...chunk);
    for (const row of parseStrictRows(RawTrackGenreRowSchema, rawGenreRows, "track_genres")) {
      const list = genresByTrack.get(row.track_id);
      if (list) {
        list.push(row.genre);
      } else {
        genresByTrack.set(row.track_id, [row.genre]);
      }
    }

    const rawTagRows = sqlite
      .prepare(
        `SELECT tt.track_id, tag.name AS tag_name, tt.source AS tag_source FROM track_tags tt INNER JOIN tags tag ON tag.id = tt.tag_id WHERE tt.track_id IN (${placeholders}) ORDER BY tag.name ASC`,
      )
      .all(...chunk);
    for (const row of parseStrictRows(RawTrackTagRowSchema, rawTagRows, "track_tags")) {
      const list = tagsByTrack.get(row.track_id);
      if (list) {
        list.push(row.tag_name);
      } else {
        tagsByTrack.set(row.track_id, [row.tag_name]);
      }
      if (row.tag_source === "auto" && isVibeTagName(row.tag_name)) {
        let autoSet = autoVibeSetByTrack.get(row.track_id);
        if (!autoSet) {
          autoSet = new Set<VibeId>();
          autoVibeSetByTrack.set(row.track_id, autoSet);
        }
        autoSet.add(row.tag_name);
      }
    }

    const rawSuppressedRows = sqlite
      .prepare(
        `SELECT track_id, vibe_slug FROM track_vibe_overrides WHERE state = 'suppressed' AND track_id IN (${placeholders})`,
      )
      .all(...chunk);
    for (const row of parseStrictRows(
      RawSuppressedVibeOverrideRowSchema,
      rawSuppressedRows,
      "track_vibe_overrides",
    )) {
      let suppressedSet = suppressedVibesByTrack.get(row.track_id);
      if (!suppressedSet) {
        suppressedSet = new Set<VibeId>();
        suppressedVibesByTrack.set(row.track_id, suppressedSet);
      }
      suppressedSet.add(row.vibe_slug);
    }

    const rawAudioRows = sqlite
      .prepare(
        `SELECT ${DJ_AUDIO_SELECT_COLUMNS} FROM track_audio_analysis a WHERE a.track_id IN (${placeholders})`,
      )
      .all(...chunk);
    for (const row of parseStrictRows(RawDjAudioRowSchema, rawAudioRows, "track_audio_analysis")) {
      if (row.loudness_analyzed === 1) {
        lufsByTrack.set(row.track_id, row.integrated_lufs);
      }
      const features = parseRowAudioFeatures(row);
      if (features) {
        audioFeaturesByTrack.set(row.track_id, features);
      }
    }

    const rawVariantRows = sqlite
      .prepare(
        `SELECT cv.track_id, cv.kind FROM clean_variants cv
         WHERE cv.track_id IN (${placeholders})
           AND (cv.kind = 'generated_audio' OR EXISTS (SELECT 1 FROM tracks lt WHERE lt.id = cv.linked_track_id AND lt.missing = 0 AND lt.content_rating != 'explicit'))`,
      )
      .all(...chunk);
    for (const row of parseStrictRows(
      RawTrackCleanVariantRowSchema,
      rawVariantRows,
      "clean_variants",
    )) {
      cleanVariantKindByTrack.set(row.track_id, row.kind);
    }
  }

  return rows.map((row) => {
    const genres = genresByTrack.get(row.id) ?? [];
    const tags = tagsByTrack.get(row.id) ?? [];
    const suppressed = suppressedVibesByTrack.get(row.id);
    const vibes = getTrackVibeIds(tags).filter((vibeId) => !suppressed?.has(vibeId));
    const track: Track = {
      id: row.id,
      libraryRootId: row.library_root_id,
      relativePath: row.relative_path,
      contentHash: row.content_hash,
      artworkHash: row.artwork_hash,
      codec: row.codec,
      bitrateKbps: row.bitrate_kbps,
      durationSeconds: row.duration_seconds,
      sizeBytes: row.size_bytes,
      mtimeMs: row.mtime_ms,
      metadata: {
        title: row.title,
        artist: row.artist,
        album: row.album,
        albumArtist: row.album_artist,
        discNumber: row.disc_number,
        trackNumber: row.track_number,
        year: row.year,
        genres,
      },
      preference: row.preference,
      tags,
      ...(autoVibeSetByTrack.has(row.id)
        ? {
            autoVibeIds: VIBE_IDS.filter((vibeId) => autoVibeSetByTrack.get(row.id)?.has(vibeId)),
          }
        : {}),
      playCount: row.play_count,
      addedAt: row.added_at,
      updatedAt: row.updated_at,
      missing: row.missing === 1,
      contentRating: row.content_rating,
      contentRatingSource: row.content_rating_source,
      cleanVariantKind: cleanVariantKindByTrack.get(row.id) ?? null,
    };

    const primaryArtist = derivePrimaryArtistName(track);
    const displayGenres: string[] = [];
    const normalizedGenres: string[] = [];
    const seenGenres = new Set<string>();
    for (const g of genres) {
      const trimmed = g.trim();
      const norm = normalizeDjKey(trimmed);
      if (norm.length > 0 && !seenGenres.has(norm)) {
        seenGenres.add(norm);
        displayGenres.push(trimmed);
        normalizedGenres.push(norm);
      }
    }

    const addedAtMs = Date.parse(track.addedAt);
    return {
      track,
      primaryArtist,
      primaryArtistNormalized: normalizeDjKey(primaryArtist),
      normalizedGenres,
      displayGenres,
      vibes,
      audioFeatures: audioFeaturesByTrack.get(row.id) ?? null,
      integratedLufs: lufsByTrack.get(row.id) ?? null,
      playStats: playStatsByTrackId.get(row.id) ?? {
        completedCount: 0,
        recentPlayCount: 0,
        lastPlayedAtMs: null,
      },
      addedAtMs: Number.isFinite(addedAtMs) ? addedAtMs : 0,
    };
  });
}

/**
 * Generates the next `Profile`-scoped adaptive `hum` DJ chapter (`DjSet`) of 3–5 tracks
 * sequenced via `FlowOrder`, honoring day-1 `PlayEvent`/`Preference`/`Vibe`/`AudioFeatures`
 * signals, ongoing `dj_feedback` weights, cold-start profiles, and fail-closed
 * `FamilyMode` + `Hide Live Recordings` guards.
 */
export function generateNextDjSet(
  sqlite: SqliteQueryClient,
  rawRequest: DjNextSetRequest = {},
  options: GenerateDjSetOptions = {},
): DjNextSetResponse {
  const parsedRequest = DjNextSetRequestSchema.safeParse(rawRequest);
  if (!parsedRequest.success) {
    throw new PlaylistEngineError(
      "VALIDATION_ERROR",
      `Invalid DJ next-set request: ${parsedRequest.error.issues.map((i) => i.message).join("; ")}`,
    );
  }

  const { now, ...serializableOptions } = options;
  const parsedOptions = GenerateDjSetOptionsSchema.safeParse(serializableOptions);
  if (!parsedOptions.success) {
    throw new PlaylistEngineError(
      "VALIDATION_ERROR",
      `Invalid DJ next-set options: ${parsedOptions.error.issues.map((i) => i.message).join("; ")}`,
    );
  }

  const request = parsedRequest.data;
  const profileId = parsedOptions.data.profileId ?? DEFAULT_PROFILE_ID;
  const hideLiveRecordings = parsedOptions.data.hideLiveRecordings ?? false;
  const familyMode = parsedOptions.data.familyMode ?? false;
  const nowDate = now ? now() : new Date();
  const nowMs = nowDate.getTime();
  const localHour = request.localHour ?? nowDate.getHours();
  const recentTrackIds = [...new Set(request.recentTrackIds ?? [])];
  const recentChapterKinds = request.recentChapterKinds ?? [];
  const pivotRequested = request.pivotRequested ?? false;
  const parts = buildPlaylistTrackSelectSql(profileId);

  try {
    let candidateRows = fetchEligibleTrackRows(
      sqlite,
      parts,
      recentTrackIds,
      hideLiveRecordings,
      familyMode,
      true,
    );
    // Fallback to include seasonal tracks only if the non-seasonal pool is too sparse.
    if (candidateRows.length < 3) {
      const withSeasonal = fetchEligibleTrackRows(
        sqlite,
        parts,
        recentTrackIds,
        hideLiveRecordings,
        familyMode,
        false,
      );
      if (withSeasonal.length > candidateRows.length) {
        candidateRows = withSeasonal;
      }
    }

    if (candidateRows.length === 0) {
      const emptySet: DjSet = {
        setId: randomUUID(),
        kind: "fresh_additions",
        headline: "hum DJ",
        subtitle: "No eligible tracks available right now",
        trackIds: [],
      };
      return { set: emptySet, tracks: [] };
    }

    const recentCutoffIso = new Date(nowMs - RECENT_PLAY_WINDOW_DAYS * MS_PER_DAY).toISOString();
    const playStatsByTrackId = fetchProfilePlayStats(sqlite, profileId, recentCutoffIso);
    const feedbackRows = fetchRecentDjFeedback(sqlite, profileId);
    const weights = buildDjFeedbackWeights(feedbackRows);
    const candidates = hydrateDjCandidates(sqlite, candidateRows, playStatsByTrackId);

    const totalProfilePlays = candidates.reduce((sum, c) => sum + c.track.playCount, 0);
    const likedTrackCount = candidates.filter((c) => c.track.preference === "liked").length;
    const profileContext: DjProfileContext = {
      totalProfilePlays,
      likedTrackCount,
      feedbackCount: feedbackRows.length,
      isColdStart:
        totalProfilePlays === 0 &&
        playStatsByTrackId.size === 0 &&
        likedTrackCount === 0 &&
        feedbackRows.length === 0,
      nowMs,
    };

    const chosen = selectBestDjChapter(candidates, weights, profileContext, {
      localHour,
      recentChapterKinds,
      pivotRequested,
      previousChapterKind: request.previousChapterKind,
      previousVibeSlug: request.previousVibeSlug,
    });

    if (!chosen || chosen.candidates.length === 0) {
      const emptySet: DjSet = {
        setId: randomUUID(),
        kind: "fresh_additions",
        headline: "hum DJ",
        subtitle: "No eligible tracks available right now",
        trackIds: [],
      };
      return { set: emptySet, tracks: [] };
    }

    const candidateById = new Map(chosen.candidates.map((c) => [c.track.id, c]));
    const flowInputs: FlowOrderTrackInput[] = chosen.candidates.map((c) => ({
      id: c.track.id,
      artist: c.track.metadata.artist,
      albumArtist: c.track.metadata.albumArtist,
      genres: c.track.metadata.genres,
      integratedLufs: c.integratedLufs,
      audioFeatures: c.audioFeatures,
    }));

    const anchorInput =
      request.anchorTrackId && !candidateById.has(request.anchorTrackId)
        ? fetchAnchorFlowInput(sqlite, request.anchorTrackId)
        : null;

    const flowResult = computeFlowOrder(anchorInput ? [anchorInput, ...flowInputs] : flowInputs, {
      ...(anchorInput ? { anchorTrackId: anchorInput.id } : {}),
      mode: chosen.flowMode,
    });

    const orderedTrackIds = flowResult.trackIds.filter((id) => candidateById.has(id));
    const orderedTracks: Track[] = [];
    for (const id of orderedTrackIds) {
      const item = candidateById.get(id);
      if (item) {
        orderedTracks.push(item.track);
      }
    }

    const set: DjSet = {
      setId: randomUUID(),
      kind: chosen.kind,
      headline: chosen.headline,
      subtitle: chosen.subtitle,
      ...(chosen.vibeSlug !== undefined ? { vibeSlug: chosen.vibeSlug } : {}),
      trackIds: orderedTracks.map((t) => t.id),
    };

    return {
      set,
      tracks: orderedTracks,
    };
  } catch (err) {
    if (err instanceof PlaylistEngineError) {
      throw err;
    }
    throw new PlaylistEngineError(
      "EXECUTION_ERROR",
      `Failed to generate DJ set: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
}
