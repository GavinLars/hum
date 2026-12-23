import type { DatabaseSync } from "node:sqlite";
import {
  type AudioFeatures,
  AudioFeaturesSchema,
  type AudioFeaturesStatus,
  AudioFeaturesStatusSchema,
  AutoEqBandsSchema,
  AutoEqPreampDbSchema,
  type EqBands,
  type EstimateMissingAudioFeaturesResult,
  EstimateMissingAudioFeaturesResultSchema,
  IntegratedLufsSchema,
  LOUDNESS_TARGET_LUFS,
  type TrackAudioAnalysis,
  TrackAudioAnalysisSchema,
  estimateHeuristicAudioFeatures,
} from "@hum/domain";
import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import {
  type HumSchema,
  trackAudioAnalysisTable,
  trackGenresTable,
  tracksTable,
} from "../schema.js";

const NonEmptyIdSchema = z.string().trim().min(1).max(200);

export interface UpsertTrackAudioAnalysisInput {
  readonly integratedLufs: number;
  readonly recommendedPreampDb: number;
  readonly autoEqBands: EqBands;
  readonly audioFeatures?: AudioFeatures | null | undefined;
}

const UpsertTrackAudioAnalysisInputSchema: z.ZodType<UpsertTrackAudioAnalysisInput> =
  z.strictObject({
    integratedLufs: IntegratedLufsSchema,
    recommendedPreampDb: AutoEqPreampDbSchema,
    autoEqBands: AutoEqBandsSchema,
    audioFeatures: AudioFeaturesSchema.nullable().optional(),
  });

export interface TrackAudioAnalysisCounts {
  readonly totalTracks: number;
  readonly analyzedTracks: number;
  readonly unanalyzedTracks: number;
}

export interface EstimateMissingAudioFeaturesOptions {
  /** When true, recomputes existing `heuristic` rows (never overwrites `python_dsp` rows). */
  readonly reestimateHeuristic?: boolean | undefined;
}

const EstimateMissingAudioFeaturesOptionsSchema: z.ZodType<EstimateMissingAudioFeaturesOptions> =
  z.strictObject({
    reestimateHeuristic: z.boolean().optional(),
  });

export interface TrackAudioAnalysisMethods {
  getTrackAudioAnalysis(trackId: string): TrackAudioAnalysis | null;
  upsertTrackAudioAnalysis(
    trackId: string,
    input: UpsertTrackAudioAnalysisInput,
  ): TrackAudioAnalysis;
  upsertTrackAudioFeatures(trackId: string, features: AudioFeatures): TrackAudioAnalysis;
  getAudioAnalysisCounts(): TrackAudioAnalysisCounts;
  listUnanalyzedTrackIds(limit?: number): readonly string[];
  getAudioFeaturesStatus(): AudioFeaturesStatus;
  estimateMissingAudioFeatures(
    options?: EstimateMissingAudioFeaturesOptions,
  ): EstimateMissingAudioFeaturesResult;
}

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown, context: string): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new HumDatabaseError(
      "VALIDATION_ERROR",
      `${context}: ${result.error.issues.map((issue) => issue.message).join("; ")}`,
    );
  }
  return result.data;
}

function rowToAudioFeatures(
  row: typeof trackAudioAnalysisTable.$inferSelect,
): AudioFeatures | null {
  const hasAnyFeatureValue =
    row.featuresSource !== null ||
    row.bpm !== null ||
    row.musicalKey !== null ||
    row.energy !== null ||
    row.valence !== null ||
    row.introSilenceMs !== null ||
    row.outroSilenceMs !== null;

  if (!hasAnyFeatureValue) {
    return null;
  }

  return AudioFeaturesSchema.parse({
    bpm: row.bpm,
    musicalKey: row.musicalKey,
    energy: row.energy,
    valence: row.valence,
    introSilenceMs: row.introSilenceMs,
    outroSilenceMs: row.outroSilenceMs,
    featuresSource: row.featuresSource ?? "heuristic",
  });
}

