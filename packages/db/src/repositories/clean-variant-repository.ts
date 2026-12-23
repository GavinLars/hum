import type { DatabaseSync } from "node:sqlite";
import {
  type CleanVariant,
  type CleanVariantInput,
  CleanVariantInputSchema,
  ContentRatingSchema,
  ContentRatingSourceSchema,
  type ExplicitTrackReviewItem,
  type FamilyModeReviewFilter,
  FamilyModeReviewFilterSchema,
  type FamilyModeStatus,
  type LyricsProfanityScanResult,
  type Track,
  detectExplicitLyrics,
  findOwnedCleanVariantCandidates,
} from "@hum/domain";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import { type HumSchema, cleanVariantsTable, tracksTable } from "../schema.js";
import { resolveProfileId } from "./profile-repository.js";
import {
  RawTrackRowSchema,
  buildProfileTrackQueryParts,
  hydrateTrackRows,
  rawRowToTrackRow,
} from "./track-query-helpers.js";

const NonEmptyStringSchema = z.string().trim().min(1).max(200);

const ListExplicitReviewInputSchema = z.strictObject({
  filter: FamilyModeReviewFilterSchema.optional(),
  query: z.string().max(200).optional(),
  limit: z.int().min(1).max(500).optional(),
  profileId: NonEmptyStringSchema.optional(),
});

export interface ListExplicitReviewInput {
  readonly filter?: FamilyModeReviewFilter | undefined;
  readonly query?: string | undefined;
  readonly limit?: number | undefined;
  readonly profileId?: string | undefined;
}

export interface CleanVariantRepository {
  getByTrackId(trackId: string): CleanVariant | null;
  listAll(): readonly CleanVariant[];
  setVariant(trackId: string, input: CleanVariantInput): CleanVariant;
  deleteByTrackId(trackId: string): boolean;
  getStatus(familyMode: boolean): FamilyModeStatus;
  listExplicitTracksForReview(input?: ListExplicitReviewInput): readonly ExplicitTrackReviewItem[];
  scanCachedLyricsForExplicit(): LyricsProfanityScanResult;
}

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown, context: string): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new HumDatabaseError(
      "VALIDATION_ERROR",
      `${context}: ${result.error.issues.map((i) => i.message).join("; ")}`,
    );
  }
  return result.data;
}

