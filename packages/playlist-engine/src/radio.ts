import {
  type CleanVariantKind,
  DEFAULT_PROFILE_ID,
  DEFAULT_RADIO_LIMIT,
  EXCLUDED_SEASONAL_GENRE_TERMS,
  type RadioRequest,
  RadioRequestSchema,
  type RadioResponse,
  type Track,
  VIBE_IDS,
  type VibeId,
  extractPrimaryArtist,
  getTrackVibeIds,
  isVibeTagName,
} from "@hum/domain";
import { z } from "zod";
import type { SqliteQueryClient } from "./engine.js";
import { PlaylistEngineError } from "./errors.js";
import {
  type RadioAudioProfile,
  type RadioCandidate,
  buildRadioReason,
  buildRadioSeedProfile,
  normalizeRadioText,
  scoreRadioCandidate,
  selectSpacedRadioCandidates,
} from "./radio-scoring.js";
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

export interface GenerateRadioOptions {
  /** When true, hides un-liked live recordings matching the Profile's Hide Live Recordings setting. */
  readonly hideLiveRecordings?: boolean | undefined;
  /** When true, excludes un-cleaned explicit tracks matching the Profile's FamilyMode setting. */
  readonly familyMode?: boolean | undefined;
  /** Profile ID scoping Preference and PlayEvent counts. Defaults to `DEFAULT_PROFILE_ID`. */
  readonly profileId?: string | undefined;
}

const GenerateRadioOptionsSchema: z.ZodType<GenerateRadioOptions> = z.strictObject({
  hideLiveRecordings: z.boolean().optional(),
  familyMode: z.boolean().optional(),
  profileId: z.string().trim().min(1).max(200).optional(),
});

const RawAudioAnalysisRowSchema = z.strictObject({
  track_id: z.string(),
  integrated_lufs: z.number(),
  hz60: z.number(),
  hz230: z.number(),
  hz910: z.number(),
  hz3600: z.number(),
  hz14000: z.number(),
});

const AUDIO_ANALYSIS_SELECT_COLUMNS: string = Object.keys(RawAudioAnalysisRowSchema.shape)
  .map((column) => `a.${column}`)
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

function hydrateTrackRows(
  sqlite: SqliteQueryClient,
  rows: readonly RawTrackRow[],
): {
  readonly tracks: readonly Track[];
  readonly audioByTrackId: ReadonlyMap<string, RadioAudioProfile>;
} {
  if (rows.length === 0) {
    return { tracks: [], audioByTrackId: new Map() };
  }

  const trackIds = rows.map((row) => row.id);
  const genresByTrack = new Map<string, string[]>();
  const tagsByTrack = new Map<string, string[]>();
  const autoVibeSetByTrack = new Map<string, Set<VibeId>>();
  const audioByTrackId = new Map<string, RadioAudioProfile>();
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

    const rawAudioRows = sqlite
      .prepare(
        `SELECT ${AUDIO_ANALYSIS_SELECT_COLUMNS} FROM track_audio_analysis a WHERE a.track_id IN (${placeholders})`,
      )
      .all(...chunk);
    for (const row of parseStrictRows(
      RawAudioAnalysisRowSchema,
      rawAudioRows,
      "track_audio_analysis",
    )) {
      audioByTrackId.set(row.track_id, {
        integratedLufs: row.integrated_lufs,
        bands: [row.hz60, row.hz230, row.hz910, row.hz3600, row.hz14000],
      });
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

  const tracks: Track[] = rows.map((row) => ({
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
      genres: genresByTrack.get(row.id) ?? [],
    },
    preference: row.preference,
    tags: tagsByTrack.get(row.id) ?? [],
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
  }));

  return { tracks, audioByTrackId };
}

function fetchSeedTrackRows(
  sqlite: SqliteQueryClient,
  request: RadioRequest,
  parts: ProfilePlaylistTrackSql,
): RawTrackRow[] {
  const { seed } = request;
  switch (seed.kind) {
    case "track": {
      const raw = sqlite
        .prepare(
          `SELECT ${parts.selectColumnsSql} FROM tracks t ${parts.joinsSql} WHERE t.id = ? AND t.missing = 0`,
        )
        .all(...parts.joinParams, seed.trackId);
      const rows = parseStrictRows(RawTrackRowSchema, raw, "tracks");
      if (rows.length === 0) {
        throw new PlaylistEngineError("NOT_FOUND", `Seed Track "${seed.trackId}" not found`);
      }
      return rows;
    }
    case "artist": {
      const raw = sqlite
        .prepare(
          `SELECT ${parts.selectColumnsSql} FROM tracks t ${parts.joinsSql} WHERE t.missing = 0 AND ${parts.preferenceExpr} != 'disliked' AND hum_primary_artist(t.artist, t.album_artist) = ? COLLATE NOCASE ORDER BY ${parts.playCountExpr} DESC, t.id ASC LIMIT 120`,
        )
        .all(...parts.joinParams, seed.artist);
      const rows = parseStrictRows(RawTrackRowSchema, raw, "tracks");
      if (rows.length === 0) {
        throw new PlaylistEngineError("NOT_FOUND", `No tracks found for artist "${seed.artist}"`);
      }
      return rows;
    }
    case "album": {
      const params: (string | number)[] = [...parts.joinParams, seed.album];
      let where = `t.missing = 0 AND ${parts.preferenceExpr} != 'disliked' AND t.album = ? COLLATE NOCASE`;
      if (seed.albumArtist !== undefined && seed.albumArtist.length > 0) {
        where += " AND hum_primary_artist(t.artist, t.album_artist) = ? COLLATE NOCASE";
        params.push(seed.albumArtist);
      }
      const raw = sqlite
        .prepare(
          `SELECT ${parts.selectColumnsSql} FROM tracks t ${parts.joinsSql} WHERE ${where} ORDER BY COALESCE(t.disc_number, 1) ASC, COALESCE(t.track_number, 9999) ASC, t.id ASC LIMIT 120`,
        )
        .all(...params);
      const rows = parseStrictRows(RawTrackRowSchema, raw, "tracks");
      if (rows.length === 0) {
        throw new PlaylistEngineError("NOT_FOUND", `No tracks found for album "${seed.album}"`);
      }
      return rows;
    }
  }
}