function rowToTrackAudioAnalysis(
  row: typeof trackAudioAnalysisTable.$inferSelect,
): TrackAudioAnalysis {
  return TrackAudioAnalysisSchema.parse({
    trackId: row.trackId,
    integratedLufs: row.integratedLufs,
    recommendedPreampDb: row.recommendedPreampDb,
    autoEqBands: {
      hz60: row.hz60,
      hz230: row.hz230,
      hz910: row.hz910,
      hz3600: row.hz3600,
      hz14000: row.hz14000,
    },
    analyzedAt: row.analyzedAt,
    loudnessAnalyzed: row.loudnessAnalyzed,
    audioFeatures: rowToAudioFeatures(row),
  });
}

function mapAnalysisWriteError(trackId: string, err: unknown): HumDatabaseError {
  const message = err instanceof Error ? err.message : String(err);
  if (/FOREIGN KEY constraint failed/i.test(message)) {
    return new HumDatabaseError("NOT_FOUND", `Track "${trackId}" does not exist`, {
      cause: err,
    });
  }
  return new HumDatabaseError(
    "CONFLICT",
    `Failed to persist TrackAudioAnalysis for Track "${trackId}": ${message}`,
    { cause: err },
  );
}

/**
 * Persists `TrackAudioAnalysis` and `AudioFeatures` rows with atomic SQLite-level
 * protection ensuring heuristic writes never downgrade existing `python_dsp` rows.
 */
