import { randomUUID } from "node:crypto";
import {
  type LibraryRoot,
  type LibraryRootKind,
  LibraryRootKindSchema,
  MAX_SMART_PLAYLIST_LIMIT,
  type RuleGroup,
  RuleGroupSchema,
  type ScanRun,
  type SmartPlaylist,
  type SortOrder,
  SortOrderSchema,
  type Tag,
  TagNameSchema,
  isVibeTagName,
} from "@hum/domain";
import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import {
  type HumSchema,
  libraryRootsTable,
  scanRunsTable,
  settingsTable,
  smartPlaylistsTable,
  tagsTable,
  trackVibeOverridesTable,
} from "../schema.js";
import { type ProfileSettingsRepository, resolveProfileId } from "./profile-repository.js";

const NonEmptyStringSchema = z.string().trim().min(1);
const IsoDateTimeSchema = z.iso.datetime({ offset: true });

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

// --- LibraryRootRepository ---

const CreateLibraryRootInputSchema: z.ZodType<CreateLibraryRootInput> = z.strictObject({
  id: NonEmptyStringSchema.optional(),
  name: NonEmptyStringSchema.max(200),
  path: NonEmptyStringSchema,
  kind: LibraryRootKindSchema,
  createdAt: IsoDateTimeSchema.optional(),
});

export interface CreateLibraryRootInput {
  readonly id?: string | undefined;
  readonly name: string;
  readonly path: string;
  readonly kind: LibraryRootKind;
  readonly createdAt?: string | undefined;
}

export interface LibraryRootRepository {
  create(input: CreateLibraryRootInput): LibraryRoot;
  getById(id: string): LibraryRoot | null;
  list(): readonly LibraryRoot[];
  delete(id: string): boolean;
}

export function createLibraryRootRepository(
  db: NodeSQLiteDatabase<HumSchema>,
): LibraryRootRepository {
  return {
    create(input: CreateLibraryRootInput): LibraryRoot {
      const parsed = parseOrThrow(CreateLibraryRootInputSchema, input, "Invalid LibraryRoot input");
      const record: LibraryRoot = {
        id: parsed.id ?? randomUUID(),
        name: parsed.name,
        path: parsed.path,
        kind: parsed.kind,
        createdAt: parsed.createdAt ?? new Date().toISOString(),
      };
      try {
        db.insert(libraryRootsTable).values(record).run();
      } catch (err) {
        throw new HumDatabaseError(
          "CONFLICT",
          `LibraryRoot could not be created (duplicate id or path): ${err instanceof Error ? err.message : String(err)}`,
          { cause: err },
        );
      }
      return record;
    },

    getById(id: string): LibraryRoot | null {
      const validId = parseOrThrow(NonEmptyStringSchema, id, "Invalid LibraryRoot id");
      const row = db
        .select()
        .from(libraryRootsTable)
        .where(eq(libraryRootsTable.id, validId))
        .get();
      return row ?? null;
    },

    list(): readonly LibraryRoot[] {
      return db.select().from(libraryRootsTable).orderBy(asc(libraryRootsTable.createdAt)).all();
    },

    delete(id: string): boolean {
      const validId = parseOrThrow(NonEmptyStringSchema, id, "Invalid LibraryRoot id");
      const res = db.delete(libraryRootsTable).where(eq(libraryRootsTable.id, validId)).run();
      return res.changes > 0;
    },
  };
}

// --- TagRepository ---

export interface TagRepository {
  ensure(name: string): Tag;
  getByName(name: string): Tag | null;
  list(): readonly Tag[];
  delete(id: string): boolean;
}

