import { randomUUID } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";
import {
  ArtworkHashSchema,
  type ContentRating,
  ContentRatingSchema,
  type ContentRatingSource,
  ContentRatingSourceSchema,
  type Preference,
  PreferenceSchema,
  RelativePathSchema,
  type SortDirection,
  SortDirectionSchema,
  TagNameSchema,
  type Track,
  type TrackMetadata,
  TrackMetadataSchema,
  extractPrimaryArtist,
  isVibeTagName,
} from "@hum/domain";
import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { type TrackListSortField, TrackListSortFieldSchema } from "../cursor.js";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import {
  type HumSchema,
  profileTrackPreferencesTable,
  profilesTable,
  tagsTable,
  trackGenresTable,
  trackTagsTable,
  trackVibeOverridesTable,
  tracksTable,
} from "../schema.js";
import {
  EXCLUDE_UNCLEANED_EXPLICIT_SQL,
  EXCLUDE_UNLIKED_LIVE_SQL,
  ONLY_HIDDEN_LIVE_SQL,
  PROFILE_PREFERENCE_EXPR,
  normalizeGenres,
} from "./track-query-helpers.js";

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;

export const NonEmptyStringSchema = z.string().trim().min(1);
export const IsoDateTimeSchema = z.iso.datetime({ offset: true });

export const PageLimitSchema = z
  .int()
  .min(1, "limit must be at least 1")
  .max(MAX_PAGE_SIZE, `limit must not exceed ${MAX_PAGE_SIZE}`);

export interface UpsertTrackInput {
  readonly id?: string | undefined;
  readonly libraryRootId: string;
  readonly relativePath: string;
  readonly contentHash: string;
  readonly artworkHash?: string | null | undefined;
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
  readonly contentRating?: ContentRating | undefined;
  readonly contentRatingSource?: ContentRatingSource | undefined;
}

export const UpsertTrackInputSchema: z.ZodType<UpsertTrackInput> = z.strictObject({
  id: NonEmptyStringSchema.optional(),
  libraryRootId: NonEmptyStringSchema,
  relativePath: RelativePathSchema,
  contentHash: NonEmptyStringSchema,
  artworkHash: ArtworkHashSchema.nullable().optional(),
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
  contentRating: ContentRatingSchema.optional(),
  contentRatingSource: ContentRatingSourceSchema.optional(),
});

export interface TrackMetadataPatch {
  readonly title?: string | undefined;
  readonly artist?: string | null | undefined;
  readonly album?: string | null | undefined;
  readonly albumArtist?: string | null | undefined;
  readonly discNumber?: number | null | undefined;
  readonly trackNumber?: number | null | undefined;
  readonly year?: number | null | undefined;
  readonly genres?: readonly string[] | undefined;
}

export const TrackMetadataPatchSchema: z.ZodType<TrackMetadataPatch> = z.strictObject({
  title: NonEmptyStringSchema.max(500).optional(),
  artist: NonEmptyStringSchema.max(500).nullable().optional(),
  album: NonEmptyStringSchema.max(500).nullable().optional(),
  albumArtist: NonEmptyStringSchema.max(500).nullable().optional(),
  discNumber: z.int().positive().max(999).nullable().optional(),
  trackNumber: z.int().positive().max(9999).nullable().optional(),
  year: z.int().min(1000).max(9999).nullable().optional(),
  genres: z.array(NonEmptyStringSchema.max(100)).max(50).optional(),
});

export interface ListTracksInput {
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
  readonly sortBy?: TrackListSortField | undefined;
  readonly sortDirection?: SortDirection | undefined;
  readonly preference?: Preference | undefined;
  readonly tag?: string | undefined;
  readonly genre?: string | undefined;
  readonly artist?: string | undefined;
  readonly album?: string | undefined;
  readonly libraryRootId?: string | undefined;
  readonly includeMissing?: boolean | undefined;
  readonly hideLiveRecordings?: boolean | undefined;
  readonly onlyHiddenLive?: boolean | undefined;
  readonly familyMode?: boolean | undefined;
  readonly contentRating?: ContentRating | undefined;
  readonly profileId?: string | undefined;
}

