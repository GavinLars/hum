import {
  type AudioFeatures,
  AudioFeaturesSchema,
  type FlowOrderRequest,
  FlowOrderRequestSchema,
  type FlowOrderResponse,
  type FlowOrderTrackInput,
  computeFlowOrder,
} from "@hum/domain";
import { z } from "zod";
import type { SqliteQueryClient } from "./engine.js";
import { PlaylistEngineError } from "./errors.js";
import { RawTrackGenreRowSchema } from "./track-row.js";

const QUERY_CHUNK_SIZE = 500;

const RawFlowTrackRowSchema = z.strictObject({
  id: z.string(),
  artist: z.string().nullable(),
  album_artist: z.string().nullable(),
});

const RawFlowAudioRowSchema = z.strictObject({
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

const FLOW_TRACK_SELECT_COLUMNS: string = Object.keys(RawFlowTrackRowSchema.shape)
  .map((column) => `t.${column}`)
  .join(", ");

const FLOW_AUDIO_SELECT_COLUMNS: string = Object.keys(RawFlowAudioRowSchema.shape)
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

function parseRowAudioFeatures(row: z.infer<typeof RawFlowAudioRowSchema>): AudioFeatures | null {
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

/**
 * Loads `AudioFeatures`, `integratedLufs`, genres, and artist metadata for the requested
 * Track IDs from SQLite (strictly parameterized) and sequences them via `computeFlowOrder`.
 */
export function computeQueueFlowOrder(
  sqlite: SqliteQueryClient,
  rawRequest: FlowOrderRequest,
): FlowOrderResponse {
  const parsed = FlowOrderRequestSchema.safeParse(rawRequest);
  if (!parsed.success) {
    throw new PlaylistEngineError(
      "VALIDATION_ERROR",
      `Invalid FlowOrder request: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    );
  }

  const { trackIds, anchorTrackId, mode } = parsed.data;
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  for (const id of trackIds) {
    if (!seen.has(id)) {
      seen.add(id);
      uniqueIds.push(id);
    }
  }

  try {
    const trackMetaById = new Map<
      string,
      Readonly<{ artist: string | null; albumArtist: string | null }>
    >();
    const genresByTrackId = new Map<string, string[]>();
    const lufsByTrackId = new Map<string, number>();
    const featuresByTrackId = new Map<string, AudioFeatures>();

    for (let start = 0; start < uniqueIds.length; start += QUERY_CHUNK_SIZE) {
      const chunk = uniqueIds.slice(start, start + QUERY_CHUNK_SIZE);
      const placeholders = chunk.map(() => "?").join(", ");

      const rawTrackRows = sqlite
        .prepare(
          `SELECT ${FLOW_TRACK_SELECT_COLUMNS} FROM tracks t WHERE t.id IN (${placeholders})`,
        )
        .all(...chunk);
      for (const row of parseStrictRows(RawFlowTrackRowSchema, rawTrackRows, "tracks")) {
        trackMetaById.set(row.id, { artist: row.artist, albumArtist: row.album_artist });
      }

      const rawGenreRows = sqlite
        .prepare(
          `SELECT track_id, genre FROM track_genres WHERE track_id IN (${placeholders}) ORDER BY position ASC, genre ASC`,
        )
        .all(...chunk);
      for (const row of parseStrictRows(RawTrackGenreRowSchema, rawGenreRows, "track_genres")) {
        const list = genresByTrackId.get(row.track_id);
        if (list) {
          list.push(row.genre);
        } else {
          genresByTrackId.set(row.track_id, [row.genre]);
        }
      }

      const rawAudioRows = sqlite
        .prepare(
          `SELECT ${FLOW_AUDIO_SELECT_COLUMNS} FROM track_audio_analysis a WHERE a.track_id IN (${placeholders})`,
        )
        .all(...chunk);
      for (const row of parseStrictRows(
        RawFlowAudioRowSchema,
        rawAudioRows,
        "track_audio_analysis",
      )) {
        if (row.loudness_analyzed === 1) {
          lufsByTrackId.set(row.track_id, row.integrated_lufs);
        }
        const features = parseRowAudioFeatures(row);
        if (features) {
          featuresByTrackId.set(row.track_id, features);
        }
      }
    }

    const inputs: FlowOrderTrackInput[] = uniqueIds.map((id) => {
      const meta = trackMetaById.get(id);
      return {
        id,
        artist: meta?.artist ?? null,
        albumArtist: meta?.albumArtist ?? null,
        genres: genresByTrackId.get(id) ?? [],
        integratedLufs: lufsByTrackId.get(id) ?? null,
        audioFeatures: featuresByTrackId.get(id) ?? null,
      };
    });

    return computeFlowOrder(inputs, { anchorTrackId, mode });
  } catch (err) {
    if (err instanceof PlaylistEngineError) {
      throw err;
    }
    throw new PlaylistEngineError(
      "EXECUTION_ERROR",
      `Failed to compute FlowOrder: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
}
