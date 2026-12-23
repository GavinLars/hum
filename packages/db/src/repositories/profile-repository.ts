import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  BUILT_IN_LISTENING_PROFILES,
  BUILT_IN_STARTER_SMART_PLAYLISTS,
  DEFAULT_PROFILE_AVATAR_COLOR,
  DEFAULT_PROFILE_ID,
  type Profile,
  type ProfileAvatarColor,
  ProfileAvatarColorSchema,
  ProfileNameSchema,
  ProfileSchema,
  type ProfileSettings,
  ProfileSettingsSchema,
  type UpdateProfileSettingsInput,
  UpdateProfileSettingsInputSchema,
} from "@hum/domain";
import { asc, desc, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import {
  type HumSchema,
  listeningProfilesTable,
  profileSettingsTable,
  profilesTable,
  smartPlaylistsTable,
} from "../schema.js";

const NonEmptyIdSchema = z.string().trim().min(1).max(200);
const PinHashSchema = z.string().trim().min(1).max(512);

export interface CreateDbProfileInput {
  readonly id?: string | undefined;
  readonly name: string;
  readonly avatarColor?: ProfileAvatarColor | undefined;
  readonly pinHash?: string | null | undefined;
}

const CreateDbProfileInputSchema: z.ZodType<CreateDbProfileInput> = z.strictObject({
  id: NonEmptyIdSchema.optional(),
  name: ProfileNameSchema,
  avatarColor: ProfileAvatarColorSchema.optional(),
  pinHash: PinHashSchema.nullable().optional(),
});

export interface UpdateDbProfileInput {
  readonly name?: string | undefined;
  readonly avatarColor?: ProfileAvatarColor | undefined;
  readonly pinHash?: string | null | undefined;
}

const UpdateDbProfileInputSchema: z.ZodType<UpdateDbProfileInput> = z
  .strictObject({
    name: ProfileNameSchema.optional(),
    avatarColor: ProfileAvatarColorSchema.optional(),
    pinHash: PinHashSchema.nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one Profile field must be provided",
  });

export interface ProfileRepository {
  list(): readonly Profile[];
  getById(id: string): Profile | null;
  getDefault(): Profile;
  getPinHashById(id: string): string | null;
  create(input: CreateDbProfileInput): Profile;
  update(id: string, patch: UpdateDbProfileInput): Profile | null;
  delete(id: string): boolean;
}

export interface ProfileSettingsRepository {
  get(profileId?: string): ProfileSettings;
  update(patch: UpdateProfileSettingsInput, profileId?: string): ProfileSettings;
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

export function rowToProfile(row: typeof profilesTable.$inferSelect): Profile {
  return ProfileSchema.parse({
    id: row.id,
    username: row.username,
    name: row.name,
    avatarColor: row.avatarColor,
    role: row.role,
    hasPassword: row.passwordHash !== null && row.passwordHash.length > 0,
    hasPin: row.pinHash !== null && row.pinHash.length > 0,
    isDefault: row.isDefault,
    disabledAt: row.disabledAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}

export function seedNewProfileDefaults(
  db: NodeSQLiteDatabase<HumSchema>,
  profileId: string,
  nowIso: string,
): void {
  db.insert(profileSettingsTable)
    .values({
      profileId,
      familyMode: false,
      hideLiveRecordings: false,
      crossfadeSeconds: 0,
      smartCrossfade: true,
      updatedAt: nowIso,
    })
    .run();

  // Seed built-in ListeningProfiles scoped to the new Profile.
  for (const seed of BUILT_IN_LISTENING_PROFILES) {
    db.insert(listeningProfilesTable)
      .values({
        id: `${profileId}:${seed.id}`,
        profileId,
        name: seed.name,
        isBuiltIn: true,
        hz60: seed.bands.hz60,
        hz230: seed.bands.hz230,
        hz910: seed.bands.hz910,
        hz3600: seed.bands.hz3600,
        hz14000: seed.bands.hz14000,
        preampDb: seed.preampDb,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();
  }

  // Seed built-in starter SmartPlaylists scoped to the new Profile.
  for (const starter of BUILT_IN_STARTER_SMART_PLAYLISTS) {
    db.insert(smartPlaylistsTable)
      .values({
        id: randomUUID(),
        profileId,
        name: starter.name,
        ruleGroupJson: JSON.stringify(starter.ruleGroup),
        sortField: starter.sortOrder.field,
        sortDirection: starter.sortOrder.direction,
        trackLimit: starter.limit,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();
  }
}

function rowToProfileSettings(row: typeof profileSettingsTable.$inferSelect): ProfileSettings {
  return ProfileSettingsSchema.parse({
    profileId: row.profileId,
    familyMode: row.familyMode,
    hideLiveRecordings: row.hideLiveRecordings,
    crossfadeSeconds: row.crossfadeSeconds,
    smartCrossfade: row.smartCrossfade,
    updatedAt: row.updatedAt,
  });
}

export function resolveProfileId(profileId?: string): string {
  if (profileId === undefined) {
    return DEFAULT_PROFILE_ID;
  }
  return parseOrThrow(NonEmptyIdSchema, profileId, "Invalid Profile id");
}

export function createProfileRepository(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
): ProfileRepository {
  function withTransaction<T>(fn: () => T): T {
    rawClient.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      rawClient.exec("COMMIT");
      return result;
    } catch (err) {
      if (rawClient.isTransaction) {
        rawClient.exec("ROLLBACK");
      }
      throw err;
    }
  }

  return {
    list(): readonly Profile[] {
      const rows = db
        .select()
        .from(profilesTable)
        .orderBy(desc(profilesTable.isDefault), asc(profilesTable.createdAt), asc(profilesTable.id))
        .all();
      return rows.map(rowToProfile);
    },

    getById(id: string): Profile | null {
      const validId = parseOrThrow(NonEmptyIdSchema, id, "Invalid Profile id");
      const row = db.select().from(profilesTable).where(eq(profilesTable.id, validId)).get();
      return row ? rowToProfile(row) : null;
    },

    getDefault(): Profile {
      const defaultRow = db
        .select()
        .from(profilesTable)
        .orderBy(desc(profilesTable.isDefault), asc(profilesTable.createdAt), asc(profilesTable.id))
        .limit(1)
        .get();
      if (!defaultRow) {
        throw new HumDatabaseError("NOT_FOUND", "No Profile exists in the database");
      }
      return rowToProfile(defaultRow);
    },

    getPinHashById(id: string): string | null {
      const validId = parseOrThrow(NonEmptyIdSchema, id, "Invalid Profile id");
      const row = db
        .select({ pinHash: profilesTable.pinHash })
        .from(profilesTable)
        .where(eq(profilesTable.id, validId))
        .get();
      return row?.pinHash ?? null;
    },

    create(input: CreateDbProfileInput): Profile {
      const parsed = parseOrThrow(CreateDbProfileInputSchema, input, "Invalid Profile input");
      const id = parsed.id ?? randomUUID();
      const nowIso = new Date().toISOString();
      const avatarColor = parsed.avatarColor ?? DEFAULT_PROFILE_AVATAR_COLOR;
      const pinHash = parsed.pinHash ?? null;

      try {
        return withTransaction(() => {
          db.insert(profilesTable)
            .values({
              id,
              username: null,
              name: parsed.name,
              avatarColor,
              passwordHash: null,
              role: "member",
              pinHash,
              isDefault: false,
              disabledAt: null,
              createdAt: nowIso,
              updatedAt: nowIso,
            })
            .run();

          seedNewProfileDefaults(db, id, nowIso);

          const persisted = db.select().from(profilesTable).where(eq(profilesTable.id, id)).get();
          if (!persisted) {
            throw new HumDatabaseError("CONFLICT", `Failed to read created Profile "${id}"`);
          }
          return rowToProfile(persisted);
        });
      } catch (err: unknown) {
        if (err instanceof HumDatabaseError) {
          throw err;
        }
        const message = err instanceof Error ? err.message : String(err);
        if (/UNIQUE constraint failed/i.test(message)) {
          throw new HumDatabaseError(
            "CONFLICT",
            `A Profile named "${parsed.name}" already exists`,
            { cause: err },
          );
        }
        throw new HumDatabaseError(
          "CONFLICT",
          `Failed to create Profile "${parsed.name}": ${message}`,
          { cause: err },
        );
      }
    },

    update(id: string, patch: UpdateDbProfileInput): Profile | null {
      const validId = parseOrThrow(NonEmptyIdSchema, id, "Invalid Profile id");
      const parsed = parseOrThrow(UpdateDbProfileInputSchema, patch, "Invalid Profile patch");

      const existing = db.select().from(profilesTable).where(eq(profilesTable.id, validId)).get();
      if (!existing) {
        return null;
      }

      const nextValues: Partial<typeof profilesTable.$inferInsert> = {
        updatedAt: new Date().toISOString(),
      };
      if (parsed.name !== undefined) {
        nextValues.name = parsed.name;
      }
      if (parsed.avatarColor !== undefined) {
        nextValues.avatarColor = parsed.avatarColor;
      }
      if (parsed.pinHash !== undefined) {
        nextValues.pinHash = parsed.pinHash;
      }

      try {
        db.update(profilesTable).set(nextValues).where(eq(profilesTable.id, validId)).run();
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        if (/UNIQUE constraint failed/i.test(message)) {
          throw new HumDatabaseError(
            "CONFLICT",
            `A Profile named "${parsed.name ?? existing.name}" already exists`,
            { cause: err },
          );
        }
        throw new HumDatabaseError(
          "CONFLICT",
          `Failed to update Profile "${validId}": ${message}`,
          { cause: err },
        );
      }

      const updated = db.select().from(profilesTable).where(eq(profilesTable.id, validId)).get();
      return updated ? rowToProfile(updated) : null;
    },

    delete(id: string): boolean {
      const validId = parseOrThrow(NonEmptyIdSchema, id, "Invalid Profile id");

      return withTransaction(() => {
        const existing = db
          .select({
            id: profilesTable.id,
            isDefault: profilesTable.isDefault,
          })
          .from(profilesTable)
          .where(eq(profilesTable.id, validId))
          .get();
        if (!existing) {
          return false;
        }

        const countRow = db.select({ count: sql<number>`COUNT(*)` }).from(profilesTable).get();
        const totalProfiles = Number(countRow?.count ?? 0);
        if (totalProfiles <= 1) {
          throw new HumDatabaseError("CONFLICT", "Cannot delete the last remaining Profile");
        }

        if (existing.isDefault) {
          const nextDefault = db
            .select({ id: profilesTable.id })
            .from(profilesTable)
            .where(ne(profilesTable.id, validId))
            .orderBy(asc(profilesTable.createdAt), asc(profilesTable.id))
            .limit(1)
            .get();
          if (nextDefault) {
            db.update(profilesTable)
              .set({ isDefault: true, updatedAt: new Date().toISOString() })
              .where(eq(profilesTable.id, nextDefault.id))
              .run();
          }
        }

        const res = db.delete(profilesTable).where(eq(profilesTable.id, validId)).run();
        return Number(res.changes) > 0;
      });
    },
  };
}

export function createProfileSettingsRepository(
  db: NodeSQLiteDatabase<HumSchema>,
): ProfileSettingsRepository {
  function assertProfileExists(profileId: string): void {
    const existing = db
      .select({ id: profilesTable.id })
      .from(profilesTable)
      .where(eq(profilesTable.id, profileId))
      .get();
    if (!existing) {
      throw new HumDatabaseError("NOT_FOUND", `Profile "${profileId}" does not exist`);
    }
  }

  return {
    get(profileId?: string): ProfileSettings {
      const validProfileId = resolveProfileId(profileId);
      const row = db
        .select()
        .from(profileSettingsTable)
        .where(eq(profileSettingsTable.profileId, validProfileId))
        .get();
      if (row) {
        return rowToProfileSettings(row);
      }

      assertProfileExists(validProfileId);
      const nowIso = new Date().toISOString();
      db.insert(profileSettingsTable)
        .values({
          profileId: validProfileId,
          familyMode: false,
          hideLiveRecordings: false,
          crossfadeSeconds: 0,
          smartCrossfade: true,
          updatedAt: nowIso,
        })
        .onConflictDoNothing({ target: profileSettingsTable.profileId })
        .run();

      const persisted = db
        .select()
        .from(profileSettingsTable)
        .where(eq(profileSettingsTable.profileId, validProfileId))
        .get();
      if (!persisted) {
        throw new HumDatabaseError(
          "NOT_FOUND",
          `ProfileSettings for Profile "${validProfileId}" could not be loaded`,
        );
      }
      return rowToProfileSettings(persisted);
    },

    update(patch: UpdateProfileSettingsInput, profileId?: string): ProfileSettings {
      const validProfileId = resolveProfileId(profileId);
      const parsed = parseOrThrow(
        UpdateProfileSettingsInputSchema,
        patch,
        "Invalid ProfileSettings patch",
      );
      assertProfileExists(validProfileId);

      const existing = db
        .select()
        .from(profileSettingsTable)
        .where(eq(profileSettingsTable.profileId, validProfileId))
        .get();
      const nowIso = new Date().toISOString();

      const nextFamilyMode = parsed.familyMode ?? existing?.familyMode ?? false;
      const nextHideLiveRecordings =
        parsed.hideLiveRecordings ?? existing?.hideLiveRecordings ?? false;
      const nextCrossfadeSeconds = parsed.crossfadeSeconds ?? existing?.crossfadeSeconds ?? 0;
      const nextSmartCrossfade = parsed.smartCrossfade ?? existing?.smartCrossfade ?? true;

      db.insert(profileSettingsTable)
        .values({
          profileId: validProfileId,
          familyMode: nextFamilyMode,
          hideLiveRecordings: nextHideLiveRecordings,
          crossfadeSeconds: nextCrossfadeSeconds,
          smartCrossfade: nextSmartCrossfade,
          updatedAt: nowIso,
        })
        .onConflictDoUpdate({
          target: profileSettingsTable.profileId,
          set: {
            familyMode: nextFamilyMode,
            hideLiveRecordings: nextHideLiveRecordings,
            crossfadeSeconds: nextCrossfadeSeconds,
            smartCrossfade: nextSmartCrossfade,
            updatedAt: nowIso,
          },
        })
        .run();

      const persisted = db
        .select()
        .from(profileSettingsTable)
        .where(eq(profileSettingsTable.profileId, validProfileId))
        .get();
      if (!persisted) {
        throw new HumDatabaseError(
          "CONFLICT",
          `Failed to read persisted ProfileSettings for Profile "${validProfileId}"`,
        );
      }
      return rowToProfileSettings(persisted);
    },
  };
}
