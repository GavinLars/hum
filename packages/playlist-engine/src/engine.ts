import {
  type CleanVariantKind,
  type DjNextSetRequest,
  type DjNextSetResponse,
  type FlowOrderRequest,
  type FlowOrderResponse,
  type RadioRequest,
  type RadioResponse,
  type Track,
  VIBE_IDS,
  type VibeId,
  isVibeTagName,
} from "@hum/domain";
import type { z } from "zod";
import {
  type CompileSmartPlaylistOptions,
  type CompiledPlaylistQuery,
  type SmartPlaylistQuerySpec,
  compileSmartPlaylistQuery,
} from "./compiler.js";
import { type GenerateDjSetOptions, generateNextDjSet } from "./dj.js";
import { PlaylistEngineError } from "./errors.js";
import { computeQueueFlowOrder } from "./flow-order.js";
import { type GenerateRadioOptions, generateOwnedLibraryRadio } from "./radio.js";
import {
  RawTrackCleanVariantRowSchema,
  RawTrackGenreRowSchema,
  type RawTrackRow,
  RawTrackRowSchema,
  RawTrackTagRowSchema,
} from "./track-row.js";

const HYDRATION_CHUNK_SIZE = 500;

export interface SqlitePreparedStatement {
  all(...params: readonly (string | number)[]): unknown[];
}

export interface SqliteQueryClient {
  prepare(sql: string): SqlitePreparedStatement;
}

export interface PlaylistEngineOptions {
  readonly sqlite: SqliteQueryClient;
}

export interface PlaylistEvaluationResult {
  readonly tracks: readonly Track[];
  readonly query: CompiledPlaylistQuery;
}

export interface PlaylistEngine {
  compile(
    spec: SmartPlaylistQuerySpec,
    options?: CompileSmartPlaylistOptions,
  ): CompiledPlaylistQuery;
  evaluate(spec: SmartPlaylistQuerySpec, options?: CompileSmartPlaylistOptions): readonly Track[];
  evaluateWithQuery(
    spec: SmartPlaylistQuerySpec,
    options?: CompileSmartPlaylistOptions,
  ): PlaylistEvaluationResult;
  generateRadio(request: RadioRequest, options?: GenerateRadioOptions): RadioResponse;
  generateNextDjSet(request?: DjNextSetRequest, options?: GenerateDjSetOptions): DjNextSetResponse;
  computeFlowOrder(request: FlowOrderRequest): FlowOrderResponse;
}

function parseRows<T>(schema: z.ZodType<T>, rawRows: readonly unknown[], label: string): T[] {
  const parsedRows: T[] = [];
  for (const row of rawRows) {
    const result = schema.safeParse(row);
    if (!result.success) {
      throw new PlaylistEngineError(
        "EXECUTION_ERROR",
        `Unexpected SQLite row shape for ${label}: ${result.error.issues.map((i) => i.message).join("; ")}`,
      );
    }
    parsedRows.push(result.data);
  }
  return parsedRows;
}

function hydrateTracks(sqlite: SqliteQueryClient, rows: readonly RawTrackRow[]): readonly Track[] {
  if (rows.length === 0) {
    return [];
  }

  const trackIds = rows.map((row) => row.id);
  const genresByTrack = new Map<string, string[]>();
  const tagsByTrack = new Map<string, string[]>();
  const autoVibeSetByTrack = new Map<string, Set<VibeId>>();
  const cleanVariantKindByTrack = new Map<string, CleanVariantKind>();

  for (let start = 0; start < trackIds.length; start += HYDRATION_CHUNK_SIZE) {
    const chunk = trackIds.slice(start, start + HYDRATION_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");

    const rawGenreRows = sqlite
      .prepare(
        `SELECT track_id, genre FROM track_genres WHERE track_id IN (${placeholders}) ORDER BY position ASC, genre ASC`,
      )
      .all(...chunk);
    const genreRows = parseRows(RawTrackGenreRowSchema, rawGenreRows, "track_genres");
    for (const row of genreRows) {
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
    const tagRows = parseRows(RawTrackTagRowSchema, rawTagRows, "track_tags");
    for (const row of tagRows) {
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

    const rawVariantRows = sqlite
      .prepare(
        `SELECT cv.track_id, cv.kind FROM clean_variants cv
         WHERE cv.track_id IN (${placeholders})
           AND (cv.kind = 'generated_audio' OR EXISTS (SELECT 1 FROM tracks lt WHERE lt.id = cv.linked_track_id AND lt.missing = 0 AND lt.content_rating != 'explicit'))`,
      )
      .all(...chunk);
    const variantRows = parseRows(RawTrackCleanVariantRowSchema, rawVariantRows, "clean_variants");
    for (const row of variantRows) {
      cleanVariantKindByTrack.set(row.track_id, row.kind);
    }
  }

  return rows.map((row) => ({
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
}

export function createPlaylistEngine(options: PlaylistEngineOptions): PlaylistEngine {
  if (
    options === null ||
    typeof options !== "object" ||
    options.sqlite === null ||
    typeof options.sqlite !== "object" ||
    typeof options.sqlite.prepare !== "function"
  ) {
    throw new PlaylistEngineError(
      "VALIDATION_ERROR",
      "createPlaylistEngine requires a valid SqliteQueryClient",
    );
  }

  const { sqlite } = options;

  function evaluateWithQuery(
    spec: SmartPlaylistQuerySpec,
    compileOptions?: CompileSmartPlaylistOptions,
  ): PlaylistEvaluationResult {
    const query = compileSmartPlaylistQuery(spec, compileOptions);
    try {
      const rawRows = sqlite.prepare(query.sql).all(...query.params);
      const trackRows = parseRows(RawTrackRowSchema, rawRows, "tracks");
      const tracks = hydrateTracks(sqlite, trackRows);
      return { tracks, query };
    } catch (err) {
      if (err instanceof PlaylistEngineError) {
        throw err;
      }
      throw new PlaylistEngineError(
        "EXECUTION_ERROR",
        `Failed to execute SmartPlaylist query: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
  }

  return {
    compile(
      spec: SmartPlaylistQuerySpec,
      compileOptions?: CompileSmartPlaylistOptions,
    ): CompiledPlaylistQuery {
      return compileSmartPlaylistQuery(spec, compileOptions);
    },

    evaluate(
      spec: SmartPlaylistQuerySpec,
      compileOptions?: CompileSmartPlaylistOptions,
    ): readonly Track[] {
      return evaluateWithQuery(spec, compileOptions).tracks;
    },

    evaluateWithQuery,

    generateRadio(request: RadioRequest, radioOptions?: GenerateRadioOptions): RadioResponse {
      return generateOwnedLibraryRadio(sqlite, request, radioOptions);
    },

    generateNextDjSet(
      request?: DjNextSetRequest,
      djOptions?: GenerateDjSetOptions,
    ): DjNextSetResponse {
      return generateNextDjSet(sqlite, request, djOptions);
    },

    computeFlowOrder(request: FlowOrderRequest): FlowOrderResponse {
      return computeQueueFlowOrder(sqlite, request);
    },
  };
}
