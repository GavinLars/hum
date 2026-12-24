import {
  type Lyrics,
  LyricsSchema,
  type LyricsSource,
  LyricsSourceSchema,
  LyricsSyncOffsetMsSchema,
  parseLrc,
} from "@hum/domain";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import { type HumSchema, trackLyricsTable } from "../schema.js";

const IsoDateTimeSchema = z.iso.datetime({ offset: true });
const NonEmptyIdSchema = z.string().trim().min(1).max(200);

export type UpsertTrackLyricsInput =
  | {
      readonly trackId: string;
      readonly status: "found";
      readonly source: LyricsSource;
      readonly plainLyrics: string | null;
      readonly syncedLrc: string | null;
      readonly fetchedAt?: string | undefined;
    }
  | {
      readonly trackId: string;
      readonly status: "not_found";
      readonly source?: null | undefined;
      readonly plainLyrics?: null | undefined;
      readonly syncedLrc?: null | undefined;
      readonly fetchedAt?: string | undefined;
    };

const UpsertTrackLyricsInputSchema: z.ZodType<UpsertTrackLyricsInput> = z
  .discriminatedUnion("status", [
    z.strictObject({
      trackId: NonEmptyIdSchema,
      status: z.literal("found"),
      source: LyricsSourceSchema,
      plainLyrics: z.string().nullable(),
      syncedLrc: z.string().nullable(),
      fetchedAt: IsoDateTimeSchema.optional(),
    }),
    z.strictObject({
      trackId: NonEmptyIdSchema,
      status: z.literal("not_found"),
      source: z.null().optional(),
      plainLyrics: z.null().optional(),
      syncedLrc: z.null().optional(),
      fetchedAt: IsoDateTimeSchema.optional(),
    }),
  ])
  .refine(
    (value) =>
      value.status === "not_found" ||
      (value.plainLyrics !== null && value.plainLyrics.trim().length > 0) ||
      (value.syncedLrc !== null && value.syncedLrc.trim().length > 0),
    "Found Lyrics must provide non-empty plainLyrics or syncedLrc",
  );

