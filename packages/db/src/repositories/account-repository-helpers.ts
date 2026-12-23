import type { DatabaseSync } from "node:sqlite";
import {
  type AccountSessionSummary,
  AccountSessionSummarySchema,
  type InviteCodeSummary,
  InviteCodeSummarySchema,
  MAX_INVITE_CODE_LABEL_LENGTH,
  MAX_INVITE_CODE_USES,
  type Profile,
  type ProfileAvatarColor,
  ProfileAvatarColorSchema,
  ProfileNameSchema,
  type ProfileRole,
  ProfileRoleSchema,
  UsernameSchema,
} from "@hum/domain";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import {
  type HumSchema,
  type accountSessionsTable,
  type inviteCodesTable,
  profilesTable,
} from "../schema.js";
import { rowToProfile, seedNewProfileDefaults } from "./profile-repository.js";

export const NonEmptyIdSchema: z.ZodType<string> = z.string().trim().min(1).max(200);
const IsoDateTimeSchema = z.iso.datetime({ offset: true });
const SecretHashSchema: z.ZodType<string> = z
  .string()
  .min(1, "Hash must be non-empty")
  .max(512, "Hash must not exceed 512 characters")
  .refine(
    (value) => value === value.trim(),
    "Hash must not contain leading or trailing whitespace",
  );
const InviteCodePrefixSchema: z.ZodType<string> = z.string().trim().min(1).max(32);

export interface ProfileAuthRecord {
  readonly profile: Profile;
  readonly passwordHash: string | null;
}

export interface SetProfileCredentialsInput {
  readonly username?: string | undefined;
  readonly passwordHash?: string | null | undefined;
  readonly role?: ProfileRole | undefined;
  readonly revokeAllSessions?: boolean | undefined;
  readonly keepSessionId?: string | undefined;
  readonly now?: Date | undefined;
}

export const SetProfileCredentialsInputSchema: z.ZodType<SetProfileCredentialsInput> = z
  .strictObject({
    username: UsernameSchema.optional(),
    passwordHash: SecretHashSchema.nullable().optional(),
    role: ProfileRoleSchema.optional(),
    revokeAllSessions: z.boolean().optional(),
    keepSessionId: NonEmptyIdSchema.optional(),
    now: z.date().optional(),
  })
  .refine(
    (value) =>
      value.username !== undefined || value.passwordHash !== undefined || value.role !== undefined,
    {
      message: "At least one credential field (username, passwordHash, or role) must be provided",
    },
  );

export interface CreateAccountProfileInput {
  readonly id?: string | undefined;
  readonly username: string;
  readonly name: string;
  readonly passwordHash: string;
  readonly avatarColor?: ProfileAvatarColor | undefined;
  readonly role?: ProfileRole | undefined;
  readonly now?: Date | undefined;
}

export const CreateAccountProfileInputSchema: z.ZodType<CreateAccountProfileInput> = z.strictObject(
  {
    id: NonEmptyIdSchema.optional(),
    username: UsernameSchema,
    name: ProfileNameSchema,
    passwordHash: SecretHashSchema,
    avatarColor: ProfileAvatarColorSchema.optional(),
    role: ProfileRoleSchema.optional(),
    now: z.date().optional(),
  },
);

export interface CreateAccountSessionInput {
  readonly id?: string | undefined;
  readonly profileId: string;
  readonly tokenHash: string;
  readonly deviceLabel?: string | undefined;
  readonly now?: Date | undefined;
}

export const CreateAccountSessionInputSchema: z.ZodType<CreateAccountSessionInput> = z.strictObject(
  {
    id: NonEmptyIdSchema.optional(),
    profileId: NonEmptyIdSchema,
    tokenHash: SecretHashSchema,
    deviceLabel: z.string().optional(),
    now: z.date().optional(),
  },
);

export interface ActiveAccountSessionLookup {
  readonly session: AccountSessionSummary;
  readonly profile: Profile;
}

export interface RevokeSessionByIdOptions {
  readonly profileId?: string | undefined;
  readonly now?: Date | undefined;
}

export interface RevokeSessionsOptions {
  readonly excludeSessionId?: string | undefined;
  readonly now?: Date | undefined;
}

export interface CreateDbInviteCodeInput {
  readonly id?: string | undefined;
  readonly codeHash: string;
  readonly codePrefix: string;
  readonly label?: string | undefined;
  readonly createdByProfileId: string;
  readonly maxUses?: number | undefined;
  readonly expiresAt?: string | null | undefined;
  readonly now?: Date | undefined;
}