export const ListTracksInputSchema: z.ZodType<ListTracksInput> = z.strictObject({
  limit: PageLimitSchema.optional(),
  cursor: z.string().min(1).optional(),
  sortBy: TrackListSortFieldSchema.optional(),
  sortDirection: SortDirectionSchema.optional(),
  preference: PreferenceSchema.optional(),
  tag: TagNameSchema.optional(),
  genre: NonEmptyStringSchema.max(100).optional(),
  artist: NonEmptyStringSchema.max(500).optional(),
  album: NonEmptyStringSchema.max(500).optional(),
  libraryRootId: NonEmptyStringSchema.optional(),
  includeMissing: z.boolean().optional(),
  hideLiveRecordings: z.boolean().optional(),
  onlyHiddenLive: z.boolean().optional(),
  familyMode: z.boolean().optional(),
  contentRating: ContentRatingSchema.optional(),
  profileId: NonEmptyStringSchema.max(200).optional(),
});

export interface SearchTracksInput {
  readonly query: string;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
  readonly preference?: Preference | undefined;
  readonly libraryRootId?: string | undefined;
  readonly includeMissing?: boolean | undefined;
  readonly hideLiveRecordings?: boolean | undefined;
  readonly onlyHiddenLive?: boolean | undefined;
  readonly familyMode?: boolean | undefined;
  readonly profileId?: string | undefined;
}

export const SearchTracksInputSchema: z.ZodType<SearchTracksInput> = z.strictObject({
  query: z.string().max(500),
  limit: PageLimitSchema.optional(),
  cursor: z.string().min(1).optional(),
  preference: PreferenceSchema.optional(),
  libraryRootId: NonEmptyStringSchema.optional(),
  includeMissing: z.boolean().optional(),
  hideLiveRecordings: z.boolean().optional(),
  onlyHiddenLive: z.boolean().optional(),
  familyMode: z.boolean().optional(),
  profileId: NonEmptyStringSchema.max(200).optional(),
});

export interface TrackPage {
  readonly items: readonly Track[];
  readonly nextCursor: string | null;
  readonly totalCount: number;
}

export function parseTrackOrThrow<T>(schema: z.ZodType<T>, input: unknown, context: string): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new HumDatabaseError(
      "VALIDATION_ERROR",
      `${context}: ${result.error.issues.map((i) => i.message).join("; ")}`,
    );
  }
  return result.data;
}

