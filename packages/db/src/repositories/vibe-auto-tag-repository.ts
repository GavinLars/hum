import type { DatabaseSync } from "node:sqlite";
import {
  type AudioFeatures,
  type AutoTagVibeSample,
  type AutoTagVibesRequest,
  AutoTagVibesRequestSchema,
  type AutoTagVibesResult,
  AutoTagVibesResultSchema,
  type AutoTagVibesStatus,
  AutoTagVibesStatusSchema,
  type TrackTagSource,
  type TrackVibeOverrideState,
  VIBE_IDS,
  type VibeId,
  classifyTrackVibes,
  isVibeTagName,
} from "@hum/domain";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import {
  type HumSchema,
  tagsTable,
  trackAudioAnalysisTable,
  trackGenresTable,
  trackTagsTable,
  trackVibeOverridesTable,
  tracksTable,
} from "../schema.js";
import { ensureTagRow } from "./track-mutation-helpers.js";

const MAX_AUTO_TAG_SAMPLES = 25;
const SQLITE_IN_CHUNK_SIZE = 500;

const TrackIdListSchema = z.array(z.string().trim().min(1).max(200)).max(50_000);

export interface AutoTagTrackIdsOptions {
  readonly onlyUntagged?: boolean | undefined;
}

const AutoTagTrackIdsOptionsSchema: z.ZodType<AutoTagTrackIdsOptions> = z.strictObject({
  onlyUntagged: z.boolean().optional(),
});

