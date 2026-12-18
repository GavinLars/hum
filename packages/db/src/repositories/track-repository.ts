import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  type Preference,
  PreferenceSchema,
  RelativePathSchema,
  type SortDirection,
  SortDirectionSchema,
  TagNameSchema,
  type Track,
  type TrackMetadata,
  TrackMetadataSchema,
} from "@hum/domain";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  type ListCursorPayload,
  type TrackListSortField,
  TrackListSortFieldSchema,
  decodeListCursor,
  decodeSearchCursor,
  encodeListCursor,
  encodeSearchCursor,
} from "../cursor.js";
import { HumDatabaseError } from "../errors.js";
import { buildSafeFtsQuery } from "../fts.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import {
  type HumSchema,
  tagsTable,
  trackGenresTable,
  trackTagsTable,
  tracksTable,
} from "../schema.js";

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;

const NonEmptyStringSchema = z.string().trim().min(1);
const IsoDateTimeSchema = z.iso.datetime({ offset: true });

const PageLimitSchema = z
  .int()
  .min(1, "limit must be at least 1")
  .max(MAX_PAGE_SIZE, `limit must not exceed ${MAX_PAGE_SIZE}`);

const UpsertTrackInputSchema: z.ZodType<UpsertTrackInput> = z.strictObject({
  id: NonEmptyStringSchema.optional(),
  libraryRootId: NonEmptyStringSchema,
  relativePath: RelativePathSchema,
  contentHash: NonEmptyStringSchema,
  codec: NonEmptyStringSchema.max(50),
  bitrateKbps: z.number().finite().nonnegative().nullable(),
  durationSeconds: z.number().finite().nonnegative(),
  sizeBytes: z.int().nonnegative(),
  mtimeMs: z.number().finite().nonnegative(),
  metadata: TrackMetadataSchema,
  preference: PreferenceSchema.optional(),
  tags: z.array(TagNameSchema).max(100).optional(),
  playCount: z.int().nonnegative().optional(),
  addedAt: IsoDateTimeSchema.optional(),
  updatedAt: IsoDateTimeSchema.optional(),
  missing: z.boolean().optional(),
});

export interface UpsertTrackInput {
  readonly id?: string | undefined;
  readonly libraryRootId: string;
  readonly relativePath: string;
  readonly contentHash: string;
  readonly codec: string;
  readonly bitrateKbps: number | null;
  readonly durationSeconds: number;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
  readonly metadata: TrackMetadata;
  readonly preference?: Preference | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly playCount?: number | undefined;
  readonly addedAt?: string | undefined;
  readonly updatedAt?: string | undefined;
  readonly missing?: boolean | undefined;
}

const TrackMetadataPatchSchema: z.ZodType<TrackMetadataPatch> = z.strictObject({
  title: NonEmptyStringSchema.max(500).optional(),
  artist: NonEmptyStringSchema.max(500).nullable().optional(),
  album: NonEmptyStringSchema.max(500).nullable().optional(),
  albumArtist: NonEmptyStringSchema.max(500).nullable().optional(),
  trackNumber: z.int().positive().max(9999).nullable().optional(),
  year: z.int().min(1000).max(9999).nullable().optional(),
  genres: z.array(NonEmptyStringSchema.max(100)).max(50).optional(),
});

export interface TrackMetadataPatch {
  readonly title?: string | undefined;
  readonly artist?: string | null | undefined;
  readonly album?: string | null | undefined;
  readonly albumArtist?: string | null | undefined;
  readonly trackNumber?: number | null | undefined;
  readonly year?: number | null | undefined;
  readonly genres?: readonly string[] | undefined;
}

const ListTracksInputSchema: z.ZodType<ListTracksInput> = z.strictObject({
  limit: PageLimitSchema.optional(),
  cursor: z.string().min(1).optional(),
  sortBy: TrackListSortFieldSchema.optional(),
  sortDirection: SortDirectionSchema.optional(),
  preference: PreferenceSchema.optional(),
  tag: TagNameSchema.optional(),
  genre: NonEmptyStringSchema.max(100).optional(),
  libraryRootId: NonEmptyStringSchema.optional(),
  includeMissing: z.boolean().optional(),
});

