import type { DatabaseSync } from "node:sqlite";
import {
  ArtworkHashSchema,
  type ContentRating,
  ContentRatingSchema,
  type ContentRatingSource,
  ContentRatingSourceSchema,
  type Preference,
  PreferenceSchema,
  RelativePathSchema,
  TagNameSchema,
  type Track,
} from "@hum/domain";
import { and, desc, eq, sql } from "drizzle-orm";
import {
  type TrackListSortField,
  decodeListCursor,
  decodeSearchCursor,
  encodeSearchCursor,
} from "../cursor.js";
import { HumDatabaseError } from "../errors.js";
import { buildSafeFtsQuery } from "../fts.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import { type HumSchema, tagsTable, trackTagsTable, tracksTable } from "../schema.js";
import {
  DEFAULT_PAGE_SIZE,
  type ListTracksInput,
  ListTracksInputSchema,
  MAX_PAGE_SIZE,
  NonEmptyStringSchema,
  type SearchTracksInput,
  SearchTracksInputSchema,
  type TrackMetadataPatch,
  TrackMetadataPatchSchema,
  type TrackPage,
  type UpsertTrackInput,
  UpsertTrackInputSchema,
  buildTrackListFilterClauses,
  buildTrackSearchFilterClauses,
  ensureTagRow,
  parseTrackOrThrow,
  replaceTrackGenres,
  upsertSingleTrackInCurrentTx,
} from "./track-mutation-helpers.js";
import {
  type LiveRecordingCounts,
  RawSearchTrackRowSchema,
  RawTrackRowSchema,
  TRACK_SELECT_COLUMNS,
  type TrackRow,
  buildKeysetWhereClause,
  buildListCursorFromRow,
  buildOrderBySql,
  defaultSortDirection,
  hydrateTrackRows,
  queryLiveRecordingCounts,
  rawRowToTrackRow,
} from "./track-query-helpers.js";

export {
  DEFAULT_PAGE_SIZE,
  type ListTracksInput,
  MAX_PAGE_SIZE,
  type SearchTracksInput,
  type TrackMetadataPatch,
  type TrackPage,
  type UpsertTrackInput,
};

export interface TrackRepository {
  upsertTrack(input: UpsertTrackInput): Track;
  insertTracksBatch(inputs: readonly UpsertTrackInput[]): number;
  getById(id: string): Track | null;
  getByLibraryRootAndPath(libraryRootId: string, relativePath: string): Track | null;
  findByContentHash(contentHash: string): readonly Track[];
  list(input?: ListTracksInput): TrackPage;
  search(input: SearchTracksInput): TrackPage;
  updateMetadata(trackId: string, patch: TrackMetadataPatch): Track | null;
  setPreference(trackId: string, preference: Preference): Track | null;
  setContentRating(
    trackId: string,
    contentRating: ContentRating,
    source?: ContentRatingSource,
  ): Track | null;
  attachTag(trackId: string, tagName: string): Track | null;
  detachTag(trackId: string, tagName: string): Track | null;
  incrementPlayCount(trackId: string): Track | null;
  setMissing(trackId: string, missing: boolean): Track | null;
  setArtworkHash(trackId: string, artworkHash: string | null): Track | null;
  getLiveRecordingCounts(): LiveRecordingCounts;
}