export const CreateDbInviteCodeInputSchema: z.ZodType<CreateDbInviteCodeInput> = z.strictObject({
  id: NonEmptyIdSchema.optional(),
  codeHash: SecretHashSchema,
  codePrefix: InviteCodePrefixSchema,
  label: z.string().trim().max(MAX_INVITE_CODE_LABEL_LENGTH).optional(),
  createdByProfileId: NonEmptyIdSchema,
  maxUses: z.int().min(1).max(MAX_INVITE_CODE_USES).optional(),
  expiresAt: IsoDateTimeSchema.nullable().optional(),
  now: z.date().optional(),
});

export interface ConsumeInviteCodeAndCreateAccountInput {
  readonly codeHash: string;
  readonly username: string;
  readonly name: string;
  readonly passwordHash: string;
  readonly avatarColor?: ProfileAvatarColor | undefined;
  readonly now?: Date | undefined;
}

export const ConsumeInviteCodeAndCreateAccountInputSchema: z.ZodType<ConsumeInviteCodeAndCreateAccountInput> =
  z.strictObject({
    codeHash: SecretHashSchema,
    username: UsernameSchema,
    name: ProfileNameSchema,
    passwordHash: SecretHashSchema,
    avatarColor: ProfileAvatarColorSchema.optional(),
    now: z.date().optional(),
  });

export interface ConsumeInviteCodeResult {
  readonly profile: Profile;
  readonly inviteCode: InviteCodeSummary;
}

export function parseAccountInputOrThrow<T>(
  schema: z.ZodType<T>,
  input: unknown,
  context: string,
): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new HumDatabaseError(
      "VALIDATION_ERROR",
      `${context}: ${result.error.issues.map((issue) => issue.message).join("; ")}`,
    );
  }
  return result.data;
}

export function resolveIsoNow(now?: Date): string {
  const date = now ?? new Date();
  if (Number.isNaN(date.getTime())) {
    throw new HumDatabaseError("VALIDATION_ERROR", "Timestamp must be a valid Date");
  }
  return date.toISOString();
}

export function withImmediateTransaction<T>(rawClient: DatabaseSync, fn: () => T): T {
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

export function rowToAccountSessionSummary(
  row: typeof accountSessionsTable.$inferSelect,
): AccountSessionSummary {
  return AccountSessionSummarySchema.parse({
    id: row.id,
    profileId: row.profileId,
    deviceLabel: row.deviceLabel,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    revokedAt: row.revokedAt,
  });
}

export function rowToInviteCodeSummary(
  row: typeof inviteCodesTable.$inferSelect,
): InviteCodeSummary {
  return InviteCodeSummarySchema.parse({
    id: row.id,
    codePrefix: row.codePrefix,
    label: row.label,
    createdByProfileId: row.createdByProfileId,
    maxUses: row.maxUses,
    usedCount: row.usedCount,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  });
}

export function mapProfileUniqueConflict(
  err: unknown,
  username: string | undefined,
  name: string | undefined,
): HumDatabaseError {
  const message = err instanceof Error ? err.message : String(err);
  if (/UNIQUE constraint failed/i.test(message)) {
    if (/profiles\.username/i.test(message)) {
      return new HumDatabaseError("CONFLICT", `Username "${username ?? ""}" is already taken`, {
        cause: err,
      });
    }
    if (/profiles\.name/i.test(message)) {
      return new HumDatabaseError("CONFLICT", `A Profile named "${name ?? ""}" already exists`, {
        cause: err,
      });
    }
    return new HumDatabaseError(
      "CONFLICT",
      "Account credentials conflict with an existing Profile",
      { cause: err },
    );
  }
  return new HumDatabaseError("CONFLICT", `Failed to persist Profile account: ${message}`, {
    cause: err,
  });
}

export function insertAccountProfileInTx(
  db: NodeSQLiteDatabase<HumSchema>,
  params: {
    readonly id: string;
    readonly username: string;
    readonly name: string;
    readonly passwordHash: string;
    readonly avatarColor: ProfileAvatarColor;
    readonly role: ProfileRole;
    readonly nowIso: string;
  },
): Profile {
  db.insert(profilesTable)
    .values({
      id: params.id,
      username: params.username,
      name: params.name,
      avatarColor: params.avatarColor,
      passwordHash: params.passwordHash,
      role: params.role,
      pinHash: null,
      isDefault: false,
      disabledAt: null,
      createdAt: params.nowIso,
      updatedAt: params.nowIso,
    })
    .run();

  seedNewProfileDefaults(db, params.id, params.nowIso);

  const persisted = db.select().from(profilesTable).where(eq(profilesTable.id, params.id)).get();
  if (!persisted) {
    throw new HumDatabaseError("CONFLICT", `Failed to read created Profile "${params.id}"`);
  }
  return rowToProfile(persisted);
}