export function createTrackAudioAnalysisMethods(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
): TrackAudioAnalysisMethods {
  function readPersistedOrThrow(trackId: string): TrackAudioAnalysis {
    const persisted = db
      .select()
      .from(trackAudioAnalysisTable)
      .where(eq(trackAudioAnalysisTable.trackId, trackId))
      .get();
    if (!persisted) {
      throw new HumDatabaseError(
        "CONFLICT",
        `Failed to read persisted TrackAudioAnalysis for Track "${trackId}"`,
      );
    }
    return rowToTrackAudioAnalysis(persisted);
  }

  function persistAudioFeaturesRow(
    trackId: string,
    features: AudioFeatures,
    analyzedAt: string,
  ): void {
    const isHeuristic = features.featuresSource === "heuristic";
    try {
      db.insert(trackAudioAnalysisTable)
        .values({
          trackId,
          integratedLufs: LOUDNESS_TARGET_LUFS,
          recommendedPreampDb: 0,
          hz60: 0,
          hz230: 0,
          hz910: 0,
          hz3600: 0,
          hz14000: 0,
          analyzedAt,
          bpm: features.bpm,
          musicalKey: features.musicalKey,
          energy: features.energy,
          valence: features.valence,
          introSilenceMs: features.introSilenceMs,
          outroSilenceMs: features.outroSilenceMs,
          featuresSource: features.featuresSource,
          loudnessAnalyzed: false,
        })
        .onConflictDoUpdate({
          target: trackAudioAnalysisTable.trackId,
          set: isHeuristic
            ? {
                bpm: sql`CASE WHEN ${trackAudioAnalysisTable.featuresSource} = 'python_dsp' THEN ${trackAudioAnalysisTable.bpm} ELSE excluded.bpm END`,
                musicalKey: sql`CASE WHEN ${trackAudioAnalysisTable.featuresSource} = 'python_dsp' THEN ${trackAudioAnalysisTable.musicalKey} ELSE excluded.musical_key END`,
                energy: sql`CASE WHEN ${trackAudioAnalysisTable.featuresSource} = 'python_dsp' THEN ${trackAudioAnalysisTable.energy} ELSE excluded.energy END`,
                valence: sql`CASE WHEN ${trackAudioAnalysisTable.featuresSource} = 'python_dsp' THEN ${trackAudioAnalysisTable.valence} ELSE excluded.valence END`,
                introSilenceMs: sql`CASE WHEN ${trackAudioAnalysisTable.featuresSource} = 'python_dsp' THEN ${trackAudioAnalysisTable.introSilenceMs} ELSE excluded.intro_silence_ms END`,
                outroSilenceMs: sql`CASE WHEN ${trackAudioAnalysisTable.featuresSource} = 'python_dsp' THEN ${trackAudioAnalysisTable.outroSilenceMs} ELSE excluded.outro_silence_ms END`,
                featuresSource: sql`CASE WHEN ${trackAudioAnalysisTable.featuresSource} = 'python_dsp' THEN ${trackAudioAnalysisTable.featuresSource} ELSE excluded.features_source END`,
              }
            : {
                bpm: features.bpm,
                musicalKey: features.musicalKey,
                energy: features.energy,
                valence: features.valence,
                introSilenceMs: features.introSilenceMs,
                outroSilenceMs: features.outroSilenceMs,
                featuresSource: features.featuresSource,
              },
        })
        .run();
    } catch (err: unknown) {
      throw mapAnalysisWriteError(trackId, err);
    }
  }

  function getAudioFeaturesStatus(): AudioFeaturesStatus {
    const totalRow = db
      .select({ count: sql<number>`COUNT(*)` })
      .from(tracksTable)
      .where(eq(tracksTable.missing, false))
      .get();

    const sourceCounts = db
      .select({
        featuresSource: trackAudioAnalysisTable.featuresSource,
        count: sql<number>`COUNT(*)`,
      })
      .from(trackAudioAnalysisTable)
      .innerJoin(tracksTable, eq(trackAudioAnalysisTable.trackId, tracksTable.id))
      .where(eq(tracksTable.missing, false))
      .groupBy(trackAudioAnalysisTable.featuresSource)
      .all();

    let pythonDspCount = 0;
    let heuristicCount = 0;
    for (const row of sourceCounts) {
      if (row.featuresSource === "python_dsp") {
        pythonDspCount = Number(row.count ?? 0);
      } else if (row.featuresSource === "heuristic") {
        heuristicCount = Number(row.count ?? 0);
      }
    }

    const totalTracks = Number(totalRow?.count ?? 0);
    return AudioFeaturesStatusSchema.parse({
      totalTracks,
      pythonDspCount,
      heuristicCount,
      unanalyzedCount: Math.max(0, totalTracks - pythonDspCount - heuristicCount),
    });
  }

  return {
    getTrackAudioAnalysis(trackId: string): TrackAudioAnalysis | null {
      const validTrackId = parseOrThrow(NonEmptyIdSchema, trackId, "Invalid Track id");
      const row = db
        .select()
        .from(trackAudioAnalysisTable)
        .where(eq(trackAudioAnalysisTable.trackId, validTrackId))
        .get();
      return row ? rowToTrackAudioAnalysis(row) : null;
    },

    upsertTrackAudioAnalysis(
      trackId: string,
      input: UpsertTrackAudioAnalysisInput,
    ): TrackAudioAnalysis {
      const validTrackId = parseOrThrow(NonEmptyIdSchema, trackId, "Invalid Track id");
      const parsed = parseOrThrow(
        UpsertTrackAudioAnalysisInputSchema,
        input,
        "Invalid TrackAudioAnalysis input",
      );
      const analyzedAt = new Date().toISOString();
      const features = parsed.audioFeatures;

      const baseSet = {
        integratedLufs: parsed.integratedLufs,
        recommendedPreampDb: parsed.recommendedPreampDb,
        hz60: parsed.autoEqBands.hz60,
        hz230: parsed.autoEqBands.hz230,
        hz910: parsed.autoEqBands.hz910,
        hz3600: parsed.autoEqBands.hz3600,
        hz14000: parsed.autoEqBands.hz14000,
        analyzedAt,
        loudnessAnalyzed: true,
      };

      const conflictSet =
        features === undefined
          ? baseSet
          : features === null || features.featuresSource === "heuristic"
            ? {
                ...baseSet,
                bpm: sql`CASE WHEN ${trackAudioAnalysisTable.featuresSource} = 'python_dsp' THEN ${trackAudioAnalysisTable.bpm} ELSE excluded.bpm END`,
                musicalKey: sql`CASE WHEN ${trackAudioAnalysisTable.featuresSource} = 'python_dsp' THEN ${trackAudioAnalysisTable.musicalKey} ELSE excluded.musical_key END`,
                energy: sql`CASE WHEN ${trackAudioAnalysisTable.featuresSource} = 'python_dsp' THEN ${trackAudioAnalysisTable.energy} ELSE excluded.energy END`,
                valence: sql`CASE WHEN ${trackAudioAnalysisTable.featuresSource} = 'python_dsp' THEN ${trackAudioAnalysisTable.valence} ELSE excluded.valence END`,
                introSilenceMs: sql`CASE WHEN ${trackAudioAnalysisTable.featuresSource} = 'python_dsp' THEN ${trackAudioAnalysisTable.introSilenceMs} ELSE excluded.intro_silence_ms END`,
                outroSilenceMs: sql`CASE WHEN ${trackAudioAnalysisTable.featuresSource} = 'python_dsp' THEN ${trackAudioAnalysisTable.outroSilenceMs} ELSE excluded.outro_silence_ms END`,
                featuresSource: sql`CASE WHEN ${trackAudioAnalysisTable.featuresSource} = 'python_dsp' THEN ${trackAudioAnalysisTable.featuresSource} ELSE excluded.features_source END`,
              }
            : {
                ...baseSet,
                bpm: features.bpm,
                musicalKey: features.musicalKey,
                energy: features.energy,
                valence: features.valence,
                introSilenceMs: features.introSilenceMs,
                outroSilenceMs: features.outroSilenceMs,
                featuresSource: features.featuresSource,
              };

      try {
        db.insert(trackAudioAnalysisTable)
          .values({
            trackId: validTrackId,
            integratedLufs: parsed.integratedLufs,
            recommendedPreampDb: parsed.recommendedPreampDb,
            hz60: parsed.autoEqBands.hz60,
            hz230: parsed.autoEqBands.hz230,
            hz910: parsed.autoEqBands.hz910,
            hz3600: parsed.autoEqBands.hz3600,
            hz14000: parsed.autoEqBands.hz14000,
            analyzedAt,
            bpm: features?.bpm ?? null,
            musicalKey: features?.musicalKey ?? null,
            energy: features?.energy ?? null,
            valence: features?.valence ?? null,
            introSilenceMs: features?.introSilenceMs ?? null,
            outroSilenceMs: features?.outroSilenceMs ?? null,
            featuresSource: features?.featuresSource ?? null,
            loudnessAnalyzed: true,
          })
          .onConflictDoUpdate({
            target: trackAudioAnalysisTable.trackId,
            set: conflictSet,
          })
          .run();
      } catch (err: unknown) {
        throw mapAnalysisWriteError(validTrackId, err);
      }

      return readPersistedOrThrow(validTrackId);
    },

    upsertTrackAudioFeatures(trackId: string, features: AudioFeatures): TrackAudioAnalysis {
      const validTrackId = parseOrThrow(NonEmptyIdSchema, trackId, "Invalid Track id");
      const parsedFeatures = parseOrThrow(
        AudioFeaturesSchema,
        features,
        "Invalid AudioFeatures input",
      );
      persistAudioFeaturesRow(validTrackId, parsedFeatures, new Date().toISOString());
      return readPersistedOrThrow(validTrackId);
    },

    getAudioAnalysisCounts(): TrackAudioAnalysisCounts {
      const totalRow = db
        .select({ count: sql<number>`COUNT(*)` })
        .from(tracksTable)
        .where(eq(tracksTable.missing, false))
        .get();
      const analyzedRow = db
        .select({ count: sql<number>`COUNT(*)` })
        .from(trackAudioAnalysisTable)
        .innerJoin(tracksTable, eq(trackAudioAnalysisTable.trackId, tracksTable.id))
        .where(
          and(eq(tracksTable.missing, false), eq(trackAudioAnalysisTable.loudnessAnalyzed, true)),
        )
        .get();

      const totalTracks = Number(totalRow?.count ?? 0);
      const analyzedTracks = Number(analyzedRow?.count ?? 0);
      return {
        totalTracks,
        analyzedTracks,
        unanalyzedTracks: Math.max(0, totalTracks - analyzedTracks),
      };
    },

    listUnanalyzedTrackIds(limit?: number): readonly string[] {
      const baseQuery = db
        .select({ id: tracksTable.id })
        .from(tracksTable)
        .leftJoin(trackAudioAnalysisTable, eq(tracksTable.id, trackAudioAnalysisTable.trackId))
        .where(
          and(
            eq(tracksTable.missing, false),
            or(
              isNull(trackAudioAnalysisTable.trackId),
              eq(trackAudioAnalysisTable.loudnessAnalyzed, false),
            ),
          ),
        )
        .orderBy(asc(tracksTable.id));

      if (limit !== undefined) {
        const validLimit = parseOrThrow(
          z.int().positive().max(100_000),
          limit,
          "Invalid unanalyzed track limit",
        );
        return baseQuery
          .limit(validLimit)
          .all()
          .map((row) => row.id);
      }
      return baseQuery.all().map((row) => row.id);
    },

    getAudioFeaturesStatus,

    estimateMissingAudioFeatures(
      options: EstimateMissingAudioFeaturesOptions = {},
    ): EstimateMissingAudioFeaturesResult {
      const parsedOptions = parseOrThrow(
        EstimateMissingAudioFeaturesOptionsSchema,
        options,
        "Invalid estimateMissingAudioFeatures options",
      );
      const reestimateHeuristic = parsedOptions.reestimateHeuristic === true;

      let estimatedCount = 0;
      let skippedPythonDspCount = 0;
      let skippedExistingHeuristicCount = 0;

      const startedTx = !rawClient.isTransaction;
      if (startedTx) {
        rawClient.exec("BEGIN IMMEDIATE");
      }
      try {
        const trackRows = db
          .select({
            trackId: tracksTable.id,
            durationSeconds: tracksTable.durationSeconds,
            analysisTrackId: trackAudioAnalysisTable.trackId,
            integratedLufs: trackAudioAnalysisTable.integratedLufs,
            hz60: trackAudioAnalysisTable.hz60,
            hz230: trackAudioAnalysisTable.hz230,
            hz910: trackAudioAnalysisTable.hz910,
            hz3600: trackAudioAnalysisTable.hz3600,
            hz14000: trackAudioAnalysisTable.hz14000,
            loudnessAnalyzed: trackAudioAnalysisTable.loudnessAnalyzed,
            featuresSource: trackAudioAnalysisTable.featuresSource,
          })
          .from(tracksTable)
          .leftJoin(trackAudioAnalysisTable, eq(tracksTable.id, trackAudioAnalysisTable.trackId))
          .where(eq(tracksTable.missing, false))
          .orderBy(asc(tracksTable.id))
          .all();

        const genreRows = db
          .select({
            trackId: trackGenresTable.trackId,
            genre: trackGenresTable.genre,
          })
          .from(trackGenresTable)
          .innerJoin(tracksTable, eq(trackGenresTable.trackId, tracksTable.id))
          .where(eq(tracksTable.missing, false))
          .orderBy(asc(trackGenresTable.trackId), asc(trackGenresTable.position))
          .all();

        const genresByTrackId = new Map<string, string[]>();
        for (const row of genreRows) {
          const list = genresByTrackId.get(row.trackId);
          if (list) {
            list.push(row.genre);
          } else {
            genresByTrackId.set(row.trackId, [row.genre]);
          }
        }

        const now = new Date().toISOString();
        for (const row of trackRows) {
          if (row.featuresSource === "python_dsp") {
            skippedPythonDspCount += 1;
            continue;
          }
          if (row.featuresSource === "heuristic" && !reestimateHeuristic) {
            skippedExistingHeuristicCount += 1;
            continue;
          }

          const analysisInput =
            row.analysisTrackId !== null &&
            row.loudnessAnalyzed === true &&
            row.integratedLufs !== null &&
            row.hz60 !== null &&
            row.hz230 !== null &&
            row.hz910 !== null &&
            row.hz3600 !== null &&
            row.hz14000 !== null
              ? {
                  integratedLufs: row.integratedLufs,
                  autoEqBands: {
                    hz60: row.hz60,
                    hz230: row.hz230,
                    hz910: row.hz910,
                    hz3600: row.hz3600,
                    hz14000: row.hz14000,
                  },
                }
              : null;

          const estimated = estimateHeuristicAudioFeatures(
            {
              durationSeconds: row.durationSeconds,
              genres: genresByTrackId.get(row.trackId) ?? [],
            },
            analysisInput,
          );

          persistAudioFeaturesRow(row.trackId, estimated, now);
          estimatedCount += 1;
        }

        const status = getAudioFeaturesStatus();
        if (startedTx) {
          rawClient.exec("COMMIT");
        }

        return EstimateMissingAudioFeaturesResultSchema.parse({
          estimatedCount,
          skippedPythonDspCount,
          skippedExistingHeuristicCount,
          status,
        });
      } catch (err) {
        if (startedTx && rawClient.isTransaction) {
          rawClient.exec("ROLLBACK");
        }
        throw err;
      }
    },
  };
}