export function ensureTagRow(
  db: NodeSQLiteDatabase<HumSchema>,
  tagName: string,
  nowIso: string,
): string {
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

export function attachTagInCurrentTx(
  db: NodeSQLiteDatabase<HumSchema>,
  trackId: string,
  tagName: string,
): boolean {
  const existing = db
    .select({ id: tracksTable.id })
    .from(tracksTable)
    .where(eq(tracksTable.id, trackId))
    .get();
  if (!existing) {
    return false;
  }

  const nowIso = new Date().toISOString();
  const tagId = ensureTagRow(db, tagName, nowIso);
  db.insert(trackTagsTable)
    .values({ trackId, tagId, createdAt: nowIso, source: "manual" })
    .onConflictDoUpdate({
      target: [trackTagsTable.trackId, trackTagsTable.tagId],
      set: { source: "manual" },
    })
    .run();

  if (isVibeTagName(tagName)) {
    db.insert(trackVibeOverridesTable)
      .values({ trackId, vibeSlug: tagName, state: "pinned", updatedAt: nowIso })
      .onConflictDoUpdate({
        target: [trackVibeOverridesTable.trackId, trackVibeOverridesTable.vibeSlug],
        set: { state: "pinned", updatedAt: nowIso },
      })
      .run();
  }

  db.update(tracksTable).set({ updatedAt: nowIso }).where(eq(tracksTable.id, trackId)).run();
  return true;
}

export function detachTagInCurrentTx(
  db: NodeSQLiteDatabase<HumSchema>,
  trackId: string,
  tagName: string,
): boolean {
  const existing = db
    .select({ id: tracksTable.id })
    .from(tracksTable)
    .where(eq(tracksTable.id, trackId))
    .get();
  if (!existing) {
    return false;
  }

  const nowIso = new Date().toISOString();
  const tagRow = db
    .select({ id: tagsTable.id })
    .from(tagsTable)
    .where(eq(tagsTable.name, tagName))
    .get();

  if (tagRow) {
    db.delete(trackTagsTable)
      .where(and(eq(trackTagsTable.trackId, trackId), eq(trackTagsTable.tagId, tagRow.id)))
      .run();
  }

  if (isVibeTagName(tagName)) {
    db.insert(trackVibeOverridesTable)
      .values({ trackId, vibeSlug: tagName, state: "suppressed", updatedAt: nowIso })
      .onConflictDoUpdate({
        target: [trackVibeOverridesTable.trackId, trackVibeOverridesTable.vibeSlug],
        set: { state: "suppressed", updatedAt: nowIso },
      })
      .run();
  }

  if (tagRow || isVibeTagName(tagName)) {
    db.update(tracksTable).set({ updatedAt: nowIso }).where(eq(tracksTable.id, trackId)).run();
  }

  return true;
}

export function replaceTrackGenres(
  db: NodeSQLiteDatabase<HumSchema>,
  trackId: string,
  genres: readonly string[],
): void {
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

export function upsertSingleTrackInCurrentTx(
  db: NodeSQLiteDatabase<HumSchema>,
  parsed: UpsertTrackInput,
): string {
  const nowIso = new Date().toISOString();
  const existing = db
    .select({
      id: tracksTable.id,
      contentRatingSource: tracksTable.contentRatingSource,
    })
    .from(tracksTable)
    .where(
      and(
        eq(tracksTable.libraryRootId, parsed.libraryRootId),
        eq(tracksTable.relativePath, parsed.relativePath),
      ),
    )
    .get();

  if (existing) {
    // Non-destructive re-index: refresh file info without clobbering user TrackMetadata,
    // Preference, Tags, or manual ContentRating overrides.
    const updateValues: Partial<typeof tracksTable.$inferInsert> = {
      contentHash: parsed.contentHash,
      codec: parsed.codec,
      bitrateKbps: parsed.bitrateKbps,
      durationSeconds: parsed.durationSeconds,
      sizeBytes: parsed.sizeBytes,
      mtimeMs: parsed.mtimeMs,
      missing: parsed.missing ?? false,
      updatedAt: parsed.updatedAt ?? nowIso,
    };
    if (parsed.artworkHash !== undefined) {
      updateValues.artworkHash = parsed.artworkHash;
    }
    if (
      parsed.contentRating !== undefined &&
      parsed.contentRating !== "unknown" &&
      existing.contentRatingSource !== "manual"
    ) {
      updateValues.contentRating = parsed.contentRating;
      updateValues.contentRatingSource = parsed.contentRatingSource ?? "tag";
    }
    db.update(tracksTable).set(updateValues).where(eq(tracksTable.id, existing.id)).run();
    return existing.id;
  }

  const id = parsed.id ?? randomUUID();
  const addedAt = parsed.addedAt ?? nowIso;
  const updatedAt = parsed.updatedAt ?? addedAt;
  const contentRating = parsed.contentRating ?? "unknown";
  const contentRatingSource =
    parsed.contentRatingSource ?? (contentRating === "unknown" ? "unknown" : "tag");

  db.insert(tracksTable)
    .values({
      id,
      libraryRootId: parsed.libraryRootId,
      relativePath: parsed.relativePath,
      contentHash: parsed.contentHash,
      artworkHash: parsed.artworkHash ?? null,
      codec: parsed.codec,
      bitrateKbps: parsed.bitrateKbps,
      durationSeconds: parsed.durationSeconds,
      sizeBytes: parsed.sizeBytes,
      mtimeMs: parsed.mtimeMs,
      title: parsed.metadata.title,
      artist: parsed.metadata.artist,
      album: parsed.metadata.album,
      albumArtist: parsed.metadata.albumArtist,
      discNumber: parsed.metadata.discNumber ?? null,
      trackNumber: parsed.metadata.trackNumber,
      year: parsed.metadata.year,
      preference: parsed.preference ?? "neutral",
      playCount: parsed.playCount ?? 0,
      addedAt,
      updatedAt,
      missing: parsed.missing ?? false,
      contentRating,
      contentRatingSource,
    })
    .run();

  replaceTrackGenres(db, id, parsed.metadata.genres);

  if (parsed.preference !== undefined && parsed.preference !== "neutral") {
    const defaultProfile = db
      .select({ id: profilesTable.id })
      .from(profilesTable)
      .orderBy(desc(profilesTable.isDefault), asc(profilesTable.createdAt), asc(profilesTable.id))
      .limit(1)
      .get();
    if (defaultProfile) {
      db.insert(profileTrackPreferencesTable)
        .values({
          profileId: defaultProfile.id,
          trackId: id,
          preference: parsed.preference,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: [profileTrackPreferencesTable.profileId, profileTrackPreferencesTable.trackId],
          set: { preference: parsed.preference, updatedAt },
        })
        .run();
    }
  }

  if (parsed.tags && parsed.tags.length > 0) {
    const uniqueTags = new Set(parsed.tags);
    for (const tagName of uniqueTags) {
      const tagId = ensureTagRow(db, tagName, nowIso);
      db.insert(trackTagsTable)
        .values({ trackId: id, tagId, createdAt: nowIso })
        .onConflictDoNothing()
        .run();
    }
  }

  return id;
}

export function buildTrackListFilterClauses(parsed: ListTracksInput): {
  readonly clauses: string[];
  readonly params: SQLInputValue[];
} {
  const clauses: string[] = [];
  const params: SQLInputValue[] = [];

  if (!(parsed.includeMissing ?? false)) {
    clauses.push("t.missing = 0");
  }
  if (parsed.preference !== undefined) {
    clauses.push(`${PROFILE_PREFERENCE_EXPR} = ?`);
    params.push(parsed.preference);
  }
  if (parsed.libraryRootId !== undefined) {
    clauses.push("t.library_root_id = ?");
    params.push(parsed.libraryRootId);
  }
  if (parsed.onlyHiddenLive === true) {
    clauses.push(ONLY_HIDDEN_LIVE_SQL);
  } else if (parsed.hideLiveRecordings === true) {
    clauses.push(EXCLUDE_UNLIKED_LIVE_SQL);
  }
  if (parsed.familyMode === true) {
    clauses.push(EXCLUDE_UNCLEANED_EXPLICIT_SQL);
  }
  if (parsed.contentRating !== undefined) {
    clauses.push("t.content_rating = ?");
    params.push(parsed.contentRating);
  }
  if (parsed.artist !== undefined) {
    clauses.push("hum_primary_artist(t.artist, t.album_artist) = ? COLLATE NOCASE");
    params.push(extractPrimaryArtist(parsed.artist) || parsed.artist);
  }
  if (parsed.album !== undefined) {
    clauses.push("t.album = ?");
    params.push(parsed.album);
  }
  if (parsed.tag !== undefined) {
    clauses.push(
      "EXISTS (SELECT 1 FROM track_tags tt INNER JOIN tags tg ON tg.id = tt.tag_id WHERE tt.track_id = t.id AND tg.name = ?)",
    );
    params.push(parsed.tag);
  }
  if (parsed.genre !== undefined) {
    clauses.push(
      "EXISTS (SELECT 1 FROM track_genres tg WHERE tg.track_id = t.id AND tg.genre_normalized = ?)",
    );
    params.push(parsed.genre.toLowerCase());
  }

  return { clauses, params };
}

export function buildTrackSearchFilterClauses(
  ftsQuery: string,
  parsed: SearchTracksInput,
): {
  readonly clauses: string[];
  readonly params: SQLInputValue[];
} {
  const clauses: string[] = ["tracks_fts MATCH ?"];
  const params: SQLInputValue[] = [ftsQuery];

  if (!(parsed.includeMissing ?? false)) {
    clauses.push("t.missing = 0");
  }
  if (parsed.preference !== undefined) {
    clauses.push(`${PROFILE_PREFERENCE_EXPR} = ?`);
    params.push(parsed.preference);
  }
  if (parsed.libraryRootId !== undefined) {
    clauses.push("t.library_root_id = ?");
    params.push(parsed.libraryRootId);
  }
  if (parsed.onlyHiddenLive === true) {
    clauses.push(ONLY_HIDDEN_LIVE_SQL);
  } else if (parsed.hideLiveRecordings === true) {
    clauses.push(EXCLUDE_UNLIKED_LIVE_SQL);
  }
  if (parsed.familyMode === true) {
    clauses.push(EXCLUDE_UNCLEANED_EXPLICIT_SQL);
  }

  return { clauses, params };
}
