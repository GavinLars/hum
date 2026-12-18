import { type SortDirection, SortDirectionSchema } from "@hum/domain";
import { z } from "zod";
import { HumDatabaseError } from "./errors.js";

export const TrackListSortFieldSchema = z.enum(["addedAt", "title", "artist", "playCount"]);
export type TrackListSortField = z.infer<typeof TrackListSortFieldSchema>;

const ListCursorPayloadSchema = z.discriminatedUnion("sortBy", [
  z.strictObject({
    kind: z.literal("list"),
    sortBy: z.literal("addedAt"),
    sortDirection: SortDirectionSchema,
    value: z.string(),
    id: z.string().min(1),
  }),
  z.strictObject({
    kind: z.literal("list"),
    sortBy: z.literal("title"),
    sortDirection: SortDirectionSchema,
    value: z.string(),
    id: z.string().min(1),
  }),
  z.strictObject({
    kind: z.literal("list"),
    sortBy: z.literal("artist"),
    sortDirection: SortDirectionSchema,
    value: z.string().nullable(),
    id: z.string().min(1),
  }),
  z.strictObject({
    kind: z.literal("list"),
    sortBy: z.literal("playCount"),
    sortDirection: SortDirectionSchema,
    value: z.int().nonnegative(),
    id: z.string().min(1),
  }),
]);

export type ListCursorPayload = z.infer<typeof ListCursorPayloadSchema>;

const SearchCursorPayloadSchema = z.strictObject({
  kind: z.literal("search"),
  ftsQuery: z.string().min(1),
  rank: z.number().finite(),
  id: z.string().min(1),
});

export type SearchCursorPayload = z.infer<typeof SearchCursorPayloadSchema>;

function encodeBase64UrlJson(payload: unknown): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeBase64UrlJson(cursor: string): unknown {
  if (cursor.length === 0 || cursor.length > 2048) {
    throw new HumDatabaseError("INVALID_CURSOR", "Cursor length is invalid");
  }
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    return JSON.parse(raw) as unknown;
  } catch (err) {
    throw new HumDatabaseError("INVALID_CURSOR", "Malformed pagination cursor", { cause: err });
  }
}

export function encodeListCursor(payload: ListCursorPayload): string {
  return encodeBase64UrlJson(payload);
}

export function decodeListCursor(
  cursor: string,
  expectedSortBy: TrackListSortField,
  expectedDirection: SortDirection,
): ListCursorPayload {
  const parsed = ListCursorPayloadSchema.safeParse(decodeBase64UrlJson(cursor));
  if (!parsed.success) {
    throw new HumDatabaseError("INVALID_CURSOR", "Invalid track list pagination cursor");
  }
  if (parsed.data.sortBy !== expectedSortBy || parsed.data.sortDirection !== expectedDirection) {
    throw new HumDatabaseError(
      "INVALID_CURSOR",
      "Pagination cursor does not match the requested sort order",
    );
  }
  return parsed.data;
}

export function encodeSearchCursor(payload: SearchCursorPayload): string {
  return encodeBase64UrlJson(payload);
}

export function decodeSearchCursor(cursor: string, expectedFtsQuery: string): SearchCursorPayload {
  const parsed = SearchCursorPayloadSchema.safeParse(decodeBase64UrlJson(cursor));
  if (!parsed.success) {
    throw new HumDatabaseError("INVALID_CURSOR", "Invalid search pagination cursor");
  }
  if (parsed.data.ftsQuery !== expectedFtsQuery) {
    throw new HumDatabaseError(
      "INVALID_CURSOR",
      "Search cursor does not match the requested query",
    );
  }
  return parsed.data;
}