function fetchCandidateTrackRows(
  sqlite: SqliteQueryClient,
  parts: ProfilePlaylistTrackSql,
  excludeTrackIds: readonly string[],
  isSeasonalSeed: boolean,
  hideLiveRecordings: boolean,
  familyMode: boolean,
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

  if (!isSeasonalSeed && EXCLUDED_SEASONAL_GENRE_TERMS.length > 0) {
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

/**
 * Generates an owned-library Radio / Autoplay continuation queue from a canonical `RadioSeed`.
 * Strictly parameterized SQL + deterministic multi-signal scoring + artist-spacing.
 */
export function generateOwnedLibraryRadio(
  sqlite: SqliteQueryClient,
  rawRequest: RadioRequest,
  options?: GenerateRadioOptions,
): RadioResponse {
  const parsed = RadioRequestSchema.safeParse(rawRequest);
  if (!parsed.success) {
    throw new PlaylistEngineError(
      "VALIDATION_ERROR",
      `Invalid Radio request: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    );
  }

  const parsedOptions = GenerateRadioOptionsSchema.safeParse(options ?? {});
  if (!parsedOptions.success) {
    throw new PlaylistEngineError(
      "VALIDATION_ERROR",
      `Invalid Radio options: ${parsedOptions.error.issues.map((i) => i.message).join("; ")}`,
    );
  }

  const request = parsed.data;
  const limit = request.limit ?? DEFAULT_RADIO_LIMIT;
  const mode = request.mode ?? "balanced";
  const hideLiveRecordings = parsedOptions.data.hideLiveRecordings ?? false;
  const familyMode = parsedOptions.data.familyMode ?? false;
  const profileId = parsedOptions.data.profileId ?? DEFAULT_PROFILE_ID;
  const parts = buildPlaylistTrackSelectSql(profileId);

  try {
    const seedRows = fetchSeedTrackRows(sqlite, request, parts);
    const hydratedSeed = hydrateTrackRows(sqlite, seedRows);
    const seedProfile = buildRadioSeedProfile(
      request.seed,
      hydratedSeed.tracks,
      hydratedSeed.audioByTrackId,
    );

    const excludeSet = new Set<string>(request.excludeTrackIds ?? []);
    if (request.seed.kind === "track") {
      excludeSet.add(request.seed.trackId);
    }

    const candidateRows = fetchCandidateTrackRows(
      sqlite,
      parts,
      [...excludeSet],
      seedProfile.isSeasonalSeed,
      hideLiveRecordings,
      familyMode,
    );
    const hydratedCandidates = hydrateTrackRows(sqlite, candidateRows);

    const candidates: RadioCandidate[] = hydratedCandidates.tracks.map((track) => ({
      track,
      primaryArtistNormalized: normalizeRadioText(
        extractPrimaryArtist(track.metadata.artist, track.metadata.albumArtist),
      ),
      normalizedGenres: track.metadata.genres.map((g) => normalizeRadioText(g)).filter(Boolean),
      vibes: getTrackVibeIds(track.tags),
      audioProfile: hydratedCandidates.audioByTrackId.get(track.id) ?? null,
    }));

    const scored = candidates.map((candidate) => scoreRadioCandidate(candidate, seedProfile, mode));
    const selected = selectSpacedRadioCandidates(scored, seedProfile, limit);
    const tracks = selected.map((item) => item.candidate.track);
    const reason = buildRadioReason(seedProfile, selected);

    return {
      tracks,
      reason,
      seed: request.seed,
      mode,
    };
  } catch (err) {
    if (err instanceof PlaylistEngineError) {
      throw err;
    }
    throw new PlaylistEngineError(
      "EXECUTION_ERROR",
      `Failed to generate owned-library Radio: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
}