export interface VibeAutoTagRepository {
  getAutoTagStatus(): AutoTagVibesStatus;
  autoTagLibrary(options?: AutoTagVibesRequest): AutoTagVibesResult;
  autoTagTrackIds(
    trackIds: readonly string[],
    options?: AutoTagTrackIdsOptions,
  ): AutoTagVibesResult;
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

function createZeroPerVibeRecord(): Record<VibeId, number> {
  return {
    car: 0,
    flight: 0,
    focus: 0,
    gym: 0,
    "late-night": 0,
    chill: 0,
    hype: 0,
  };
}

function rowToAudioFeatures(row: {
  readonly bpm: number | null;
  readonly musicalKey: AudioFeatures["musicalKey"];
  readonly energy: number | null;
  readonly valence: number | null;
  readonly introSilenceMs: number | null;
  readonly outroSilenceMs: number | null;
  readonly featuresSource: AudioFeatures["featuresSource"] | null;
}): AudioFeatures | null {
  if (
    row.featuresSource === null &&
    row.bpm === null &&
    row.musicalKey === null &&
    row.energy === null &&
    row.valence === null &&
    row.introSilenceMs === null &&
    row.outroSilenceMs === null
  ) {
    return null;
  }
  return {
    bpm: row.bpm,
    musicalKey: row.musicalKey,
    energy: row.energy,
    valence: row.valence,
    introSilenceMs: row.introSilenceMs,
    outroSilenceMs: row.outroSilenceMs,
    featuresSource: row.featuresSource ?? "heuristic",
  };
}

export function createVibeAutoTagRepository(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
): VibeAutoTagRepository {
  function getAutoTagStatus(): AutoTagVibesStatus {
    const totalRow = db
      .select({ count: sql<number>`COUNT(*)` })
      .from(tracksTable)
      .where(eq(tracksTable.missing, false))
      .get();
    const totalTracks = Number(totalRow?.count ?? 0);

    const vibeTagRows = db
      .select({
        trackId: trackTagsTable.trackId,
        tagName: tagsTable.name,
        source: trackTagsTable.source,
      })
      .from(trackTagsTable)
      .innerJoin(tagsTable, eq(trackTagsTable.tagId, tagsTable.id))
      .innerJoin(tracksTable, eq(trackTagsTable.trackId, tracksTable.id))
      .where(and(eq(tracksTable.missing, false), inArray(tagsTable.name, [...VIBE_IDS])))
      .all();

    const overrideRows = db
      .select({
        vibeSlug: trackVibeOverridesTable.vibeSlug,
        state: trackVibeOverridesTable.state,
      })
      .from(trackVibeOverridesTable)
      .innerJoin(tracksTable, eq(trackVibeOverridesTable.trackId, tracksTable.id))
      .where(eq(tracksTable.missing, false))
      .all();

    const taggedTrackIds = new Set<string>();
    const autoTaggedTrackIds = new Set<string>();
    const manualTaggedTrackIds = new Set<string>();
    const autoCounts = createZeroPerVibeRecord();
    const manualCounts = createZeroPerVibeRecord();
    const suppressedCounts = createZeroPerVibeRecord();
    let pinnedOverrideCount = 0;
    let suppressedOverrideCount = 0;

    for (const row of vibeTagRows) {
      if (!isVibeTagName(row.tagName)) {
        continue;
      }
      taggedTrackIds.add(row.trackId);
      if (row.source === "auto") {
        autoTaggedTrackIds.add(row.trackId);
        autoCounts[row.tagName] += 1;
      } else {
        manualTaggedTrackIds.add(row.trackId);
        manualCounts[row.tagName] += 1;
      }
    }

    for (const row of overrideRows) {
      if (row.state === "pinned") {
        pinnedOverrideCount += 1;
      } else if (row.state === "suppressed") {
        suppressedOverrideCount += 1;
        suppressedCounts[row.vibeSlug] += 1;
      }
    }

    const taggedTrackCount = taggedTrackIds.size;
    return AutoTagVibesStatusSchema.parse({
      totalTracks,
      taggedTrackCount,
      untaggedTrackCount: Math.max(0, totalTracks - taggedTrackCount),
      autoTaggedTrackCount: autoTaggedTrackIds.size,
      manualTaggedTrackCount: manualTaggedTrackIds.size,
      pinnedOverrideCount,
      suppressedOverrideCount,
      perVibe: VIBE_IDS.map((vibeId) => ({
        vibeId,
        totalCount: autoCounts[vibeId] + manualCounts[vibeId],
        autoCount: autoCounts[vibeId],
        manualCount: manualCounts[vibeId],
        suppressedCount: suppressedCounts[vibeId],
      })),
    });
  }

  function runAutoTag(
    targetTrackIds: readonly string[] | null,
    options: { readonly dryRun: boolean; readonly onlyUntagged: boolean },
  ): AutoTagVibesResult {
    const { dryRun, onlyUntagged } = options;

    if (targetTrackIds !== null && targetTrackIds.length === 0) {
      return AutoTagVibesResultSchema.parse({
        dryRun,
        onlyUntagged,
        evaluatedTrackCount: 0,
        updatedTrackCount: 0,
        addedAssignmentCount: 0,
        removedAssignmentCount: 0,
        skippedPinnedCount: 0,
        skippedSuppressedCount: 0,
        perVibeAssignedCounts: createZeroPerVibeRecord(),
        samples: [],
        status: getAutoTagStatus(),
      });
    }

    const startedTx = !dryRun && !rawClient.isTransaction;
    if (startedTx) {
      rawClient.exec("BEGIN IMMEDIATE");
    }

    try {
      const trackRows: Array<{
        readonly id: string;
        readonly title: string;
        readonly artist: string | null;
        readonly album: string | null;
        readonly durationSeconds: number;
        readonly analysisTrackId: string | null;
        readonly integratedLufs: number | null;
        readonly hz60: number | null;
        readonly hz230: number | null;
        readonly hz910: number | null;
        readonly hz3600: number | null;
        readonly hz14000: number | null;
        readonly bpm: number | null;
        readonly musicalKey: AudioFeatures["musicalKey"];
        readonly energy: number | null;
        readonly valence: number | null;
        readonly introSilenceMs: number | null;
        readonly outroSilenceMs: number | null;
        readonly loudnessAnalyzed: boolean | null;
        readonly featuresSource: AudioFeatures["featuresSource"] | null;
      }> = [];

      if (targetTrackIds === null) {
        trackRows.push(
          ...db
            .select({
              id: tracksTable.id,
              title: tracksTable.title,
              artist: tracksTable.artist,
              album: tracksTable.album,
              durationSeconds: tracksTable.durationSeconds,
              analysisTrackId: trackAudioAnalysisTable.trackId,
              integratedLufs: trackAudioAnalysisTable.integratedLufs,
              hz60: trackAudioAnalysisTable.hz60,
              hz230: trackAudioAnalysisTable.hz230,
              hz910: trackAudioAnalysisTable.hz910,
              hz3600: trackAudioAnalysisTable.hz3600,
              hz14000: trackAudioAnalysisTable.hz14000,
              bpm: trackAudioAnalysisTable.bpm,
              musicalKey: trackAudioAnalysisTable.musicalKey,
              energy: trackAudioAnalysisTable.energy,
              valence: trackAudioAnalysisTable.valence,
              introSilenceMs: trackAudioAnalysisTable.introSilenceMs,
              outroSilenceMs: trackAudioAnalysisTable.outroSilenceMs,
              loudnessAnalyzed: trackAudioAnalysisTable.loudnessAnalyzed,
              featuresSource: trackAudioAnalysisTable.featuresSource,
            })
            .from(tracksTable)
            .leftJoin(trackAudioAnalysisTable, eq(tracksTable.id, trackAudioAnalysisTable.trackId))
            .where(eq(tracksTable.missing, false))
            .orderBy(asc(tracksTable.id))
            .all(),
        );
      } else {
        const uniqueIds = Array.from(new Set(targetTrackIds));
        for (let i = 0; i < uniqueIds.length; i += SQLITE_IN_CHUNK_SIZE) {
          const chunk = uniqueIds.slice(i, i + SQLITE_IN_CHUNK_SIZE);
          trackRows.push(
            ...db
              .select({
                id: tracksTable.id,
                title: tracksTable.title,
                artist: tracksTable.artist,
                album: tracksTable.album,
                durationSeconds: tracksTable.durationSeconds,
                analysisTrackId: trackAudioAnalysisTable.trackId,
                integratedLufs: trackAudioAnalysisTable.integratedLufs,
                hz60: trackAudioAnalysisTable.hz60,
                hz230: trackAudioAnalysisTable.hz230,
                hz910: trackAudioAnalysisTable.hz910,
                hz3600: trackAudioAnalysisTable.hz3600,
                hz14000: trackAudioAnalysisTable.hz14000,
                bpm: trackAudioAnalysisTable.bpm,
                musicalKey: trackAudioAnalysisTable.musicalKey,
                energy: trackAudioAnalysisTable.energy,
                valence: trackAudioAnalysisTable.valence,
                introSilenceMs: trackAudioAnalysisTable.introSilenceMs,
                outroSilenceMs: trackAudioAnalysisTable.outroSilenceMs,
                loudnessAnalyzed: trackAudioAnalysisTable.loudnessAnalyzed,
                featuresSource: trackAudioAnalysisTable.featuresSource,
              })
              .from(tracksTable)
              .leftJoin(
                trackAudioAnalysisTable,
                eq(tracksTable.id, trackAudioAnalysisTable.trackId),
              )
              .where(and(eq(tracksTable.missing, false), inArray(tracksTable.id, chunk)))
              .orderBy(asc(tracksTable.id))
              .all(),
          );
        }
      }

      const trackIds = trackRows.map((row) => row.id);
      const genresByTrack = new Map<string, string[]>();
      const existingVibeTagsByTrack = new Map<string, Map<VibeId, TrackTagSource>>();
      const overridesByTrack = new Map<string, Map<VibeId, TrackVibeOverrideState>>();

      for (let i = 0; i < trackIds.length; i += SQLITE_IN_CHUNK_SIZE) {
        const chunk = trackIds.slice(i, i + SQLITE_IN_CHUNK_SIZE);

        const genreRows = db
          .select({
            trackId: trackGenresTable.trackId,
            genre: trackGenresTable.genre,
          })
          .from(trackGenresTable)
          .where(inArray(trackGenresTable.trackId, chunk))
          .orderBy(asc(trackGenresTable.trackId), asc(trackGenresTable.position))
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
          .where(
            and(inArray(trackTagsTable.trackId, chunk), inArray(tagsTable.name, [...VIBE_IDS])),
          )
          .all();
        for (const row of tagRows) {
          if (!isVibeTagName(row.tagName)) {
            continue;
          }
          let map = existingVibeTagsByTrack.get(row.trackId);
          if (!map) {
            map = new Map<VibeId, TrackTagSource>();
            existingVibeTagsByTrack.set(row.trackId, map);
          }
          map.set(row.tagName, row.source);
        }

        const overrideRows = db
          .select({
            trackId: trackVibeOverridesTable.trackId,
            vibeSlug: trackVibeOverridesTable.vibeSlug,
            state: trackVibeOverridesTable.state,
          })
          .from(trackVibeOverridesTable)
          .where(inArray(trackVibeOverridesTable.trackId, chunk))
          .all();
        for (const row of overrideRows) {
          let map = overridesByTrack.get(row.trackId);
          if (!map) {
            map = new Map<VibeId, TrackVibeOverrideState>();
            overridesByTrack.set(row.trackId, map);
          }
          map.set(row.vibeSlug, row.state);
        }
      }

      const nowIso = new Date().toISOString();
      const vibeTagIds = new Map<VibeId, string>();
      if (!dryRun) {
        for (const vibeId of VIBE_IDS) {
          vibeTagIds.set(vibeId, ensureTagRow(db, vibeId, nowIso));
        }
      }

      let evaluatedTrackCount = 0;
      let updatedTrackCount = 0;
      let addedAssignmentCount = 0;
      let removedAssignmentCount = 0;
      let skippedPinnedCount = 0;
      let skippedSuppressedCount = 0;
      const perVibeAssignedCounts = createZeroPerVibeRecord();
      const samples: AutoTagVibeSample[] = [];

      for (const row of trackRows) {
        const existingVibes =
          existingVibeTagsByTrack.get(row.id) ?? new Map<VibeId, TrackTagSource>();
        if (onlyUntagged && existingVibes.size > 0) {
          continue;
        }
        evaluatedTrackCount += 1;

        const overrides = overridesByTrack.get(row.id) ?? new Map<VibeId, TrackVibeOverrideState>();
        const hasRealLoudness = row.analysisTrackId !== null && row.loudnessAnalyzed === true;
        const audioFeatures = row.analysisTrackId !== null ? rowToAudioFeatures(row) : null;
        const analysisInput =
          hasRealLoudness || audioFeatures !== null
            ? {
                integratedLufs: hasRealLoudness ? row.integratedLufs : null,
                autoEqBands:
                  hasRealLoudness &&
                  row.hz60 !== null &&
                  row.hz230 !== null &&
                  row.hz910 !== null &&
                  row.hz3600 !== null &&
                  row.hz14000 !== null
                    ? {
                        hz60: row.hz60,
                        hz230: row.hz230,
                        hz910: row.hz910,
                        hz3600: row.hz3600,
                        hz14000: row.hz14000,
                      }
                    : null,
                audioFeatures,
              }
            : null;

        const classification = classifyTrackVibes(
          {
            title: row.title,
            album: row.album,
            durationSeconds: row.durationSeconds,
            genres: genresByTrack.get(row.id) ?? [],
          },
          analysisInput,
        );
        const desiredVibes = new Set<VibeId>(classification.vibeIds);

        const toAdd: VibeId[] = [];
        const toRemove: VibeId[] = [];

        for (const vibeId of VIBE_IDS) {
          const desired = desiredVibes.has(vibeId);
          const currentSource = existingVibes.get(vibeId);
          const overrideState = overrides.get(vibeId);

          if (overrideState === "suppressed") {
            if (desired) {
              skippedSuppressedCount += 1;
            }
            if (currentSource === "auto") {
              toRemove.push(vibeId);
            }
            continue;
          }

          if (overrideState === "pinned" || currentSource === "manual") {
            if (!desired && currentSource !== undefined) {
              skippedPinnedCount += 1;
            }
            continue;
          }

          if (desired) {
            perVibeAssignedCounts[vibeId] += 1;
            if (currentSource === undefined) {
              toAdd.push(vibeId);
            }
          } else if (currentSource === "auto") {
            toRemove.push(vibeId);
          }
        }

        if (toAdd.length > 0 || toRemove.length > 0) {
          updatedTrackCount += 1;
          addedAssignmentCount += toAdd.length;
          removedAssignmentCount += toRemove.length;

          if (!dryRun) {
            for (const vibeId of toAdd) {
              const tagId = vibeTagIds.get(vibeId);
              if (tagId) {
                db.insert(trackTagsTable)
                  .values({ trackId: row.id, tagId, createdAt: nowIso, source: "auto" })
                  .onConflictDoNothing()
                  .run();
              }
            }
            for (const vibeId of toRemove) {
              const tagId = vibeTagIds.get(vibeId);
              if (tagId) {
                db.delete(trackTagsTable)
                  .where(
                    and(
                      eq(trackTagsTable.trackId, row.id),
                      eq(trackTagsTable.tagId, tagId),
                      eq(trackTagsTable.source, "auto"),
                    ),
                  )
                  .run();
              }
            }
            db.update(tracksTable)
              .set({ updatedAt: nowIso })
              .where(eq(tracksTable.id, row.id))
              .run();
          }

          if (samples.length < MAX_AUTO_TAG_SAMPLES) {
            const safeTitle = row.title.trim().slice(0, 500) || "Untitled Track";
            const trimmedArtist = row.artist?.trim() ?? "";
            samples.push({
              trackId: row.id,
              title: safeTitle,
              artist: trimmedArtist.length > 0 ? trimmedArtist.slice(0, 500) : null,
              assignedVibes: toAdd,
              removedVibes: toRemove,
            });
          }
        }
      }

      const status = getAutoTagStatus();
      if (startedTx) {
        rawClient.exec("COMMIT");
      }

      return AutoTagVibesResultSchema.parse({
        dryRun,
        onlyUntagged,
        evaluatedTrackCount,
        updatedTrackCount,
        addedAssignmentCount,
        removedAssignmentCount,
        skippedPinnedCount,
        skippedSuppressedCount,
        perVibeAssignedCounts,
        samples,
        status,
      });
    } catch (err) {
      if (startedTx && rawClient.isTransaction) {
        rawClient.exec("ROLLBACK");
      }
      throw err;
    }
  }

  return {
    getAutoTagStatus,

    autoTagLibrary(options: AutoTagVibesRequest = {}): AutoTagVibesResult {
      const parsed = parseOrThrow(
        AutoTagVibesRequestSchema,
        options,
        "Invalid autoTagLibrary options",
      );
      return runAutoTag(null, {
        dryRun: parsed.dryRun === true,
        onlyUntagged: parsed.onlyUntagged === true,
      });
    },

    autoTagTrackIds(
      trackIds: readonly string[],
      options: AutoTagTrackIdsOptions = {},
    ): AutoTagVibesResult {
      const parsedIds = parseOrThrow(TrackIdListSchema, trackIds, "Invalid trackIds list");
      const parsedOptions = parseOrThrow(
        AutoTagTrackIdsOptionsSchema,
        options,
        "Invalid autoTagTrackIds options",
      );
      return runAutoTag(parsedIds, {
        dryRun: false,
        onlyUntagged: parsedOptions.onlyUntagged === true,
      });
    },
  };
}