export function createTrackRepository(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
): TrackRepository {
  function hydrateRows(rows: readonly TrackRow[]): readonly Track[] {
    return hydrateTrackRows(db, rows);
  }

  function getById(id: string): Track | null {
    const validId = parseTrackOrThrow(NonEmptyStringSchema, id, "Invalid Track id");
    const row = db.select().from(tracksTable).where(eq(tracksTable.id, validId)).get();
    if (!row) {
      return null;
    }
    const hydrated = hydrateRows([row]);
    return hydrated[0] ?? null;
  }

  return {
    upsertTrack(input: UpsertTrackInput): Track {
      const parsed = parseTrackOrThrow(UpsertTrackInputSchema, input, "Invalid Track upsert input");
      let trackId: string;
      try {
        trackId = db.transaction(() => upsertSingleTrackInCurrentTx(db, parsed));
      } catch (err) {
        if (err instanceof HumDatabaseError) {
          throw err;
        }
        throw new HumDatabaseError(
          "CONFLICT",
          `Track upsert failed constraint check: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err },
        );
      }
      const track = getById(trackId);
      if (!track) {
        throw new HumDatabaseError("NOT_FOUND", `Track "${trackId}" was not found after upsert`);
      }
      return track;
    },

    insertTracksBatch(inputs: readonly UpsertTrackInput[]): number {
      const parsedItems = inputs.map((item, idx) =>
        parseTrackOrThrow(UpsertTrackInputSchema, item, `Invalid Track batch item at index ${idx}`),
      );
      if (parsedItems.length === 0) {
        return 0;
      }
      try {
        return db.transaction(() => {
          for (const item of parsedItems) {
            upsertSingleTrackInCurrentTx(db, item);
          }
          return parsedItems.length;
        });
      } catch (err) {
        if (err instanceof HumDatabaseError) {
          throw err;
        }
        throw new HumDatabaseError(
          "CONFLICT",
          `Track batch insert failed constraint check: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err },
        );
      }
    },

    getById,

    getByLibraryRootAndPath(libraryRootId: string, relativePath: string): Track | null {
      const validRootId = parseTrackOrThrow(
        NonEmptyStringSchema,
        libraryRootId,
        "Invalid LibraryRoot id",
      );
      const validRelPath = parseTrackOrThrow(
        RelativePathSchema,
        relativePath,
        "Invalid relativePath",
      );
      const row = db
        .select()
        .from(tracksTable)
        .where(
          and(
            eq(tracksTable.libraryRootId, validRootId),
            eq(tracksTable.relativePath, validRelPath),
          ),
        )
        .get();
      if (!row) {
        return null;
      }
      return hydrateRows([row])[0] ?? null;
    },

    findByContentHash(contentHash: string): readonly Track[] {
      const validHash = parseTrackOrThrow(NonEmptyStringSchema, contentHash, "Invalid contentHash");
      const rows = db
        .select()
        .from(tracksTable)
        .where(eq(tracksTable.contentHash, validHash))
        .orderBy(desc(tracksTable.addedAt), desc(tracksTable.id))
        .limit(MAX_PAGE_SIZE)
        .all();
      return hydrateRows(rows);
    },

    list(input: ListTracksInput = {}): TrackPage {
      const parsed = parseTrackOrThrow(ListTracksInputSchema, input, "Invalid Track list query");
      const limit = parsed.limit ?? DEFAULT_PAGE_SIZE;
      const defaultSort: TrackListSortField =
        parsed.album !== undefined || parsed.artist !== undefined ? "trackNumber" : "addedAt";
      const sortBy = parsed.sortBy ?? defaultSort;
      const sortDirection = parsed.sortDirection ?? defaultSortDirection(sortBy);

      const { clauses: filterClauses, params: filterParams } = buildTrackListFilterClauses(parsed);
      const baseWhereSql = filterClauses.length > 0 ? `WHERE ${filterClauses.join(" AND ")}` : "";

      const countRow = rawClient
        .prepare(`SELECT COUNT(*) AS total FROM tracks t ${baseWhereSql}`)
        .get(...filterParams);
      const totalCount = typeof countRow?.total === "number" ? countRow.total : 0;

      const pageClauses = [...filterClauses];
      const pageParams = [...filterParams];

      if (parsed.cursor !== undefined) {
        const decoded = decodeListCursor(parsed.cursor, sortBy, sortDirection);
        const keyset = buildKeysetWhereClause(decoded);
        pageClauses.push(keyset.clause);
        pageParams.push(...keyset.params);
      }

      const pageWhereSql = pageClauses.length > 0 ? `WHERE ${pageClauses.join(" AND ")}` : "";
      const orderBySql = buildOrderBySql(sortBy, sortDirection);

      const rawRows = rawClient
        .prepare(
          `SELECT ${TRACK_SELECT_COLUMNS} FROM tracks t ${pageWhereSql} ORDER BY ${orderBySql} LIMIT ?`,
        )
        .all(...pageParams, limit + 1);

      const hasMore = rawRows.length > limit;
      const pageRawRows = hasMore ? rawRows.slice(0, limit) : rawRows;
      const trackRows = pageRawRows.map((raw) =>
        rawRowToTrackRow(parseTrackOrThrow(RawTrackRowSchema, raw, "Corrupt Track row")),
      );

      const lastRow = trackRows[trackRows.length - 1];
      const nextCursor =
        hasMore && lastRow ? buildListCursorFromRow(lastRow, sortBy, sortDirection) : null;

      return {
        items: hydrateRows(trackRows),
        nextCursor,
        totalCount,
      };
    },

    search(input: SearchTracksInput): TrackPage {
      const parsed = parseTrackOrThrow(
        SearchTracksInputSchema,
        input,
        "Invalid Track search query",
      );
      const limit = parsed.limit ?? DEFAULT_PAGE_SIZE;

      const ftsQuery = buildSafeFtsQuery(parsed.query);
      if (ftsQuery === null) {
        if (parsed.cursor !== undefined) {
          throw new HumDatabaseError("INVALID_CURSOR", "Cannot paginate an empty search query");
        }
        return {
          items: [],
          nextCursor: null,
          totalCount: 0,
        };
      }

      const { clauses: filterClauses, params: filterParams } = buildTrackSearchFilterClauses(
        ftsQuery,
        parsed,
      );
      const baseWhereSql = `WHERE ${filterClauses.join(" AND ")}`;

      const countRow = rawClient
        .prepare(
          `SELECT COUNT(*) AS total
           FROM tracks_fts
           INNER JOIN tracks t ON t.rowid = tracks_fts.rowid
           ${baseWhereSql}`,
        )
        .get(...filterParams);
      const totalCount = typeof countRow?.total === "number" ? countRow.total : 0;

      const pageClauses = [...filterClauses];
      const pageParams = [...filterParams];

      if (parsed.cursor !== undefined) {
        const decoded = decodeSearchCursor(parsed.cursor, ftsQuery);
        pageClauses.push("(bm25(tracks_fts) > ? OR (bm25(tracks_fts) = ? AND t.id > ?))");
        pageParams.push(decoded.rank, decoded.rank, decoded.id);
      }

      const pageWhereSql = `WHERE ${pageClauses.join(" AND ")}`;

      const rawRows = rawClient
        .prepare(
          `SELECT ${TRACK_SELECT_COLUMNS}, bm25(tracks_fts) AS rank
           FROM tracks_fts
           INNER JOIN tracks t ON t.rowid = tracks_fts.rowid
           ${pageWhereSql}
           ORDER BY bm25(tracks_fts) ASC, t.id ASC
           LIMIT ?`,
        )
        .all(...pageParams, limit + 1);

      const hasMore = rawRows.length > limit;
      const pageRawRows = hasMore ? rawRows.slice(0, limit) : rawRows;
      const parsedSearchRows = pageRawRows.map((raw) =>
        parseTrackOrThrow(RawSearchTrackRowSchema, raw, "Corrupt Track search row"),
      );
      const trackRows = parsedSearchRows.map(rawRowToTrackRow);

      const lastSearchRow = parsedSearchRows[parsedSearchRows.length - 1];
      const nextCursor =
        hasMore && lastSearchRow
          ? encodeSearchCursor({
              kind: "search",
              ftsQuery,
              rank: lastSearchRow.rank,
              id: lastSearchRow.id,
            })
          : null;

      return {
        items: hydrateRows(trackRows),
        nextCursor,
        totalCount,
      };
    },

    updateMetadata(trackId: string, patch: TrackMetadataPatch): Track | null {
      const validId = parseTrackOrThrow(NonEmptyStringSchema, trackId, "Invalid Track id");
      const parsedPatch = parseTrackOrThrow(
        TrackMetadataPatchSchema,
        patch,
        "Invalid TrackMetadata patch",
      );

      const updated = db.transaction(() => {
        const existing = db
          .select({ id: tracksTable.id })
          .from(tracksTable)
          .where(eq(tracksTable.id, validId))
          .get();
        if (!existing) {
          return false;
        }

        const nowIso = new Date().toISOString();
        const updatePayload: Partial<typeof tracksTable.$inferInsert> = {
          updatedAt: nowIso,
        };

        if (parsedPatch.title !== undefined) {
          updatePayload.title = parsedPatch.title;
        }
        if (parsedPatch.artist !== undefined) {
          updatePayload.artist = parsedPatch.artist;
        }
        if (parsedPatch.album !== undefined) {
          updatePayload.album = parsedPatch.album;
        }
        if (parsedPatch.albumArtist !== undefined) {
          updatePayload.albumArtist = parsedPatch.albumArtist;
        }
        if (parsedPatch.discNumber !== undefined) {
          updatePayload.discNumber = parsedPatch.discNumber;
        }
        if (parsedPatch.trackNumber !== undefined) {
          updatePayload.trackNumber = parsedPatch.trackNumber;
        }
        if (parsedPatch.year !== undefined) {
          updatePayload.year = parsedPatch.year;
        }

        db.update(tracksTable).set(updatePayload).where(eq(tracksTable.id, validId)).run();

        if (parsedPatch.genres !== undefined) {
          replaceTrackGenres(db, validId, parsedPatch.genres);
        }

        return true;
      });

      return updated ? getById(validId) : null;
    },

    setPreference(trackId: string, preference: Preference): Track | null {
      const validId = parseTrackOrThrow(NonEmptyStringSchema, trackId, "Invalid Track id");
      const validPref = parseTrackOrThrow(PreferenceSchema, preference, "Invalid Preference");

      const result = db
        .update(tracksTable)
        .set({ preference: validPref, updatedAt: new Date().toISOString() })
        .where(eq(tracksTable.id, validId))
        .run();

      if (result.changes === 0) {
        return null;
      }
      return getById(validId);
    },

    setContentRating(
      trackId: string,
      contentRating: ContentRating,
      source: ContentRatingSource = "manual",
    ): Track | null {
      const validId = parseTrackOrThrow(NonEmptyStringSchema, trackId, "Invalid Track id");
      const validRating = parseTrackOrThrow(
        ContentRatingSchema,
        contentRating,
        "Invalid ContentRating",
      );
      const validSource = parseTrackOrThrow(
        ContentRatingSourceSchema,
        source,
        "Invalid ContentRatingSource",
      );

      const result = db
        .update(tracksTable)
        .set({
          contentRating: validRating,
          contentRatingSource: validSource,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(tracksTable.id, validId))
        .run();

      if (result.changes === 0) {
        return null;
      }
      return getById(validId);
    },

    attachTag(trackId: string, tagName: string): Track | null {
      const validId = parseTrackOrThrow(NonEmptyStringSchema, trackId, "Invalid Track id");
      const validTagName = parseTrackOrThrow(TagNameSchema, tagName, "Invalid Tag name");

      const attached = db.transaction(() => {
        const existing = db
          .select({ id: tracksTable.id })
          .from(tracksTable)
          .where(eq(tracksTable.id, validId))
          .get();
        if (!existing) {
          return false;
        }

        const nowIso = new Date().toISOString();
        const tagId = ensureTagRow(db, validTagName, nowIso);
        db.insert(trackTagsTable)
          .values({ trackId: validId, tagId, createdAt: nowIso })
          .onConflictDoNothing()
          .run();
        db.update(tracksTable).set({ updatedAt: nowIso }).where(eq(tracksTable.id, validId)).run();
        return true;
      });

      return attached ? getById(validId) : null;
    },

    detachTag(trackId: string, tagName: string): Track | null {
      const validId = parseTrackOrThrow(NonEmptyStringSchema, trackId, "Invalid Track id");
      const validTagName = parseTrackOrThrow(TagNameSchema, tagName, "Invalid Tag name");

      const found = db.transaction(() => {
        const existing = db
          .select({ id: tracksTable.id })
          .from(tracksTable)
          .where(eq(tracksTable.id, validId))
          .get();
        if (!existing) {
          return false;
        }

        const tagRow = db
          .select({ id: tagsTable.id })
          .from(tagsTable)
          .where(eq(tagsTable.name, validTagName))
          .get();

        if (tagRow) {
          db.delete(trackTagsTable)
            .where(and(eq(trackTagsTable.trackId, validId), eq(trackTagsTable.tagId, tagRow.id)))
            .run();
          db.update(tracksTable)
            .set({ updatedAt: new Date().toISOString() })
            .where(eq(tracksTable.id, validId))
            .run();
        }

        return true;
      });

      return found ? getById(validId) : null;
    },

    incrementPlayCount(trackId: string): Track | null {
      const validId = parseTrackOrThrow(NonEmptyStringSchema, trackId, "Invalid Track id");
      const nowIso = new Date().toISOString();
      const result = db
        .update(tracksTable)
        .set({
          playCount: sql`${tracksTable.playCount} + 1`,
          lastPlayedAt: nowIso,
          updatedAt: nowIso,
        })
        .where(eq(tracksTable.id, validId))
        .run();

      if (result.changes === 0) {
        return null;
      }
      return getById(validId);
    },

    setMissing(trackId: string, missing: boolean): Track | null {
      const validId = parseTrackOrThrow(NonEmptyStringSchema, trackId, "Invalid Track id");
      const result = db
        .update(tracksTable)
        .set({ missing, updatedAt: new Date().toISOString() })
        .where(eq(tracksTable.id, validId))
        .run();

      if (result.changes === 0) {
        return null;
      }
      return getById(validId);
    },

    setArtworkHash(trackId: string, artworkHash: string | null): Track | null {
      const validId = parseTrackOrThrow(NonEmptyStringSchema, trackId, "Invalid Track id");
      const validHash = parseTrackOrThrow(
        ArtworkHashSchema.nullable(),
        artworkHash,
        "Invalid artworkHash",
      );
      const result = db
        .update(tracksTable)
        .set({ artworkHash: validHash, updatedAt: new Date().toISOString() })
        .where(eq(tracksTable.id, validId))
        .run();

      if (result.changes === 0) {
        return null;
      }
      return getById(validId);
    },

    getLiveRecordingCounts(): LiveRecordingCounts {
      return queryLiveRecordingCounts(rawClient);
    },
  };
}
