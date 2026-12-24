import type { DatabaseSync } from "node:sqlite";
import {
  AccentHexSchema,
  type ArtistMediaSource,
  ArtistMediaSourceSchema,
  ArtworkHashSchema,
  DEFAULT_SIMILAR_ARTISTS_LIMIT,
  MAX_ARTIST_BIO_LENGTH,
  MAX_SIMILAR_ARTISTS_LIMIT,
  type OwnedArtistSimilarityProfile,
  type SimilarArtistSource,
  SimilarArtistSourceSchema,
  normalizeArtistKey,
} from "@hum/domain";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import { type HumSchema, artistMediaTable, artistSimilarArtistsTable } from "../schema.js";

const NonEmptyStringSchema = z.string().trim().min(1);
const IsoDateTimeSchema = z.iso.datetime({ offset: true });
const RelativeAssetPathSchema = z.string().trim().min(1).max(500);

export interface ArtistMediaRecord {
  readonly artistKey: string;
  readonly displayName: string;
  readonly bio: string | null;
  readonly portraitPath: string | null;
  readonly heroImagePath: string | null;
  readonly wordmarkPath: string | null;
  readonly heroVideoPath: string | null;
  readonly accentHex: string | null;
  readonly source: ArtistMediaSource;
  readonly manualOverride: boolean;
  readonly enrichedAt: string | null;
  readonly updatedAt: string;
}

export interface OwnedSimilarArtistRecord {
  readonly artistKey: string;
  readonly displayName: string;
  readonly score: number;
  readonly source: SimilarArtistSource;
  readonly portraitPath: string | null;
  readonly fallbackArtworkHash: string | null;
}

export interface OwnedArtistMediaProfile extends OwnedArtistSimilarityProfile {
  readonly displayName: string;
  readonly trackCount: number;
  readonly fallbackArtworkHash: string | null;
}

export interface UpsertArtistMediaInput {
  readonly artistKey: string;
  readonly displayName: string;
  readonly bio?: string | null | undefined;
  readonly portraitPath?: string | null | undefined;
  readonly heroImagePath?: string | null | undefined;
  readonly wordmarkPath?: string | null | undefined;
  readonly heroVideoPath?: string | null | undefined;
  readonly accentHex?: string | null | undefined;
  readonly source: ArtistMediaSource;
  readonly manualOverride?: boolean | undefined;
  readonly enrichedAt?: string | null | undefined;
  readonly updatedAt?: string | undefined;
}

export interface UpsertEnrichedArtistMediaResult {
  readonly record: ArtistMediaRecord;
  readonly skippedManual: boolean;
}

export interface ApplyArtistMediaOverridePatch {
  readonly artistKey: string;
  readonly displayName: string;
  readonly bio?: string | null | undefined;
  readonly portraitPath?: string | null | undefined;
  readonly heroImagePath?: string | null | undefined;
  readonly wordmarkPath?: string | null | undefined;
  readonly heroVideoPath?: string | null | undefined;
  readonly accentHex?: string | null | undefined;
  readonly manualOverride?: boolean | undefined;
  readonly updatedAt?: string | undefined;
}

export interface ReplaceSimilarArtistsInput {
  readonly artistKey: string;
  readonly items: readonly {
    readonly similarArtistKey: string;
    readonly score: number;
    readonly source: SimilarArtistSource;
  }[];
}

export interface ArtistMediaRepository {
  getByArtistKey(artistKey: string): ArtistMediaRecord | null;
  listAll(): readonly ArtistMediaRecord[];
  upsert(input: UpsertArtistMediaInput): ArtistMediaRecord;
  upsertEnriched(input: UpsertArtistMediaInput): UpsertEnrichedArtistMediaResult;
  applyManualOverride(patch: ApplyArtistMediaOverridePatch): ArtistMediaRecord;
  replaceSimilarArtists(input: ReplaceSimilarArtistsInput): number;
  listOwnedSimilarArtists(artistKey: string, limit?: number): readonly OwnedSimilarArtistRecord[];
  getOwnedArtistDisplayName(artistKey: string): string | null;
  listOwnedArtistProfiles(): readonly OwnedArtistMediaProfile[];
}

