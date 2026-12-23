import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  BUILT_IN_LISTENING_PROFILES,
  type EqBands,
  EqBandsSchema,
  EqGainDbSchema,
  type ListeningProfile,
  ListeningProfileNameSchema,
  ListeningProfileSchema,
  type TrackEqOverride,
  TrackEqOverrideSchema,
} from "@hum/domain";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import { type HumSchema, listeningProfilesTable, trackEqOverridesTable } from "../schema.js";
import {
  type EstimateMissingAudioFeaturesOptions,
  type TrackAudioAnalysisCounts,
  type TrackAudioAnalysisMethods,
  type UpsertTrackAudioAnalysisInput,
  createTrackAudioAnalysisMethods,
} from "./audio-features-repository.js";
import { resolveProfileId } from "./profile-repository.js";

export type {
  EstimateMissingAudioFeaturesOptions,
  TrackAudioAnalysisCounts,
  UpsertTrackAudioAnalysisInput,
};

const NonEmptyIdSchema = z.string().trim().min(1).max(200);

export interface CreateListeningProfileInput {
  readonly name: string;
  readonly bands: EqBands;
  readonly preampDb: number;
}

const CreateListeningProfileInputSchema: z.ZodType<CreateListeningProfileInput> = z.strictObject({
  name: ListeningProfileNameSchema,
  bands: EqBandsSchema,
  preampDb: EqGainDbSchema,
});

export interface UpdateListeningProfilePatch {
  readonly name?: string | undefined;
  readonly bands?: EqBands | undefined;
  readonly preampDb?: number | undefined;
}

const UpdateListeningProfilePatchSchema: z.ZodType<UpdateListeningProfilePatch> = z
  .strictObject({
    name: ListeningProfileNameSchema.optional(),
    bands: EqBandsSchema.optional(),
    preampDb: EqGainDbSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one ListeningProfile field must be provided",
  });

export interface UpsertTrackEqOverrideInput {
  readonly bands: EqBands;
  readonly preampDb: number;
}

const UpsertTrackEqOverrideInputSchema: z.ZodType<UpsertTrackEqOverrideInput> = z.strictObject({
  bands: EqBandsSchema,
  preampDb: EqGainDbSchema,
});

export interface EqRepository extends TrackAudioAnalysisMethods {
  listProfiles(profileId?: string): readonly ListeningProfile[];
  getProfileById(id: string, profileId?: string): ListeningProfile | null;
  createProfile(input: CreateListeningProfileInput, profileId?: string): ListeningProfile;
  updateProfile(
    id: string,
    patch: UpdateListeningProfilePatch,
    profileId?: string,
  ): ListeningProfile | null;
  deleteProfile(id: string, profileId?: string): boolean;
  getTrackOverride(trackId: string, profileId?: string): TrackEqOverride | null;
  upsertTrackOverride(
    trackId: string,
    input: UpsertTrackEqOverrideInput,
    profileId?: string,
  ): TrackEqOverride;
  deleteTrackOverride(trackId: string, profileId?: string): boolean;
}

const BUILT_IN_ORDER = new Map<string, number>(
  BUILT_IN_LISTENING_PROFILES.map((seed, index) => [seed.id, index]),
);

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