export function createTagRepository(db: NodeSQLiteDatabase<HumSchema>): TagRepository {
  return {
    ensure(name: string): Tag {
      const validName = parseOrThrow(TagNameSchema, name, "Invalid Tag name");
      const existing = db.select().from(tagsTable).where(eq(tagsTable.name, validName)).get();
      if (existing) {
        return existing;
      }
      const record: Tag = {
        id: randomUUID(),
        name: validName,
        createdAt: new Date().toISOString(),
      };
      db.insert(tagsTable).values(record).onConflictDoNothing({ target: tagsTable.name }).run();
      const persisted = db.select().from(tagsTable).where(eq(tagsTable.name, validName)).get();
      if (!persisted) {
        throw new HumDatabaseError("CONFLICT", `Failed to ensure Tag "${validName}"`);
      }
      return persisted;
    },

    getByName(name: string): Tag | null {
      const validName = parseOrThrow(TagNameSchema, name, "Invalid Tag name");
      return db.select().from(tagsTable).where(eq(tagsTable.name, validName)).get() ?? null;
    },

    list(): readonly Tag[] {
      return db.select().from(tagsTable).orderBy(asc(tagsTable.name)).all();
    },

    delete(id: string): boolean {
      const validId = parseOrThrow(NonEmptyStringSchema, id, "Invalid Tag id");
      return db.transaction(() => {
        const existing = db
          .select({ id: tagsTable.id, name: tagsTable.name })
          .from(tagsTable)
          .where(eq(tagsTable.id, validId))
          .get();
        if (!existing) {
          return false;
        }
        const res = db.delete(tagsTable).where(eq(tagsTable.id, validId)).run();
        if (res.changes > 0 && isVibeTagName(existing.name)) {
          db.delete(trackVibeOverridesTable)
            .where(
              and(
                eq(trackVibeOverridesTable.vibeSlug, existing.name),
                eq(trackVibeOverridesTable.state, "pinned"),
              ),
            )
            .run();
        }
        return res.changes > 0;
      });
    },
  };
}

// --- SmartPlaylistRepository ---

const CreateSmartPlaylistInputSchema: z.ZodType<CreateSmartPlaylistInput> = z.strictObject({
  id: NonEmptyStringSchema.optional(),
  name: NonEmptyStringSchema.max(200),
  ruleGroup: RuleGroupSchema,
  sortOrder: SortOrderSchema,
  limit: z.int().positive().max(MAX_SMART_PLAYLIST_LIMIT).nullable(),
});

export interface CreateSmartPlaylistInput {
  readonly id?: string | undefined;
  readonly name: string;
  readonly ruleGroup: RuleGroup;
  readonly sortOrder: SortOrder;
  readonly limit: number | null;
}

const UpdateSmartPlaylistInputSchema: z.ZodType<UpdateSmartPlaylistInput> = z.strictObject({
  name: NonEmptyStringSchema.max(200).optional(),
  ruleGroup: RuleGroupSchema.optional(),
  sortOrder: SortOrderSchema.optional(),
  limit: z.int().positive().max(MAX_SMART_PLAYLIST_LIMIT).nullable().optional(),
});

export interface UpdateSmartPlaylistInput {
  readonly name?: string | undefined;
  readonly ruleGroup?: RuleGroup | undefined;
  readonly sortOrder?: SortOrder | undefined;
  readonly limit?: number | null | undefined;
}

export interface SmartPlaylistRepository {
  create(input: CreateSmartPlaylistInput, profileId?: string): SmartPlaylist;
  getById(id: string, profileId?: string): SmartPlaylist | null;
  list(profileId?: string): readonly SmartPlaylist[];
  update(id: string, patch: UpdateSmartPlaylistInput, profileId?: string): SmartPlaylist | null;
  delete(id: string, profileId?: string): boolean;
}