const UpsertArtistMediaInputSchema: z.ZodType<UpsertArtistMediaInput> = z.strictObject({
  artistKey: NonEmptyStringSchema.max(500),
  displayName: NonEmptyStringSchema.max(500),
  bio: z.string().trim().max(MAX_ARTIST_BIO_LENGTH).nullable().optional(),
  portraitPath: RelativeAssetPathSchema.nullable().optional(),
  heroImagePath: RelativeAssetPathSchema.nullable().optional(),
  wordmarkPath: RelativeAssetPathSchema.nullable().optional(),
  heroVideoPath: RelativeAssetPathSchema.nullable().optional(),
  accentHex: AccentHexSchema.nullable().optional(),
  source: ArtistMediaSourceSchema,
  manualOverride: z.boolean().optional(),
  enrichedAt: IsoDateTimeSchema.nullable().optional(),
  updatedAt: IsoDateTimeSchema.optional(),
});

const ApplyArtistMediaOverridePatchSchema: z.ZodType<ApplyArtistMediaOverridePatch> =
  z.strictObject({
    artistKey: NonEmptyStringSchema.max(500),
    displayName: NonEmptyStringSchema.max(500),
    bio: z.string().trim().max(MAX_ARTIST_BIO_LENGTH).nullable().optional(),
    portraitPath: RelativeAssetPathSchema.nullable().optional(),
    heroImagePath: RelativeAssetPathSchema.nullable().optional(),
    wordmarkPath: RelativeAssetPathSchema.nullable().optional(),
    heroVideoPath: RelativeAssetPathSchema.nullable().optional(),
    accentHex: AccentHexSchema.nullable().optional(),
    manualOverride: z.boolean().optional(),
    updatedAt: IsoDateTimeSchema.optional(),
  });

const ReplaceSimilarArtistsInputSchema: z.ZodType<ReplaceSimilarArtistsInput> = z.strictObject({
  artistKey: NonEmptyStringSchema.max(500),
  items: z
    .array(
      z.strictObject({
        similarArtistKey: NonEmptyStringSchema.max(500),
        score: z.number().finite().min(0).max(1),
        source: SimilarArtistSourceSchema,
      }),
    )
    .max(MAX_SIMILAR_ARTISTS_LIMIT),
});

const RawOwnedSimilarArtistRowSchema = z.strictObject({
  artist_key: NonEmptyStringSchema,
  display_name: NonEmptyStringSchema,
  score: z.number().finite().min(0).max(1),
  source: SimilarArtistSourceSchema,
  portrait_path: z.string().nullable(),
  fallback_artwork_hash: ArtworkHashSchema.nullable(),
});

const OWNED_SIMILAR_SELECT_COLUMNS: Readonly<
  Record<keyof typeof RawOwnedSimilarArtistRowSchema.shape, string>
> = {
  artist_key: "owned.artist_key AS artist_key",
  display_name: "COALESCE(NULLIF(TRIM(am.display_name), ''), owned.display_name) AS display_name",
  score: "asa.score AS score",
  source: "asa.source AS source",
  portrait_path: "am.portrait_path AS portrait_path",
  fallback_artwork_hash: "owned.fallback_artwork_hash AS fallback_artwork_hash",
};

const OWNED_SIMILAR_SELECT_SQL = Object.values(OWNED_SIMILAR_SELECT_COLUMNS).join(", ");

const RawOwnedArtistDisplayNameRowSchema = z.strictObject({
  display_name: NonEmptyStringSchema,
});

const RawOwnedArtistBaseRowSchema = z.strictObject({
  artist_key: NonEmptyStringSchema,
  display_name: NonEmptyStringSchema,
  track_count: z.int().positive(),
  avg_bpm: z.number().finite().nullable(),
  avg_energy: z.number().finite().nullable(),
  avg_valence: z.number().finite().nullable(),
  fallback_artwork_hash: ArtworkHashSchema.nullable(),
});