function hydrateCleanVariantRow(row: typeof cleanVariantsTable.$inferSelect): CleanVariant {
  if (row.kind === "linked_track") {
    if (row.linkedTrackId === null) {
      throw new HumDatabaseError(
        "CONFLICT",
        `Corrupt CleanVariant row for "${row.trackId}": missing linked_track_id`,
      );
    }
    return {
      trackId: row.trackId,
      kind: "linked_track",
      linkedTrackId: row.linkedTrackId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  if (row.generatedAudioPath === null) {
    throw new HumDatabaseError(
      "CONFLICT",
      `Corrupt CleanVariant row for "${row.trackId}": missing generated_audio_path`,
    );
  }
  return {
    trackId: row.trackId,
    kind: "generated_audio",
    generatedAudioPath: row.generatedAudioPath,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const RawStatusCountsRowSchema = z.strictObject({
  explicit_count: z.number(),
  cleaned_count: z.number(),
  linked_count: z.number(),
  generated_count: z.number(),
  unknown_count: z.number(),
});

const RawLyricsScanRowSchema = z.strictObject({
  track_id: z.string(),
  plain_lyrics: z.string().nullable(),
  synced_lrc: z.string().nullable(),
  content_rating: ContentRatingSchema,
  content_rating_source: ContentRatingSourceSchema,
});

export function createCleanVariantRepository(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
): CleanVariantRepository {
  return {
    getByTrackId(trackId: string): CleanVariant | null {
      const validId = parseOrThrow(NonEmptyStringSchema, trackId, "Invalid Track id");
      const row = db
        .select()
        .from(cleanVariantsTable)
        .where(eq(cleanVariantsTable.trackId, validId))
        .get();
      return row ? hydrateCleanVariantRow(row) : null;
    },

    listAll(): readonly CleanVariant[] {
      const rows = db
        .select()
        .from(cleanVariantsTable)
        .orderBy(asc(cleanVariantsTable.trackId))
        .all();
      return rows.map(hydrateCleanVariantRow);
    },

    setVariant(trackId: string, input: CleanVariantInput): CleanVariant {
      const validTrackId = parseOrThrow(NonEmptyStringSchema, trackId, "Invalid Track id");
      const parsed = parseOrThrow(CleanVariantInputSchema, input, "Invalid CleanVariant input");

      const targetTrack = db
        .select({ id: tracksTable.id })
        .from(tracksTable)
        .where(eq(tracksTable.id, validTrackId))
        .get();
      if (!targetTrack) {
        throw new HumDatabaseError("NOT_FOUND", `Track "${validTrackId}" not found`);
      }

      if (parsed.kind === "linked_track") {
        if (parsed.linkedTrackId === validTrackId) {
          throw new HumDatabaseError(
            "VALIDATION_ERROR",
            "CleanVariant linkedTrackId cannot reference the same Track",
          );
        }
        const linkedTrack = db
          .select({
            id: tracksTable.id,
            missing: tracksTable.missing,
            contentRating: tracksTable.contentRating,
          })
          .from(tracksTable)
          .where(eq(tracksTable.id, parsed.linkedTrackId))
          .get();
        if (!linkedTrack || linkedTrack.missing) {
          throw new HumDatabaseError(
            "NOT_FOUND",
            `Linked clean Track "${parsed.linkedTrackId}" not found`,
          );
        }
        if (linkedTrack.contentRating === "explicit") {
          throw new HumDatabaseError(
            "VALIDATION_ERROR",
            `Linked Track "${parsed.linkedTrackId}" is marked explicit and cannot be used as a CleanVariant`,
          );
        }
      }

      const nowIso = new Date().toISOString();
      const existing = db
        .select({ createdAt: cleanVariantsTable.createdAt })
        .from(cleanVariantsTable)
        .where(eq(cleanVariantsTable.trackId, validTrackId))
        .get();
      const createdAt = existing?.createdAt ?? nowIso;

      const values: typeof cleanVariantsTable.$inferInsert =
        parsed.kind === "linked_track"
          ? {
              trackId: validTrackId,
              kind: "linked_track",
              linkedTrackId: parsed.linkedTrackId,
              generatedAudioPath: null,
              createdAt,
              updatedAt: nowIso,
            }
          : {
              trackId: validTrackId,
              kind: "generated_audio",
              linkedTrackId: null,
              generatedAudioPath: parsed.generatedAudioPath,
              createdAt,
              updatedAt: nowIso,
            };

      try {
        db.insert(cleanVariantsTable)
          .values(values)
          .onConflictDoUpdate({
            target: cleanVariantsTable.trackId,
            set: {
              kind: values.kind,
              linkedTrackId: values.linkedTrackId,
              generatedAudioPath: values.generatedAudioPath,
              updatedAt: nowIso,
            },
          })
          .run();
      } catch (err) {
        throw new HumDatabaseError(
          "CONFLICT",
          `Failed to save CleanVariant for Track "${validTrackId}": ${err instanceof Error ? err.message : String(err)}`,
          { cause: err },
        );
      }

      const persisted = db
        .select()
        .from(cleanVariantsTable)
        .where(eq(cleanVariantsTable.trackId, validTrackId))
        .get();
      if (!persisted) {
        throw new HumDatabaseError(
          "NOT_FOUND",
          `CleanVariant for Track "${validTrackId}" was not found after save`,
        );
      }
      return hydrateCleanVariantRow(persisted);
    },

    deleteByTrackId(trackId: string): boolean {
      const validTrackId = parseOrThrow(NonEmptyStringSchema, trackId, "Invalid Track id");
      const res = db
        .delete(cleanVariantsTable)
        .where(eq(cleanVariantsTable.trackId, validTrackId))
        .run();
      return Number(res.changes) > 0;
    },

    getStatus(familyMode: boolean): FamilyModeStatus {
      const rawRow = rawClient
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN t.content_rating = 'explicit' THEN 1 ELSE 0 END), 0) AS explicit_count,
             COALESCE(SUM(CASE WHEN t.content_rating = 'explicit' AND (cv.kind = 'generated_audio' OR (cv.kind = 'linked_track' AND lt.id IS NOT NULL)) THEN 1 ELSE 0 END), 0) AS cleaned_count,
             COALESCE(SUM(CASE WHEN t.content_rating = 'explicit' AND cv.kind = 'linked_track' AND lt.id IS NOT NULL THEN 1 ELSE 0 END), 0) AS linked_count,
             COALESCE(SUM(CASE WHEN t.content_rating = 'explicit' AND cv.kind = 'generated_audio' THEN 1 ELSE 0 END), 0) AS generated_count,
             COALESCE(SUM(CASE WHEN t.content_rating = 'unknown' THEN 1 ELSE 0 END), 0) AS unknown_count
           FROM tracks t
           LEFT JOIN clean_variants cv ON cv.track_id = t.id
           LEFT JOIN tracks lt ON lt.id = cv.linked_track_id AND lt.missing = 0 AND lt.content_rating != 'explicit'
           WHERE t.missing = 0`,
        )
        .get();
      const parsed = parseOrThrow(
        RawStatusCountsRowSchema,
        rawRow,
        "Corrupt FamilyMode status counts row",
      );
      const explicitTrackCount = Math.max(0, Math.trunc(parsed.explicit_count));
      const cleanedTrackCount = Math.max(0, Math.trunc(parsed.cleaned_count));
      return {
        familyMode,
        explicitTrackCount,
        cleanedTrackCount,
        uncleanedExplicitTrackCount: Math.max(0, explicitTrackCount - cleanedTrackCount),
        linkedVariantCount: Math.max(0, Math.trunc(parsed.linked_count)),
        generatedVariantCount: Math.max(0, Math.trunc(parsed.generated_count)),
        unknownRatingCount: Math.max(0, Math.trunc(parsed.unknown_count)),
      };
    },

    listExplicitTracksForReview(
      input: ListExplicitReviewInput = {},
    ): readonly ExplicitTrackReviewItem[] {
      const parsed = parseOrThrow(
        ListExplicitReviewInputSchema,
        input,
        "Invalid explicit review query",
      );
      const filter = parsed.filter ?? "all";
      const normalizedQuery = parsed.query?.trim().toLowerCase() ?? "";
      const limit = parsed.limit ?? 200;
      const profileId = resolveProfileId(parsed.profileId);
      const parts = buildProfileTrackQueryParts(profileId);

      const rawExplicitRows = rawClient
        .prepare(
          `SELECT ${parts.selectColumnsSql}
           FROM tracks t
           ${parts.joinsSql}
           WHERE t.missing = 0 AND t.content_rating = 'explicit'
           ORDER BY t.artist ASC, t.title ASC, t.id ASC`,
        )
        .all(...parts.joinParams);

      if (rawExplicitRows.length === 0) {
        return [];
      }

      const explicitRows = rawExplicitRows.map((raw) =>
        rawRowToTrackRow(parseOrThrow(RawTrackRowSchema, raw, "Corrupt explicit Track row")),
      );
      const hydratedExplicit = hydrateTrackRows(db, explicitRows);
      const variantRows = db.select().from(cleanVariantsTable).all();
      const variantByTrackId = new Map<string, CleanVariant>();
      const linkedTrackIds = new Set<string>();
      for (const row of variantRows) {
        const variant = hydrateCleanVariantRow(row);
        variantByTrackId.set(variant.trackId, variant);
        if (variant.kind === "linked_track") {
          linkedTrackIds.add(variant.linkedTrackId);
        }
      }

      const linkedTracksById = new Map<string, Track>();
      if (linkedTrackIds.size > 0) {
        const linkedIdsArray = Array.from(linkedTrackIds);
        const placeholders = linkedIdsArray.map(() => "?").join(", ");
        const rawLinkedRows = rawClient
          .prepare(
            `SELECT ${parts.selectColumnsSql}
             FROM tracks t
             ${parts.joinsSql}
             WHERE t.id IN (${placeholders})`,
          )
          .all(...parts.joinParams, ...linkedIdsArray);
        const linkedRows = rawLinkedRows.map((raw) =>
          rawRowToTrackRow(parseOrThrow(RawTrackRowSchema, raw, "Corrupt linked Track row")),
        );
        for (const track of hydrateTrackRows(db, linkedRows)) {
          linkedTracksById.set(track.id, track);
        }
      }

      const isVariantActive = (variant: CleanVariant | undefined): boolean => {
        if (!variant) {
          return false;
        }
        if (variant.kind === "generated_audio") {
          return true;
        }
        const linked = linkedTracksById.get(variant.linkedTrackId);
        return linked !== undefined && !linked.missing && linked.contentRating !== "explicit";
      };

      const filteredTracks = hydratedExplicit.filter((track) => {
        const hasVariant = isVariantActive(variantByTrackId.get(track.id));
        if (filter === "cleaned" && !hasVariant) {
          return false;
        }
        if (filter === "needs_clean" && hasVariant) {
          return false;
        }
        if (normalizedQuery.length > 0) {
          const haystack =
            `${track.metadata.title} ${track.metadata.artist ?? ""} ${track.metadata.album ?? ""}`.toLowerCase();
          if (!haystack.includes(normalizedQuery)) {
            return false;
          }
        }
        return true;
      });

      const pageTracks = filteredTracks.slice(0, limit);
      const needsSuggestion = pageTracks.some(
        (track) => !isVariantActive(variantByTrackId.get(track.id)),
      );
      let nonExplicitPool: readonly Track[] = [];
      if (needsSuggestion) {
        const rawCandidateRows = rawClient
          .prepare(
            `SELECT ${parts.selectColumnsSql}
             FROM tracks t
             ${parts.joinsSql}
             WHERE t.missing = 0 AND t.content_rating != 'explicit'`,
          )
          .all(...parts.joinParams);
        const candidateRows = rawCandidateRows.map((raw) =>
          rawRowToTrackRow(parseOrThrow(RawTrackRowSchema, raw, "Corrupt candidate Track row")),
        );
        nonExplicitPool = hydrateTrackRows(db, candidateRows);
      }

      return pageTracks.map((track) => {
        const rawVariant = variantByTrackId.get(track.id);
        const cleanVariant = isVariantActive(rawVariant) ? (rawVariant ?? null) : null;
        const linkedTrack =
          cleanVariant?.kind === "linked_track"
            ? (linkedTracksById.get(cleanVariant.linkedTrackId) ?? null)
            : null;
        const suggestedCleanTrack =
          cleanVariant === null
            ? (findOwnedCleanVariantCandidates(track, nonExplicitPool)[0]?.track ?? null)
            : null;
        return {
          track,
          cleanVariant,
          linkedTrack,
          suggestedCleanTrack,
        };
      });
    },

    scanCachedLyricsForExplicit(): LyricsProfanityScanResult {
      const rawRows = rawClient
        .prepare(
          `SELECT
             tl.track_id AS track_id,
             tl.plain_lyrics AS plain_lyrics,
             tl.synced_lrc AS synced_lrc,
             t.content_rating AS content_rating,
             t.content_rating_source AS content_rating_source
           FROM track_lyrics tl
           INNER JOIN tracks t ON t.id = tl.track_id
           WHERE t.missing = 0 AND tl.status = 'found'`,
        )
        .all();

      const rows = rawRows.map((raw) =>
        parseOrThrow(RawLyricsScanRowSchema, raw, "Corrupt lyrics scan row"),
      );

      let scannedCount = 0;
      let markedExplicitCount = 0;
      let markedCleanCount = 0;
      let skippedManualCount = 0;
      const nowIso = new Date().toISOString();

      const updateStmt = rawClient.prepare(
        `UPDATE tracks
         SET content_rating = ?, content_rating_source = 'lyrics', updated_at = ?
         WHERE id = ?`,
      );

      db.transaction(() => {
        for (const row of rows) {
          if (row.content_rating_source === "manual") {
            skippedManualCount += 1;
            continue;
          }
          const text = row.synced_lrc ?? row.plain_lyrics;
          if (!text || text.trim().length === 0) {
            continue;
          }
          scannedCount += 1;
          const detection = detectExplicitLyrics(text);
          if (detection.isExplicit) {
            if (row.content_rating !== "explicit") {
              updateStmt.run("explicit", nowIso, row.track_id);
              markedExplicitCount += 1;
            }
          } else if (row.content_rating === "unknown" && row.content_rating_source === "unknown") {
            updateStmt.run("clean", nowIso, row.track_id);
            markedCleanCount += 1;
          }
        }
      });

      return {
        scannedCount,
        markedExplicitCount,
        markedCleanCount,
        skippedManualCount,
      };
    },
  };
}