export interface LyricsRepository {
  getByTrackId(trackId: string): Lyrics | null;
  upsert(input: UpsertTrackLyricsInput): Lyrics;
  setSyncOffsetMs(trackId: string, syncOffsetMs: number): Lyrics | null;
  deleteByTrackId(trackId: string): boolean;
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

function normalizeOptionalText(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  return value.trim().length > 0 ? value : null;
}

function rowToLyrics(row: typeof trackLyricsTable.$inferSelect): Lyrics {
  if (row.status === "not_found") {
    return LyricsSchema.parse({
      trackId: row.trackId,
      status: "not_found",
      source: null,
      plainLyrics: null,
      syncedLrc: null,
      syncedLines: [],
      hasWordTimings: false,
      fetchedAt: row.fetchedAt,
    });
  }

  const parsedLrc = row.syncedLrc ? parseLrc(row.syncedLrc) : null;
  const syncedLines = parsedLrc ? parsedLrc.lines : [];
  const hasWordTimings = parsedLrc ? parsedLrc.hasWordTimings : false;
  const plainLyrics =
    row.plainLyrics !== null
      ? row.plainLyrics
      : parsedLrc && parsedLrc.plainText.length > 0
        ? parsedLrc.plainText
        : null;

  return LyricsSchema.parse({
    trackId: row.trackId,
    status: "found",
    source: row.source,
    plainLyrics,
    syncedLrc: row.syncedLrc,
    syncedLines,
    hasWordTimings,
    syncOffsetMs: row.syncOffsetMs,
    fetchedAt: row.fetchedAt,
  });
}

export function createLyricsRepository(db: NodeSQLiteDatabase<HumSchema>): LyricsRepository {
  return {
    getByTrackId(trackId: string): Lyrics | null {
      const validTrackId = parseOrThrow(NonEmptyIdSchema, trackId, "Invalid Track id");
      const row = db
        .select()
        .from(trackLyricsTable)
        .where(eq(trackLyricsTable.trackId, validTrackId))
        .get();
      if (!row) {
        return null;
      }
      return rowToLyrics(row);
    },

    upsert(input: UpsertTrackLyricsInput): Lyrics {
      const parsed = parseOrThrow(UpsertTrackLyricsInputSchema, input, "Invalid Lyrics input");
      const fetchedAt = parsed.fetchedAt ?? new Date().toISOString();

      const record: typeof trackLyricsTable.$inferInsert =
        parsed.status === "not_found"
          ? {
              trackId: parsed.trackId,
              source: null,
              plainLyrics: null,
              syncedLrc: null,
              status: "not_found",
              fetchedAt,
              syncOffsetMs: 0,
            }
          : {
              trackId: parsed.trackId,
              source: parsed.source,
              plainLyrics: normalizeOptionalText(parsed.plainLyrics),
              syncedLrc: normalizeOptionalText(parsed.syncedLrc),
              status: "found",
              fetchedAt,
              syncOffsetMs: 0,
            };

      try {
        db.insert(trackLyricsTable)
          .values(record)
          .onConflictDoUpdate({
            target: trackLyricsTable.trackId,
            set: {
              source: record.source,
              plainLyrics: record.plainLyrics,
              syncedLrc: record.syncedLrc,
              status: record.status,
              fetchedAt: record.fetchedAt,
              syncOffsetMs: record.syncOffsetMs,
            },
          })
          .run();
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        if (/FOREIGN KEY constraint failed/i.test(message)) {
          throw new HumDatabaseError("NOT_FOUND", `Track "${parsed.trackId}" does not exist`, {
            cause: err,
          });
        }
        throw new HumDatabaseError(
          "CONFLICT",
          `Failed to persist Lyrics for Track "${parsed.trackId}": ${message}`,
          { cause: err },
        );
      }

      const persisted = db
        .select()
        .from(trackLyricsTable)
        .where(eq(trackLyricsTable.trackId, parsed.trackId))
        .get();
      if (!persisted) {
        throw new HumDatabaseError(
          "CONFLICT",
          `Failed to read persisted Lyrics for Track "${parsed.trackId}"`,
        );
      }
      return rowToLyrics(persisted);
    },

    setSyncOffsetMs(trackId: string, syncOffsetMs: number): Lyrics | null {
      const validTrackId = parseOrThrow(NonEmptyIdSchema, trackId, "Invalid Track id");
      const validOffsetMs = parseOrThrow(
        LyricsSyncOffsetMsSchema,
        syncOffsetMs,
        "Invalid Lyrics syncOffsetMs",
      );
      const existing = db
        .select()
        .from(trackLyricsTable)
        .where(eq(trackLyricsTable.trackId, validTrackId))
        .get();
      if (!existing || existing.status !== "found") {
        return null;
      }
      db.update(trackLyricsTable)
        .set({ syncOffsetMs: validOffsetMs })
        .where(eq(trackLyricsTable.trackId, validTrackId))
        .run();
      const updated = db
        .select()
        .from(trackLyricsTable)
        .where(eq(trackLyricsTable.trackId, validTrackId))
        .get();
      return updated ? rowToLyrics(updated) : null;
    },

    deleteByTrackId(trackId: string): boolean {
      const validTrackId = parseOrThrow(NonEmptyIdSchema, trackId, "Invalid Track id");
      const existing = db
        .select({ trackId: trackLyricsTable.trackId })
        .from(trackLyricsTable)
        .where(eq(trackLyricsTable.trackId, validTrackId))
        .get();
      if (!existing) {
        return false;
      }
      db.delete(trackLyricsTable).where(eq(trackLyricsTable.trackId, validTrackId)).run();
      return true;
    },
  };
}