function hydrateSmartPlaylist(row: typeof smartPlaylistsTable.$inferSelect): SmartPlaylist {
  const parsedJson: unknown = JSON.parse(row.ruleGroupJson);
  const ruleGroup = parseOrThrow(RuleGroupSchema, parsedJson, "Corrupt SmartPlaylist ruleGroup");
  return {
    id: row.id,
    name: row.name,
    ruleGroup,
    sortOrder: {
      field: row.sortField,
      direction: row.sortDirection,
    },
    limit: row.trackLimit,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function createSmartPlaylistRepository(
  db: NodeSQLiteDatabase<HumSchema>,
): SmartPlaylistRepository {
  return {
    create(input: CreateSmartPlaylistInput, profileId?: string): SmartPlaylist {
      const parsed = parseOrThrow(
        CreateSmartPlaylistInputSchema,
        input,
        "Invalid SmartPlaylist input",
      );
      const validProfileId = resolveProfileId(profileId);
      const nowIso = new Date().toISOString();
      const id = parsed.id ?? randomUUID();

      try {
        db.insert(smartPlaylistsTable)
          .values({
            id,
            profileId: validProfileId,
            name: parsed.name,
            ruleGroupJson: JSON.stringify(parsed.ruleGroup),
            sortField: parsed.sortOrder.field,
            sortDirection: parsed.sortOrder.direction,
            trackLimit: parsed.limit,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .run();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (/FOREIGN KEY constraint failed/i.test(message)) {
          throw new HumDatabaseError("NOT_FOUND", `Profile "${validProfileId}" does not exist`, {
            cause: err,
          });
        }
        throw new HumDatabaseError("CONFLICT", `SmartPlaylist could not be created: ${message}`, {
          cause: err,
        });
      }

      return {
        id,
        name: parsed.name,
        ruleGroup: parsed.ruleGroup,
        sortOrder: parsed.sortOrder,
        limit: parsed.limit,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
    },

    getById(id: string, profileId?: string): SmartPlaylist | null {
      const validId = parseOrThrow(NonEmptyStringSchema, id, "Invalid SmartPlaylist id");
      const validProfileId = resolveProfileId(profileId);
      const row = db
        .select()
        .from(smartPlaylistsTable)
        .where(
          and(
            eq(smartPlaylistsTable.id, validId),
            eq(smartPlaylistsTable.profileId, validProfileId),
          ),
        )
        .get();
      return row ? hydrateSmartPlaylist(row) : null;
    },

    list(profileId?: string): readonly SmartPlaylist[] {
      const validProfileId = resolveProfileId(profileId);
      const rows = db
        .select()
        .from(smartPlaylistsTable)
        .where(eq(smartPlaylistsTable.profileId, validProfileId))
        .orderBy(asc(smartPlaylistsTable.name), asc(smartPlaylistsTable.id))
        .all();
      return rows.map(hydrateSmartPlaylist);
    },

    update(id: string, patch: UpdateSmartPlaylistInput, profileId?: string): SmartPlaylist | null {
      const validId = parseOrThrow(NonEmptyStringSchema, id, "Invalid SmartPlaylist id");
      const validProfileId = resolveProfileId(profileId);
      const parsed = parseOrThrow(
        UpdateSmartPlaylistInputSchema,
        patch,
        "Invalid SmartPlaylist patch",
      );

      const updateValues: Partial<typeof smartPlaylistsTable.$inferInsert> = {
        updatedAt: new Date().toISOString(),
      };
      if (parsed.name !== undefined) {
        updateValues.name = parsed.name;
      }
      if (parsed.ruleGroup !== undefined) {
        updateValues.ruleGroupJson = JSON.stringify(parsed.ruleGroup);
      }
      if (parsed.sortOrder !== undefined) {
        updateValues.sortField = parsed.sortOrder.field;
        updateValues.sortDirection = parsed.sortOrder.direction;
      }
      if (parsed.limit !== undefined) {
        updateValues.trackLimit = parsed.limit;
      }

      let changedRows = 0;
      try {
        const res = db
          .update(smartPlaylistsTable)
          .set(updateValues)
          .where(
            and(
              eq(smartPlaylistsTable.id, validId),
              eq(smartPlaylistsTable.profileId, validProfileId),
            ),
          )
          .run();
        changedRows = Number(res.changes);
      } catch (err) {
        throw new HumDatabaseError(
          "CONFLICT",
          `SmartPlaylist could not be updated: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err },
        );
      }
      if (changedRows === 0) {
        return null;
      }
      const row = db
        .select()
        .from(smartPlaylistsTable)
        .where(
          and(
            eq(smartPlaylistsTable.id, validId),
            eq(smartPlaylistsTable.profileId, validProfileId),
          ),
        )
        .get();
      return row ? hydrateSmartPlaylist(row) : null;
    },

    delete(id: string, profileId?: string): boolean {
      const validId = parseOrThrow(NonEmptyStringSchema, id, "Invalid SmartPlaylist id");
      const validProfileId = resolveProfileId(profileId);
      const res = db
        .delete(smartPlaylistsTable)
        .where(
          and(
            eq(smartPlaylistsTable.id, validId),
            eq(smartPlaylistsTable.profileId, validProfileId),
          ),
        )
        .run();
      return res.changes > 0;
    },
  };
}

// --- ScanRunRepository ---

const MAX_SCAN_RUNS_LIMIT = 100;

const CreateScanRunInputSchema: z.ZodType<CreateScanRunInput> = z.strictObject({
  id: NonEmptyStringSchema.optional(),
  libraryRootIds: z.array(NonEmptyStringSchema).min(1),
  startedAt: IsoDateTimeSchema.optional(),
});

export interface CreateScanRunInput {
  readonly id?: string | undefined;
  readonly libraryRootIds: readonly string[];
  readonly startedAt?: string | undefined;
}

const FinishScanRunInputSchema: z.ZodType<FinishScanRunInput> = z.strictObject({
  status: z.enum(["completed", "failed"]),
  finishedAt: IsoDateTimeSchema.optional(),
  addedCount: z.int().nonnegative(),
  updatedCount: z.int().nonnegative(),
  missingCount: z.int().nonnegative(),
  errorCount: z.int().nonnegative(),
  errorMessage: z.string().max(2000).nullable(),
});

export interface FinishScanRunInput {
  readonly status: "completed" | "failed";
  readonly finishedAt?: string | undefined;
  readonly addedCount: number;
  readonly updatedCount: number;
  readonly missingCount: number;
  readonly errorCount: number;
  readonly errorMessage: string | null;
}

export interface ScanRunRepository {
  create(input: CreateScanRunInput): ScanRun;
  getById(id: string): ScanRun | null;
  finish(id: string, input: FinishScanRunInput): ScanRun | null;
  listRecent(limit?: number): readonly ScanRun[];
}

const StringArraySchema = z.array(NonEmptyStringSchema).min(1);

function hydrateScanRun(row: typeof scanRunsTable.$inferSelect): ScanRun {
  const parsedIds: unknown = JSON.parse(row.libraryRootIdsJson);
  const libraryRootIds = parseOrThrow(
    StringArraySchema,
    parsedIds,
    "Corrupt ScanRun libraryRootIds",
  );
  return {
    id: row.id,
    libraryRootIds,
    status: row.status,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    addedCount: row.addedCount,
    updatedCount: row.updatedCount,
    missingCount: row.missingCount,
    errorCount: row.errorCount,
    errorMessage: row.errorMessage,
  };
}

export function createScanRunRepository(db: NodeSQLiteDatabase<HumSchema>): ScanRunRepository {
  return {
    create(input: CreateScanRunInput): ScanRun {
      const parsed = parseOrThrow(CreateScanRunInputSchema, input, "Invalid ScanRun input");
      const id = parsed.id ?? randomUUID();
      const startedAt = parsed.startedAt ?? new Date().toISOString();

      try {
        db.insert(scanRunsTable)
          .values({
            id,
            libraryRootIdsJson: JSON.stringify(parsed.libraryRootIds),
            status: "running",
            startedAt,
            finishedAt: null,
            addedCount: 0,
            updatedCount: 0,
            missingCount: 0,
            errorCount: 0,
            errorMessage: null,
          })
          .run();
      } catch (err) {
        throw new HumDatabaseError(
          "CONFLICT",
          `ScanRun could not be created: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err },
        );
      }

      return {
        id,
        libraryRootIds: [...parsed.libraryRootIds],
        status: "running",
        startedAt,
        finishedAt: null,
        addedCount: 0,
        updatedCount: 0,
        missingCount: 0,
        errorCount: 0,
        errorMessage: null,
      };
    },

    getById(id: string): ScanRun | null {
      const validId = parseOrThrow(NonEmptyStringSchema, id, "Invalid ScanRun id");
      const row = db.select().from(scanRunsTable).where(eq(scanRunsTable.id, validId)).get();
      return row ? hydrateScanRun(row) : null;
    },

    finish(id: string, input: FinishScanRunInput): ScanRun | null {
      const validId = parseOrThrow(NonEmptyStringSchema, id, "Invalid ScanRun id");
      const parsed = parseOrThrow(FinishScanRunInputSchema, input, "Invalid ScanRun finish input");
      const finishedAt = parsed.finishedAt ?? new Date().toISOString();

      const res = db
        .update(scanRunsTable)
        .set({
          status: parsed.status,
          finishedAt,
          addedCount: parsed.addedCount,
          updatedCount: parsed.updatedCount,
          missingCount: parsed.missingCount,
          errorCount: parsed.errorCount,
          errorMessage: parsed.errorMessage,
        })
        .where(eq(scanRunsTable.id, validId))
        .run();

      if (res.changes === 0) {
        return null;
      }
      const row = db.select().from(scanRunsTable).where(eq(scanRunsTable.id, validId)).get();
      return row ? hydrateScanRun(row) : null;
    },

    listRecent(limit = 20): readonly ScanRun[] {
      const validLimit = parseOrThrow(
        z.int().min(1).max(MAX_SCAN_RUNS_LIMIT),
        limit,
        "Invalid ScanRun list limit",
      );
      const rows = db
        .select()
        .from(scanRunsTable)
        .orderBy(desc(scanRunsTable.startedAt), desc(scanRunsTable.id))
        .limit(validLimit)
        .all();
      return rows.map(hydrateScanRun);
    },
  };
}

// --- SettingsRepository ---

const SettingKeySchema = z.string().trim().min(1).max(200);
const SettingValueSchema = z.string().max(65_536);

export interface SettingsRepository {
  get(key: string): string | null;
  set(key: string, value: string): void;
  delete(key: string): boolean;
  getHideLiveRecordings(profileId?: string): boolean;
  setHideLiveRecordings(enabled: boolean, profileId?: string): boolean;
  getFamilyMode(profileId?: string): boolean;
  setFamilyMode(enabled: boolean, profileId?: string): boolean;
}

export function createSettingsRepository(
  db: NodeSQLiteDatabase<HumSchema>,
  profileSettings: ProfileSettingsRepository,
): SettingsRepository {
  function getSetting(key: string): string | null {
    const validKey = parseOrThrow(SettingKeySchema, key, "Invalid setting key");
    const row = db.select().from(settingsTable).where(eq(settingsTable.key, validKey)).get();
    return row ? row.value : null;
  }

  function setSetting(key: string, value: string): void {
    const validKey = parseOrThrow(SettingKeySchema, key, "Invalid setting key");
    const validValue = parseOrThrow(SettingValueSchema, value, "Invalid setting value");
    const nowIso = new Date().toISOString();
    db.insert(settingsTable)
      .values({ key: validKey, value: validValue, updatedAt: nowIso })
      .onConflictDoUpdate({
        target: settingsTable.key,
        set: { value: validValue, updatedAt: nowIso },
      })
      .run();
  }

  return {
    get: getSetting,

    set: setSetting,

    delete(key: string): boolean {
      const validKey = parseOrThrow(SettingKeySchema, key, "Invalid setting key");
      const res = db.delete(settingsTable).where(eq(settingsTable.key, validKey)).run();
      return res.changes > 0;
    },

    getHideLiveRecordings(profileId?: string): boolean {
      return profileSettings.get(profileId).hideLiveRecordings;
    },

    setHideLiveRecordings(enabled: boolean, profileId?: string): boolean {
      const validEnabled = parseOrThrow(z.boolean(), enabled, "Invalid hideLiveRecordings flag");
      return profileSettings.update({ hideLiveRecordings: validEnabled }, profileId)
        .hideLiveRecordings;
    },

    getFamilyMode(profileId?: string): boolean {
      return profileSettings.get(profileId).familyMode;
    },

    setFamilyMode(enabled: boolean, profileId?: string): boolean {
      const validEnabled = parseOrThrow(z.boolean(), enabled, "Invalid familyMode flag");
      return profileSettings.update({ familyMode: validEnabled }, profileId).familyMode;
    },
  };
}