function rowToListeningProfile(row: typeof listeningProfilesTable.$inferSelect): ListeningProfile {
  return ListeningProfileSchema.parse({
    id: row.id,
    name: row.name,
    isBuiltIn: row.isBuiltIn,
    bands: {
      hz60: row.hz60,
      hz230: row.hz230,
      hz910: row.hz910,
      hz3600: row.hz3600,
      hz14000: row.hz14000,
    },
    preampDb: row.preampDb,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}

function rowToTrackEqOverride(row: typeof trackEqOverridesTable.$inferSelect): TrackEqOverride {
  return TrackEqOverrideSchema.parse({
    trackId: row.trackId,
    bands: {
      hz60: row.hz60,
      hz230: row.hz230,
      hz910: row.hz910,
      hz3600: row.hz3600,
      hz14000: row.hz14000,
    },
    preampDb: row.preampDb,
    updatedAt: row.updatedAt,
  });
}

function canonicalBuiltInId(id: string): string {
  const colonIdx = id.lastIndexOf(":");
  return colonIdx >= 0 ? id.slice(colonIdx + 1) : id;
}

function compareProfiles(a: ListeningProfile, b: ListeningProfile): number {
  if (a.isBuiltIn !== b.isBuiltIn) {
    return a.isBuiltIn ? -1 : 1;
  }
  if (a.isBuiltIn && b.isBuiltIn) {
    const orderA = BUILT_IN_ORDER.get(canonicalBuiltInId(a.id)) ?? Number.MAX_SAFE_INTEGER;
    const orderB = BUILT_IN_ORDER.get(canonicalBuiltInId(b.id)) ?? Number.MAX_SAFE_INTEGER;
    if (orderA !== orderB) {
      return orderA - orderB;
    }
  }
  return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
}

export function createEqRepository(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
): EqRepository {
  const analysisMethods = createTrackAudioAnalysisMethods(db, rawClient);
  return {
    ...analysisMethods,
    listProfiles(profileId?: string): readonly ListeningProfile[] {
      const validProfileId = resolveProfileId(profileId);
      const rows = db
        .select()
        .from(listeningProfilesTable)
        .where(eq(listeningProfilesTable.profileId, validProfileId))
        .all();
      return rows.map(rowToListeningProfile).sort(compareProfiles);
    },

    getProfileById(id: string, profileId?: string): ListeningProfile | null {
      const validId = parseOrThrow(NonEmptyIdSchema, id, "Invalid ListeningProfile id");
      const validProfileId = resolveProfileId(profileId);
      const row = db
        .select()
        .from(listeningProfilesTable)
        .where(
          and(
            eq(listeningProfilesTable.id, validId),
            eq(listeningProfilesTable.profileId, validProfileId),
          ),
        )
        .get();
      return row ? rowToListeningProfile(row) : null;
    },

    createProfile(input: CreateListeningProfileInput, profileId?: string): ListeningProfile {
      const parsed = parseOrThrow(
        CreateListeningProfileInputSchema,
        input,
        "Invalid ListeningProfile input",
      );
      const validProfileId = resolveProfileId(profileId);
      const id = randomUUID();
      const now = new Date().toISOString();

      try {
        db.insert(listeningProfilesTable)
          .values({
            id,
            profileId: validProfileId,
            name: parsed.name,
            isBuiltIn: false,
            hz60: parsed.bands.hz60,
            hz230: parsed.bands.hz230,
            hz910: parsed.bands.hz910,
            hz3600: parsed.bands.hz3600,
            hz14000: parsed.bands.hz14000,
            preampDb: parsed.preampDb,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        if (/FOREIGN KEY constraint failed/i.test(message)) {
          throw new HumDatabaseError("NOT_FOUND", `Profile "${validProfileId}" does not exist`, {
            cause: err,
          });
        }
        if (/UNIQUE constraint failed/i.test(message)) {
          throw new HumDatabaseError(
            "CONFLICT",
            `A ListeningProfile named "${parsed.name}" already exists`,
            { cause: err },
          );
        }
        throw new HumDatabaseError(
          "CONFLICT",
          `Failed to create ListeningProfile "${parsed.name}": ${message}`,
          { cause: err },
        );
      }

      const persisted = db
        .select()
        .from(listeningProfilesTable)
        .where(eq(listeningProfilesTable.id, id))
        .get();
      if (!persisted) {
        throw new HumDatabaseError("CONFLICT", `Failed to read created ListeningProfile "${id}"`);
      }
      return rowToListeningProfile(persisted);
    },

    updateProfile(
      id: string,
      patch: UpdateListeningProfilePatch,
      profileId?: string,
    ): ListeningProfile | null {
      const validId = parseOrThrow(NonEmptyIdSchema, id, "Invalid ListeningProfile id");
      const validProfileId = resolveProfileId(profileId);
      const parsed = parseOrThrow(
        UpdateListeningProfilePatchSchema,
        patch,
        "Invalid ListeningProfile patch",
      );

      const existing = db
        .select()
        .from(listeningProfilesTable)
        .where(
          and(
            eq(listeningProfilesTable.id, validId),
            eq(listeningProfilesTable.profileId, validProfileId),
          ),
        )
        .get();
      if (!existing) {
        return null;
      }

      if (existing.isBuiltIn && parsed.name !== undefined && parsed.name !== existing.name) {
        throw new HumDatabaseError(
          "CONFLICT",
          `Built-in ListeningProfile "${existing.name}" cannot be renamed`,
        );
      }

      const now = new Date().toISOString();
      const nextBands = parsed.bands ?? {
        hz60: existing.hz60,
        hz230: existing.hz230,
        hz910: existing.hz910,
        hz3600: existing.hz3600,
        hz14000: existing.hz14000,
      };
      const nextName = parsed.name ?? existing.name;
      const nextPreampDb = parsed.preampDb ?? existing.preampDb;

      try {
        db.update(listeningProfilesTable)
          .set({
            name: nextName,
            hz60: nextBands.hz60,
            hz230: nextBands.hz230,
            hz910: nextBands.hz910,
            hz3600: nextBands.hz3600,
            hz14000: nextBands.hz14000,
            preampDb: nextPreampDb,
            updatedAt: now,
          })
          .where(
            and(
              eq(listeningProfilesTable.id, validId),
              eq(listeningProfilesTable.profileId, validProfileId),
            ),
          )
          .run();
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        if (/UNIQUE constraint failed/i.test(message)) {
          throw new HumDatabaseError(
            "CONFLICT",
            `A ListeningProfile named "${nextName}" already exists`,
            { cause: err },
          );
        }
        throw new HumDatabaseError(
          "CONFLICT",
          `Failed to update ListeningProfile "${validId}": ${message}`,
          { cause: err },
        );
      }

      const updated = db
        .select()
        .from(listeningProfilesTable)
        .where(
          and(
            eq(listeningProfilesTable.id, validId),
            eq(listeningProfilesTable.profileId, validProfileId),
          ),
        )
        .get();
      return updated ? rowToListeningProfile(updated) : null;
    },

    deleteProfile(id: string, profileId?: string): boolean {
      const validId = parseOrThrow(NonEmptyIdSchema, id, "Invalid ListeningProfile id");
      const validProfileId = resolveProfileId(profileId);
      const existing = db
        .select({
          id: listeningProfilesTable.id,
          name: listeningProfilesTable.name,
          isBuiltIn: listeningProfilesTable.isBuiltIn,
        })
        .from(listeningProfilesTable)
        .where(
          and(
            eq(listeningProfilesTable.id, validId),
            eq(listeningProfilesTable.profileId, validProfileId),
          ),
        )
        .get();
      if (!existing) {
        return false;
      }
      if (existing.isBuiltIn) {
        throw new HumDatabaseError(
          "CONFLICT",
          `Built-in ListeningProfile "${existing.name}" cannot be deleted`,
        );
      }
      db.delete(listeningProfilesTable)
        .where(
          and(
            eq(listeningProfilesTable.id, validId),
            eq(listeningProfilesTable.profileId, validProfileId),
          ),
        )
        .run();
      return true;
    },

    getTrackOverride(trackId: string, profileId?: string): TrackEqOverride | null {
      const validTrackId = parseOrThrow(NonEmptyIdSchema, trackId, "Invalid Track id");
      const validProfileId = resolveProfileId(profileId);
      const row = db
        .select()
        .from(trackEqOverridesTable)
        .where(
          and(
            eq(trackEqOverridesTable.profileId, validProfileId),
            eq(trackEqOverridesTable.trackId, validTrackId),
          ),
        )
        .get();
      return row ? rowToTrackEqOverride(row) : null;
    },

    upsertTrackOverride(
      trackId: string,
      input: UpsertTrackEqOverrideInput,
      profileId?: string,
    ): TrackEqOverride {
      const validTrackId = parseOrThrow(NonEmptyIdSchema, trackId, "Invalid Track id");
      const validProfileId = resolveProfileId(profileId);
      const parsed = parseOrThrow(
        UpsertTrackEqOverrideInputSchema,
        input,
        "Invalid TrackEqOverride input",
      );
      const updatedAt = new Date().toISOString();

      try {
        db.insert(trackEqOverridesTable)
          .values({
            profileId: validProfileId,
            trackId: validTrackId,
            hz60: parsed.bands.hz60,
            hz230: parsed.bands.hz230,
            hz910: parsed.bands.hz910,
            hz3600: parsed.bands.hz3600,
            hz14000: parsed.bands.hz14000,
            preampDb: parsed.preampDb,
            updatedAt,
          })
          .onConflictDoUpdate({
            target: [trackEqOverridesTable.profileId, trackEqOverridesTable.trackId],
            set: {
              hz60: parsed.bands.hz60,
              hz230: parsed.bands.hz230,
              hz910: parsed.bands.hz910,
              hz3600: parsed.bands.hz3600,
              hz14000: parsed.bands.hz14000,
              preampDb: parsed.preampDb,
              updatedAt,
            },
          })
          .run();
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        if (/FOREIGN KEY constraint failed/i.test(message)) {
          throw new HumDatabaseError(
            "NOT_FOUND",
            `Track "${validTrackId}" or Profile "${validProfileId}" does not exist`,
            { cause: err },
          );
        }
        throw new HumDatabaseError(
          "CONFLICT",
          `Failed to persist TrackEqOverride for Track "${validTrackId}": ${message}`,
          { cause: err },
        );
      }

      const persisted = db
        .select()
        .from(trackEqOverridesTable)
        .where(
          and(
            eq(trackEqOverridesTable.profileId, validProfileId),
            eq(trackEqOverridesTable.trackId, validTrackId),
          ),
        )
        .get();
      if (!persisted) {
        throw new HumDatabaseError(
          "CONFLICT",
          `Failed to read persisted TrackEqOverride for Track "${validTrackId}"`,
        );
      }
      return rowToTrackEqOverride(persisted);
    },

    deleteTrackOverride(trackId: string, profileId?: string): boolean {
      const validTrackId = parseOrThrow(NonEmptyIdSchema, trackId, "Invalid Track id");
      const validProfileId = resolveProfileId(profileId);
      const existing = db
        .select({ trackId: trackEqOverridesTable.trackId })
        .from(trackEqOverridesTable)
        .where(
          and(
            eq(trackEqOverridesTable.profileId, validProfileId),
            eq(trackEqOverridesTable.trackId, validTrackId),
          ),
        )
        .get();
      if (!existing) {
        return false;
      }
      db.delete(trackEqOverridesTable)
        .where(
          and(
            eq(trackEqOverridesTable.profileId, validProfileId),
            eq(trackEqOverridesTable.trackId, validTrackId),
          ),
        )
        .run();
      return true;
    },
  };
}