export interface ListTracksInput {
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
  readonly sortBy?: TrackListSortField | undefined;
  readonly sortDirection?: SortDirection | undefined;
  readonly preference?: Preference | undefined;
  readonly tag?: string | undefined;
  readonly genre?: string | undefined;
  readonly libraryRootId?: string | undefined;
  readonly includeMissing?: boolean | undefined;
}

const SearchTracksInputSchema: z.ZodType<SearchTracksInput> = z.strictObject({
  query: z.string().max(500),
  limit: PageLimitSchema.optional(),
  cursor: z.string().min(1).optional(),
  preference: PreferenceSchema.optional(),
  libraryRootId: NonEmptyStringSchema.optional(),
  includeMissing: z.boolean().optional(),
});

export interface SearchTracksInput {
  readonly query: string;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
  readonly preference?: Preference | undefined;
  readonly libraryRootId?: string | undefined;
  readonly includeMissing?: boolean | undefined;
}

export interface TrackPage {
  readonly items: readonly Track[];
  readonly nextCursor: string | null;
  readonly totalCount: number;
}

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
  attachTag(trackId: string, tagName: string): Track | null;
  detachTag(trackId: string, tagName: string): Track | null;
  incrementPlayCount(trackId: string): Track | null;
  setMissing(trackId: string, missing: boolean): Track | null;
}

type TrackRow = typeof tracksTable.$inferSelect;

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

function normalizeGenres(genres: readonly string[]): Array<{ genre: string; normalized: string }> {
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

function defaultSortDirection(sortBy: TrackListSortField): SortDirection {
  return sortBy === "title" || sortBy === "artist" ? "asc" : "desc";
}

function buildListCursorFromRow(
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
  }
}

function buildKeysetWhereClause(cursor: ListCursorPayload): {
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
        clause: `(t.play_count ${op} ? OR (t.play_count = ? AND t.id ${op} ?))`,
        params: [cursor.value, cursor.value, cursor.id],
      };
  }
}

function buildOrderBySql(sortBy: TrackListSortField, sortDirection: SortDirection): string {
  const dir = sortDirection === "asc" ? "ASC" : "DESC";
  switch (sortBy) {
    case "addedAt":
      return `t.added_at ${dir}, t.id ${dir}`;
    case "title":
      return `t.title COLLATE NOCASE ${dir}, t.id ${dir}`;
    case "artist":
      return `(t.artist IS NULL) ASC, t.artist COLLATE NOCASE ${dir}, t.id ${dir}`;
    case "playCount":
      return `t.play_count ${dir}, t.id ${dir}`;
  }
}

const RawTrackRowSchema = z.strictObject({
  id: z.string(),
  library_root_id: z.string(),
  relative_path: z.string(),
  content_hash: z.string(),
  codec: z.string(),
  bitrate_kbps: z.number().nullable(),
  duration_seconds: z.number(),
  size_bytes: z.number(),
  mtime_ms: z.number(),
  title: z.string(),
  artist: z.string().nullable(),
  album: z.string().nullable(),
  album_artist: z.string().nullable(),
  track_number: z.number().nullable(),
  year: z.number().nullable(),
  preference: PreferenceSchema,
  play_count: z.number(),
  added_at: z.string(),
  updated_at: z.string(),
  missing: z.number(),
});

const TRACK_SELECT_COLUMNS: string = Object.keys(RawTrackRowSchema.shape)
  .map((column) => `t.${column}`)
  .join(", ");

const RawSearchTrackRowSchema = z.strictObject({
  ...RawTrackRowSchema.shape,
  rank: z.number(),
});