const OWNED_ARTIST_BASE_SELECT_COLUMNS: Readonly<
  Record<keyof typeof RawOwnedArtistBaseRowSchema.shape, string>
> = {
  artist_key: "hum_artist_key(t.artist, t.album_artist) AS artist_key",
  display_name: "MIN(hum_primary_artist(t.artist, t.album_artist)) AS display_name",
  track_count: "COUNT(t.id) AS track_count",
  avg_bpm: "AVG(taa.bpm) AS avg_bpm",
  avg_energy: "AVG(taa.energy) AS avg_energy",
  avg_valence: "AVG(taa.valence) AS avg_valence",
  fallback_artwork_hash: "MAX(t.artwork_hash) AS fallback_artwork_hash",
};

const OWNED_ARTIST_BASE_SELECT_SQL = Object.values(OWNED_ARTIST_BASE_SELECT_COLUMNS).join(", ");

const RawOwnedArtistGenreRowSchema = z.strictObject({
  artist_key: NonEmptyStringSchema,
  genre_normalized: NonEmptyStringSchema,
  genre_count: z.int().positive(),
});

const OWNED_ARTIST_GENRE_SELECT_COLUMNS: Readonly<
  Record<keyof typeof RawOwnedArtistGenreRowSchema.shape, string>
> = {
  artist_key: "hum_artist_key(t.artist, t.album_artist) AS artist_key",
  genre_normalized: "tg.genre_normalized AS genre_normalized",
  genre_count: "COUNT(*) AS genre_count",
};

const OWNED_ARTIST_GENRE_SELECT_SQL = Object.values(OWNED_ARTIST_GENRE_SELECT_COLUMNS).join(", ");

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

function normalizeNullableBio(value: string | null | undefined): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function rowToRecord(row: typeof artistMediaTable.$inferSelect): ArtistMediaRecord {
  return {
    artistKey: row.artistKey,
    displayName: row.displayName,
    bio: row.bio,
    portraitPath: row.portraitPath,
    heroImagePath: row.heroImagePath,
    wordmarkPath: row.wordmarkPath,
    heroVideoPath: row.heroVideoPath,
    accentHex: row.accentHex,
    source: row.source,
    manualOverride: row.manualOverride,
    enrichedAt: row.enrichedAt,
    updatedAt: row.updatedAt,
  };
}

