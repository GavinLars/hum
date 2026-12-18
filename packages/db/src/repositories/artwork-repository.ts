import {
  type Artwork,
  ArtworkHashSchema,
  type ArtworkMimeType,
  ArtworkMimeTypeSchema,
} from "@hum/domain";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import { type HumSchema, artworkTable } from "../schema.js";

const IsoDateTimeSchema = z.iso.datetime({ offset: true });

export interface UpsertArtworkInput {
  readonly hash: string;
  readonly mimeType: ArtworkMimeType;
  readonly sizeBytes: number;
  readonly createdAt?: string | undefined;
}

const UpsertArtworkInputSchema: z.ZodType<UpsertArtworkInput> = z.strictObject({
  hash: ArtworkHashSchema,
  mimeType: ArtworkMimeTypeSchema,
  sizeBytes: z.int().positive(),
  createdAt: IsoDateTimeSchema.optional(),
});

export interface ArtworkRepository {
  upsert(input: UpsertArtworkInput): Artwork;
  getByHash(hash: string): Artwork | null;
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

export function createArtworkRepository(db: NodeSQLiteDatabase<HumSchema>): ArtworkRepository {
  return {
    upsert(input: UpsertArtworkInput): Artwork {
      const parsed = parseOrThrow(UpsertArtworkInputSchema, input, "Invalid Artwork input");
      const record: Artwork = {
        hash: parsed.hash,
        mimeType: parsed.mimeType,
        sizeBytes: parsed.sizeBytes,
        createdAt: parsed.createdAt ?? new Date().toISOString(),
      };

      db.insert(artworkTable)
        .values(record)
        .onConflictDoNothing({ target: artworkTable.hash })
        .run();

      const persisted = db
        .select()
        .from(artworkTable)
        .where(eq(artworkTable.hash, parsed.hash))
        .get();
      if (!persisted) {
        throw new HumDatabaseError("CONFLICT", `Failed to persist Artwork "${parsed.hash}"`);
      }
      return persisted;
    },

    getByHash(hash: string): Artwork | null {
      const validHash = parseOrThrow(ArtworkHashSchema, hash, "Invalid Artwork hash");
      return db.select().from(artworkTable).where(eq(artworkTable.hash, validHash)).get() ?? null;
    },
  };
}