function rawRowToTrackRow(raw: z.infer<typeof RawTrackRowSchema>): TrackRow {
  return {
    id: raw.id,
    libraryRootId: raw.library_root_id,
    relativePath: raw.relative_path,
    contentHash: raw.content_hash,
    codec: raw.codec,
    bitrateKbps: raw.bitrate_kbps,
    durationSeconds: raw.duration_seconds,
    sizeBytes: raw.size_bytes,
    mtimeMs: raw.mtime_ms,
    title: raw.title,
    artist: raw.artist,
    album: raw.album,
    albumArtist: raw.album_artist,
    trackNumber: raw.track_number,
    year: raw.year,
    preference: raw.preference,
    playCount: raw.play_count,
    addedAt: raw.added_at,
    updatedAt: raw.updated_at,
    missing: raw.missing === 1,
  };
}

export function createTrackRepository(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
): TrackRepository {
  function hydrateRows(rows: readonly TrackRow[]): readonly Track[] {
    if (rows.length === 0) {
      return [];
    }

    const trackIds = rows.map((row) => row.id);
    const genreRows = db
      .select({
        trackId: trackGenresTable.trackId,
        genre: trackGenresTable.genre,
        position: trackGenresTable.position,
      })
      .from(trackGenresTable)
      .where(inArray(trackGenresTable.trackId, trackIds))
      .orderBy(asc(trackGenresTable.position), asc(trackGenresTable.genre))
      .all();

    const tagRows = db
      .select({
        trackId: trackTagsTable.trackId,
        tagName: tagsTable.name,
      })
      .from(trackTagsTable)
      .innerJoin(tagsTable, eq(trackTagsTable.tagId, tagsTable.id))
      .where(inArray(trackTagsTable.trackId, trackIds))
      .orderBy(asc(tagsTable.name))
      .all();

    const genresByTrack = new Map<string, string[]>();
    for (const row of genreRows) {
      const list = genresByTrack.get(row.trackId);
      if (list) {
        list.push(row.genre);
      } else {
        genresByTrack.set(row.trackId, [row.genre]);
      }
    }

    const tagsByTrack = new Map<string, string[]>();
    for (const row of tagRows) {
      const list = tagsByTrack.get(row.trackId);
      if (list) {
        list.push(row.tagName);
      } else {
        tagsByTrack.set(row.trackId, [row.tagName]);
      }
    }

    return rows.map((row) => ({
      id: row.id,
      libraryRootId: row.libraryRootId,
      relativePath: row.relativePath,
      contentHash: row.contentHash,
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
        trackNumber: row.trackNumber,
        year: row.year,
        genres: genresByTrack.get(row.id) ?? [],
      },
      preference: row.preference,
      tags: tagsByTrack.get(row.id) ?? [],
      playCount: row.playCount,
      addedAt: row.addedAt,
      updatedAt: row.updatedAt,
      missing: row.missing,
    }));
  }

  function ensureTagRow(tagName: string, nowIso: string): string {
    const existing = db
      .select({ id: tagsTable.id })
      .from(tagsTable)
      .where(eq(tagsTable.name, tagName))
      .get();
    if (existing) {
      return existing.id;
    }
    const id = randomUUID();
    db.insert(tagsTable)
      .values({ id, name: tagName, createdAt: nowIso })
      .onConflictDoNothing({ target: tagsTable.name })
      .run();
    const persisted = db
      .select({ id: tagsTable.id })
      .from(tagsTable)
      .where(eq(tagsTable.name, tagName))
      .get();
    if (!persisted) {
      throw new HumDatabaseError("CONFLICT", `Failed to create or fetch Tag "${tagName}"`);
    }
    return persisted.id;
  }

  function replaceTrackGenres(trackId: string, genres: readonly string[]): void {
    db.delete(trackGenresTable).where(eq(trackGenresTable.trackId, trackId)).run();
    const normalized = normalizeGenres(genres);
    if (normalized.length === 0) {
      return;
    }
    db.insert(trackGenresTable)
      .values(
        normalized.map((item, position) => ({
          trackId,
          genre: item.genre,
          genreNormalized: item.normalized,
          position,
        })),
      )
      .run();
  }

  function upsertSingleTrackInCurrentTx(parsed: z.infer<typeof UpsertTrackInputSchema>): string {
    const nowIso = new Date().toISOString();
    const existing = db
      .select({ id: tracksTable.id })
      .from(tracksTable)
      .where(
        and(
          eq(tracksTable.libraryRootId, parsed.libraryRootId),
          eq(tracksTable.relativePath, parsed.relativePath),
        ),
      )
      .get();

    if (existing) {
      // Non-destructive re-index: refresh file info without clobbering user TrackMetadata, Preference, or Tags.
      db.update(tracksTable)
        .set({
          contentHash: parsed.contentHash,
          codec: parsed.codec,
          bitrateKbps: parsed.bitrateKbps,
          durationSeconds: parsed.durationSeconds,
          sizeBytes: parsed.sizeBytes,
          mtimeMs: parsed.mtimeMs,
          missing: parsed.missing ?? false,
          updatedAt: parsed.updatedAt ?? nowIso,
        })
        .where(eq(tracksTable.id, existing.id))
        .run();
      return existing.id;
    }

    const id = parsed.id ?? randomUUID();
    const addedAt = parsed.addedAt ?? nowIso;
    const updatedAt = parsed.updatedAt ?? addedAt;

    db.insert(tracksTable)
      .values({
        id,
        libraryRootId: parsed.libraryRootId,
        relativePath: parsed.relativePath,
        contentHash: parsed.contentHash,
        codec: parsed.codec,
        bitrateKbps: parsed.bitrateKbps,
        durationSeconds: parsed.durationSeconds,
        sizeBytes: parsed.sizeBytes,
        mtimeMs: parsed.mtimeMs,
        title: parsed.metadata.title,
        artist: parsed.metadata.artist,
        album: parsed.metadata.album,
        albumArtist: parsed.metadata.albumArtist,
        trackNumber: parsed.metadata.trackNumber,
        year: parsed.metadata.year,
        preference: parsed.preference ?? "neutral",
        playCount: parsed.playCount ?? 0,
        addedAt,
        updatedAt,
        missing: parsed.missing ?? false,
      })
      .run();

    replaceTrackGenres(id, parsed.metadata.genres);

    if (parsed.tags && parsed.tags.length > 0) {
      const uniqueTags = new Set(parsed.tags);
      for (const tagName of uniqueTags) {
        const tagId = ensureTagRow(tagName, nowIso);
        db.insert(trackTagsTable)
          .values({ trackId: id, tagId, createdAt: nowIso })
          .onConflictDoNothing()
          .run();
      }
    }

    return id;
  }

  function getById(id: string): Track | null {
    const validId = parseOrThrow(NonEmptyStringSchema, id, "Invalid Track id");
    const row = db.select().from(tracksTable).where(eq(tracksTable.id, validId)).get();
    if (!row) {
      return null;
    }
    const hydrated = hydrateRows([row]);
    return hydrated[0] ?? null;
  }

  return {
    upsertTrack(input: UpsertTrackInput): Track {
      const parsed = parseOrThrow(UpsertTrackInputSchema, input, "Invalid Track upsert input");
      let trackId: string;
      try {
        trackId = db.transaction(() => upsertSingleTrackInCurrentTx(parsed));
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
        parseOrThrow(UpsertTrackInputSchema, item, `Invalid Track batch item at index ${idx}`),
      );
      if (parsedItems.length === 0) {
        return 0;
      }
      try {
        return db.transaction(() => {
          for (const item of parsedItems) {
            upsertSingleTrackInCurrentTx(item);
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
      const validRootId = parseOrThrow(
        NonEmptyStringSchema,
        libraryRootId,
        "Invalid LibraryRoot id",
      );
      const validRelPath = parseOrThrow(RelativePathSchema, relativePath, "Invalid relativePath");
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
      const validHash = parseOrThrow(NonEmptyStringSchema, contentHash, "Invalid contentHash");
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
      const parsed = parseOrThrow(ListTracksInputSchema, input, "Invalid Track list query");
      const limit = parsed.limit ?? DEFAULT_PAGE_SIZE;
      const sortBy = parsed.sortBy ?? "addedAt";
      const sortDirection = parsed.sortDirection ?? defaultSortDirection(sortBy);
      const includeMissing = parsed.includeMissing ?? false;

      const filterClauses: string[] = [];
      const filterParams: SQLInputValue[] = [];

      if (!includeMissing) {
        filterClauses.push("t.missing = 0");
      }
      if (parsed.preference !== undefined) {
        filterClauses.push("t.preference = ?");
        filterParams.push(parsed.preference);
      }
      if (parsed.libraryRootId !== undefined) {
        filterClauses.push("t.library_root_id = ?");
        filterParams.push(parsed.libraryRootId);
      }
      if (parsed.tag !== undefined) {
        filterClauses.push(
          "EXISTS (SELECT 1 FROM track_tags tt INNER JOIN tags tg ON tg.id = tt.tag_id WHERE tt.track_id = t.id AND tg.name = ?)",
        );
        filterParams.push(parsed.tag);
      }
      if (parsed.genre !== undefined) {
        filterClauses.push(
          "EXISTS (SELECT 1 FROM track_genres tg WHERE tg.track_id = t.id AND tg.genre_normalized = ?)",
        );
        filterParams.push(parsed.genre.toLowerCase());
      }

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
        rawRowToTrackRow(parseOrThrow(RawTrackRowSchema, raw, "Corrupt Track row")),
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
      const parsed = parseOrThrow(SearchTracksInputSchema, input, "Invalid Track search query");
      const limit = parsed.limit ?? DEFAULT_PAGE_SIZE;
      const includeMissing = parsed.includeMissing ?? false;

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

      const filterClauses: string[] = ["tracks_fts MATCH ?"];
      const filterParams: SQLInputValue[] = [ftsQuery];

      if (!includeMissing) {
        filterClauses.push("t.missing = 0");
      }
      if (parsed.preference !== undefined) {
        filterClauses.push("t.preference = ?");
        filterParams.push(parsed.preference);
      }
      if (parsed.libraryRootId !== undefined) {
        filterClauses.push("t.library_root_id = ?");
        filterParams.push(parsed.libraryRootId);
      }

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
        parseOrThrow(RawSearchTrackRowSchema, raw, "Corrupt Track search row"),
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
      const validId = parseOrThrow(NonEmptyStringSchema, trackId, "Invalid Track id");
      const parsedPatch = parseOrThrow(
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
        if (parsedPatch.trackNumber !== undefined) {
          updatePayload.trackNumber = parsedPatch.trackNumber;
        }
        if (parsedPatch.year !== undefined) {
          updatePayload.year = parsedPatch.year;
        }

        db.update(tracksTable).set(updatePayload).where(eq(tracksTable.id, validId)).run();

        if (parsedPatch.genres !== undefined) {
          replaceTrackGenres(validId, parsedPatch.genres);
        }

        return true;
      });

      return updated ? getById(validId) : null;
    },

    setPreference(trackId: string, preference: Preference): Track | null {
      const validId = parseOrThrow(NonEmptyStringSchema, trackId, "Invalid Track id");
      const validPref = parseOrThrow(PreferenceSchema, preference, "Invalid Preference");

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

    attachTag(trackId: string, tagName: string): Track | null {
      const validId = parseOrThrow(NonEmptyStringSchema, trackId, "Invalid Track id");
      const validTagName = parseOrThrow(TagNameSchema, tagName, "Invalid Tag name");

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
        const tagId = ensureTagRow(validTagName, nowIso);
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
      const validId = parseOrThrow(NonEmptyStringSchema, trackId, "Invalid Track id");
      const validTagName = parseOrThrow(TagNameSchema, tagName, "Invalid Tag name");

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
      const validId = parseOrThrow(NonEmptyStringSchema, trackId, "Invalid Track id");
      const result = db
        .update(tracksTable)
        .set({
          playCount: sql`${tracksTable.playCount} + 1`,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(tracksTable.id, validId))
        .run();

      if (result.changes === 0) {
        return null;
      }
      return getById(validId);
    },

    setMissing(trackId: string, missing: boolean): Track | null {
      const validId = parseOrThrow(NonEmptyStringSchema, trackId, "Invalid Track id");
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
  };
}