export function createArtistMediaRepository(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
): ArtistMediaRepository {
  function selectByNormalizedKey(normalizedKey: string): ArtistMediaRecord | null {
    const row = db
      .select()
      .from(artistMediaTable)
      .where(eq(artistMediaTable.artistKey, normalizedKey))
      .get();
    return row ? rowToRecord(row) : null;
  }

  function persistArtistMediaRecord(record: ArtistMediaRecord): void {
    db.insert(artistMediaTable)
      .values({
        artistKey: record.artistKey,
        displayName: record.displayName,
        bio: record.bio,
        portraitPath: record.portraitPath,
        heroImagePath: record.heroImagePath,
        wordmarkPath: record.wordmarkPath,
        heroVideoPath: record.heroVideoPath,
        accentHex: record.accentHex,
        source: record.source,
        manualOverride: record.manualOverride,
        enrichedAt: record.enrichedAt,
        updatedAt: record.updatedAt,
      })
      .onConflictDoUpdate({
        target: artistMediaTable.artistKey,
        set: {
          displayName: record.displayName,
          bio: record.bio,
          portraitPath: record.portraitPath,
          heroImagePath: record.heroImagePath,
          wordmarkPath: record.wordmarkPath,
          heroVideoPath: record.heroVideoPath,
          accentHex: record.accentHex,
          source: record.source,
          manualOverride: record.manualOverride,
          enrichedAt: record.enrichedAt,
          updatedAt: record.updatedAt,
        },
      })
      .run();
  }

  return {
    getByArtistKey(artistKey: string): ArtistMediaRecord | null {
      const normalizedKey = normalizeArtistKey(artistKey);
      if (normalizedKey.length === 0) {
        return null;
      }
      return selectByNormalizedKey(normalizedKey);
    },

    listAll(): readonly ArtistMediaRecord[] {
      return db.select().from(artistMediaTable).all().map(rowToRecord);
    },

    upsert(input: UpsertArtistMediaInput): ArtistMediaRecord {
      const parsed = parseOrThrow(
        UpsertArtistMediaInputSchema,
        input,
        "Invalid ArtistMedia upsert",
      );
      const normalizedKey = normalizeArtistKey(parsed.artistKey);
      if (normalizedKey.length === 0) {
        throw new HumDatabaseError("VALIDATION_ERROR", "artistKey must not normalize to empty");
      }
      const now = parsed.updatedAt ?? new Date().toISOString();
      const record: ArtistMediaRecord = {
        artistKey: normalizedKey,
        displayName: parsed.displayName.trim(),
        bio: normalizeNullableBio(parsed.bio),
        portraitPath: parsed.portraitPath ?? null,
        heroImagePath: parsed.heroImagePath ?? null,
        wordmarkPath: parsed.wordmarkPath ?? null,
        heroVideoPath: parsed.heroVideoPath ?? null,
        accentHex: parsed.accentHex ?? null,
        source: parsed.source,
        manualOverride: parsed.manualOverride ?? false,
        enrichedAt: parsed.enrichedAt ?? null,
        updatedAt: now,
      };

      persistArtistMediaRecord(record);

      return record;
    },

    upsertEnriched(input: UpsertArtistMediaInput): UpsertEnrichedArtistMediaResult {
      const parsed = parseOrThrow(
        UpsertArtistMediaInputSchema,
        input,
        "Invalid enriched ArtistMedia upsert",
      );
      const normalizedKey = normalizeArtistKey(parsed.artistKey);
      if (normalizedKey.length === 0) {
        throw new HumDatabaseError("VALIDATION_ERROR", "artistKey must not normalize to empty");
      }

      rawClient.exec("BEGIN IMMEDIATE");
      try {
        const existing = selectByNormalizedKey(normalizedKey);
        if (existing?.manualOverride) {
          rawClient.exec("COMMIT");
          return { record: existing, skippedManual: true };
        }

        const now = parsed.updatedAt ?? new Date().toISOString();
        const record: ArtistMediaRecord = {
          artistKey: normalizedKey,
          displayName: parsed.displayName.trim(),
          bio: normalizeNullableBio(parsed.bio),
          portraitPath: parsed.portraitPath ?? null,
          heroImagePath: parsed.heroImagePath ?? null,
          wordmarkPath: parsed.wordmarkPath ?? null,
          heroVideoPath: parsed.heroVideoPath ?? existing?.heroVideoPath ?? null,
          accentHex: parsed.accentHex ?? null,
          source: parsed.source,
          manualOverride: false,
          enrichedAt: parsed.enrichedAt ?? now,
          updatedAt: now,
        };

        persistArtistMediaRecord(record);

        rawClient.exec("COMMIT");
        return { record, skippedManual: false };
      } catch (err) {
        if (rawClient.isTransaction) {
          rawClient.exec("ROLLBACK");
        }
        throw err;
      }
    },

    applyManualOverride(patch: ApplyArtistMediaOverridePatch): ArtistMediaRecord {
      const parsed = parseOrThrow(
        ApplyArtistMediaOverridePatchSchema,
        patch,
        "Invalid ArtistMedia manual override",
      );
      const normalizedKey = normalizeArtistKey(parsed.artistKey);
      if (normalizedKey.length === 0) {
        throw new HumDatabaseError("VALIDATION_ERROR", "artistKey must not normalize to empty");
      }

      rawClient.exec("BEGIN IMMEDIATE");
      try {
        const existing = selectByNormalizedKey(normalizedKey);
        const now = parsed.updatedAt ?? new Date().toISOString();
        const manualOverride = parsed.manualOverride ?? true;
        const record: ArtistMediaRecord = {
          artistKey: normalizedKey,
          displayName: parsed.displayName.trim(),
          bio:
            parsed.bio !== undefined ? normalizeNullableBio(parsed.bio) : (existing?.bio ?? null),
          portraitPath:
            parsed.portraitPath !== undefined
              ? parsed.portraitPath
              : (existing?.portraitPath ?? null),
          heroImagePath:
            parsed.heroImagePath !== undefined
              ? parsed.heroImagePath
              : (existing?.heroImagePath ?? null),
          wordmarkPath:
            parsed.wordmarkPath !== undefined
              ? parsed.wordmarkPath
              : (existing?.wordmarkPath ?? null),
          heroVideoPath:
            parsed.heroVideoPath !== undefined
              ? parsed.heroVideoPath
              : (existing?.heroVideoPath ?? null),
          accentHex:
            parsed.accentHex !== undefined ? parsed.accentHex : (existing?.accentHex ?? null),
          source: manualOverride ? "manual" : (existing?.source ?? "none"),
          manualOverride,
          enrichedAt: existing?.enrichedAt ?? null,
          updatedAt: now,
        };

        persistArtistMediaRecord(record);

        rawClient.exec("COMMIT");
        return record;
      } catch (err) {
        if (rawClient.isTransaction) {
          rawClient.exec("ROLLBACK");
        }
        throw err;
      }
    },

    replaceSimilarArtists(input: ReplaceSimilarArtistsInput): number {
      const parsed = parseOrThrow(
        ReplaceSimilarArtistsInputSchema,
        input,
        "Invalid SimilarArtist replace input",
      );
      const normalizedKey = normalizeArtistKey(parsed.artistKey);
      if (normalizedKey.length === 0) {
        throw new HumDatabaseError("VALIDATION_ERROR", "artistKey must not normalize to empty");
      }

      const deduped = new Map<
        string,
        { readonly score: number; readonly source: SimilarArtistSource }
      >();
      for (const item of parsed.items) {
        const similarKey = normalizeArtistKey(item.similarArtistKey);
        if (similarKey.length === 0 || similarKey === normalizedKey) {
          continue;
        }
        const existing = deduped.get(similarKey);
        if (!existing || item.score > existing.score) {
          deduped.set(similarKey, { score: item.score, source: item.source });
        }
      }

      rawClient.exec("BEGIN IMMEDIATE");
      try {
        db.delete(artistSimilarArtistsTable)
          .where(eq(artistSimilarArtistsTable.artistKey, normalizedKey))
          .run();

        for (const [similarArtistKey, entry] of deduped.entries()) {
          db.insert(artistSimilarArtistsTable)
            .values({
              artistKey: normalizedKey,
              similarArtistKey,
              score: entry.score,
              source: entry.source,
            })
            .run();
        }

        rawClient.exec("COMMIT");
        return deduped.size;
      } catch (err) {
        if (rawClient.isTransaction) {
          rawClient.exec("ROLLBACK");
        }
        throw err;
      }
    },

    listOwnedSimilarArtists(
      artistKey: string,
      limit: number = DEFAULT_SIMILAR_ARTISTS_LIMIT,
    ): readonly OwnedSimilarArtistRecord[] {
      const normalizedKey = normalizeArtistKey(artistKey);
      if (normalizedKey.length === 0) {
        return [];
      }
      const clampedLimit = Math.max(
        1,
        Math.min(MAX_SIMILAR_ARTISTS_LIMIT, Math.trunc(limit) || DEFAULT_SIMILAR_ARTISTS_LIMIT),
      );

      // Strictly INNER JOIN against non-missing owned tracks so unowned/missing artists never leak.
      const rawRows = rawClient
        .prepare(
          `SELECT ${OWNED_SIMILAR_SELECT_SQL}
           FROM artist_similar_artists asa
           INNER JOIN (
             SELECT
               hum_artist_key(t.artist, t.album_artist) AS artist_key,
               MIN(hum_primary_artist(t.artist, t.album_artist)) AS display_name,
               MAX(t.artwork_hash) AS fallback_artwork_hash
             FROM tracks t
             WHERE t.missing = 0
               AND hum_artist_key(t.artist, t.album_artist) != ''
             GROUP BY hum_artist_key(t.artist, t.album_artist)
           ) owned ON owned.artist_key = asa.similar_artist_key
           LEFT JOIN artist_media am ON am.artist_key = owned.artist_key
           WHERE asa.artist_key = ?
             AND asa.similar_artist_key != ?
           ORDER BY asa.score DESC, owned.display_name COLLATE NOCASE ASC
           LIMIT ?`,
        )
        .all(normalizedKey, normalizedKey, clampedLimit);

      return rawRows.map((raw) => {
        const row = parseOrThrow(
          RawOwnedSimilarArtistRowSchema,
          raw,
          "Corrupt OwnedSimilarArtist row",
        );
        return {
          artistKey: row.artist_key,
          displayName: row.display_name,
          score: row.score,
          source: row.source,
          portraitPath: row.portrait_path,
          fallbackArtworkHash: row.fallback_artwork_hash,
        };
      });
    },

    getOwnedArtistDisplayName(artistKey: string): string | null {
      const normalizedKey = normalizeArtistKey(artistKey);
      if (normalizedKey.length === 0) {
        return null;
      }
      const raw = rawClient
        .prepare(
          `SELECT MIN(hum_primary_artist(t.artist, t.album_artist)) AS display_name
           FROM tracks t
           WHERE t.missing = 0
             AND hum_artist_key(t.artist, t.album_artist) = ?`,
        )
        .get(normalizedKey);
      if (!raw || raw.display_name === null || raw.display_name === undefined) {
        return null;
      }
      const parsed = parseOrThrow(
        RawOwnedArtistDisplayNameRowSchema,
        raw,
        "Corrupt owned artist display_name row",
      );
      return parsed.display_name;
    },

    listOwnedArtistProfiles(): readonly OwnedArtistMediaProfile[] {
      const baseRows = rawClient
        .prepare(
          `SELECT ${OWNED_ARTIST_BASE_SELECT_SQL}
           FROM tracks t
           LEFT JOIN track_audio_analysis taa ON taa.track_id = t.id
           WHERE t.missing = 0
             AND hum_artist_key(t.artist, t.album_artist) != ''
           GROUP BY hum_artist_key(t.artist, t.album_artist)
           ORDER BY display_name COLLATE NOCASE ASC`,
        )
        .all();

      const genreRows = rawClient
        .prepare(
          `SELECT ${OWNED_ARTIST_GENRE_SELECT_SQL}
           FROM track_genres tg
           INNER JOIN tracks t ON t.id = tg.track_id
           WHERE t.missing = 0
             AND hum_artist_key(t.artist, t.album_artist) != ''
           GROUP BY hum_artist_key(t.artist, t.album_artist), tg.genre_normalized`,
        )
        .all();

      const genresByArtistKey = new Map<string, Record<string, number>>();
      for (const raw of genreRows) {
        const row = parseOrThrow(
          RawOwnedArtistGenreRowSchema,
          raw,
          "Corrupt owned artist genre row",
        );
        let map = genresByArtistKey.get(row.artist_key);
        if (!map) {
          map = {};
          genresByArtistKey.set(row.artist_key, map);
        }
        map[row.genre_normalized] = row.genre_count;
      }

      return baseRows.map((raw) => {
        const row = parseOrThrow(
          RawOwnedArtistBaseRowSchema,
          raw,
          "Corrupt owned artist profile row",
        );
        return {
          artistKey: row.artist_key,
          displayName: row.display_name,
          trackCount: row.track_count,
          genreCounts: genresByArtistKey.get(row.artist_key) ?? {},
          avgBpm: row.avg_bpm,
          avgEnergy: row.avg_energy,
          avgValence: row.avg_valence,
          fallbackArtworkHash: row.fallback_artwork_hash,
        };
      });
    },
  };
}
