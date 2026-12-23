import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  type AccountSessionSummary,
  DEFAULT_PROFILE_AVATAR_COLOR,
  DEFAULT_SESSION_DEVICE_LABEL,
  type InviteCodeSummary,
  type Profile,
  SessionDeviceLabelSchema,
  UsernameSchema,
} from "@hum/domain";
import { and, asc, desc, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import {
  type HumSchema,
  accountSessionsTable,
  inviteCodesTable,
  profilesTable,
} from "../schema.js";
import {
  type ActiveAccountSessionLookup,
  type ConsumeInviteCodeAndCreateAccountInput,
  ConsumeInviteCodeAndCreateAccountInputSchema,
  type ConsumeInviteCodeResult,
  type CreateAccountProfileInput,
  CreateAccountProfileInputSchema,
  type CreateAccountSessionInput,
  CreateAccountSessionInputSchema,
  type CreateDbInviteCodeInput,
  CreateDbInviteCodeInputSchema,
  NonEmptyIdSchema,
  type ProfileAuthRecord,
  type RevokeSessionByIdOptions,
  type RevokeSessionsOptions,
  type SetProfileCredentialsInput,
  SetProfileCredentialsInputSchema,
  insertAccountProfileInTx,
  mapProfileUniqueConflict,
  parseAccountInputOrThrow,
  resolveIsoNow,
  rowToAccountSessionSummary,
  rowToInviteCodeSummary,
  withImmediateTransaction,
} from "./account-repository-helpers.js";
import { rowToProfile } from "./profile-repository.js";

export type {
  ActiveAccountSessionLookup,
  ConsumeInviteCodeAndCreateAccountInput,
  ConsumeInviteCodeResult,
  CreateAccountProfileInput,
  CreateAccountSessionInput,
  CreateDbInviteCodeInput,
  ProfileAuthRecord,
  RevokeSessionByIdOptions,
  RevokeSessionsOptions,
  SetProfileCredentialsInput,
};

export interface AccountRepository {
  getProfileAuthByUsername(username: string): ProfileAuthRecord | null;
  getProfileAuthById(profileId: string): ProfileAuthRecord | null;
  hasAnyAdminWithPassword(): boolean;
  setProfileCredentials(profileId: string, input: SetProfileCredentialsInput): Profile | null;
  setProfileDisabled(profileId: string, disabled: boolean, now?: Date): Profile | null;
  createAccountProfile(input: CreateAccountProfileInput): Profile;

  createSession(input: CreateAccountSessionInput): AccountSessionSummary;
  findActiveSessionByTokenHash(tokenHash: string): ActiveAccountSessionLookup | null;
  touchSessionLastUsed(sessionId: string, now?: Date): boolean;
  revokeSessionById(sessionId: string, options?: RevokeSessionByIdOptions): boolean;
  revokeAllSessionsForProfile(profileId: string, options?: RevokeSessionsOptions): number;
  listActiveSessionsForProfile(profileId: string): readonly AccountSessionSummary[];

  createInviteCode(input: CreateDbInviteCodeInput): InviteCodeSummary;
  listInviteCodes(): readonly InviteCodeSummary[];
  revokeInviteCode(id: string, now?: Date): InviteCodeSummary | null;
  consumeInviteCodeAndCreateAccount(
    input: ConsumeInviteCodeAndCreateAccountInput,
  ): ConsumeInviteCodeResult;
}

export function createAccountRepository(
  db: NodeSQLiteDatabase<HumSchema>,
  rawClient: DatabaseSync,
): AccountRepository {
  return {
    getProfileAuthByUsername(username: string): ProfileAuthRecord | null {
      const parsedUsername = UsernameSchema.safeParse(username);
      if (!parsedUsername.success) {
        return null;
      }
      const row = db
        .select()
        .from(profilesTable)
        .where(
          and(
            isNotNull(profilesTable.username),
            sql`${profilesTable.username} = ${parsedUsername.data} COLLATE NOCASE`,
          ),
        )
        .get();
      if (!row) {
        return null;
      }
      return { profile: rowToProfile(row), passwordHash: row.passwordHash };
    },

    getProfileAuthById(profileId: string): ProfileAuthRecord | null {
      const validId = parseAccountInputOrThrow(NonEmptyIdSchema, profileId, "Invalid Profile id");
      const row = db.select().from(profilesTable).where(eq(profilesTable.id, validId)).get();
      if (!row) {
        return null;
      }
      return { profile: rowToProfile(row), passwordHash: row.passwordHash };
    },

    hasAnyAdminWithPassword(): boolean {
      const row = db
        .select({ id: profilesTable.id })
        .from(profilesTable)
        .where(
          and(
            eq(profilesTable.role, "admin"),
            isNotNull(profilesTable.passwordHash),
            sql`LENGTH(TRIM(${profilesTable.passwordHash})) > 0`,
          ),
        )
        .limit(1)
        .get();
      return row !== undefined;
    },

    setProfileCredentials(profileId: string, input: SetProfileCredentialsInput): Profile | null {
      const validId = parseAccountInputOrThrow(NonEmptyIdSchema, profileId, "Invalid Profile id");
      const parsed = parseAccountInputOrThrow(
        SetProfileCredentialsInputSchema,
        input,
        "Invalid Profile credentials update",
      );
      const nowIso = resolveIsoNow(parsed.now);

      try {
        return withImmediateTransaction(rawClient, () => {
          const existing = db
            .select()
            .from(profilesTable)
            .where(eq(profilesTable.id, validId))
            .get();
          if (!existing) {
            return null;
          }

          const nextValues: Partial<typeof profilesTable.$inferInsert> = {
            updatedAt: nowIso,
          };
          if (parsed.username !== undefined) {
            nextValues.username = parsed.username;
          }
          if (parsed.passwordHash !== undefined) {
            nextValues.passwordHash = parsed.passwordHash;
          }
          if (parsed.role !== undefined) {
            nextValues.role = parsed.role;
          }

          db.update(profilesTable).set(nextValues).where(eq(profilesTable.id, validId)).run();

          if (parsed.revokeAllSessions) {
            const revokeConditions = [
              eq(accountSessionsTable.profileId, validId),
              isNull(accountSessionsTable.revokedAt),
            ];
            if (parsed.keepSessionId !== undefined) {
              revokeConditions.push(ne(accountSessionsTable.id, parsed.keepSessionId));
            }
            db.update(accountSessionsTable)
              .set({ revokedAt: nowIso })
              .where(and(...revokeConditions))
              .run();
          }

          const updated = db
            .select()
            .from(profilesTable)
            .where(eq(profilesTable.id, validId))
            .get();
          return updated ? rowToProfile(updated) : null;
        });
      } catch (err: unknown) {
        if (err instanceof HumDatabaseError) {
          throw err;
        }
        throw mapProfileUniqueConflict(err, parsed.username, undefined);
      }
    },

    setProfileDisabled(profileId: string, disabled: boolean, now?: Date): Profile | null {
      const validId = parseAccountInputOrThrow(NonEmptyIdSchema, profileId, "Invalid Profile id");
      const nowIso = resolveIsoNow(now);

      return withImmediateTransaction(rawClient, () => {
        const existing = db.select().from(profilesTable).where(eq(profilesTable.id, validId)).get();
        if (!existing) {
          return null;
        }

        const nextDisabledAt = disabled ? (existing.disabledAt ?? nowIso) : null;
        db.update(profilesTable)
          .set({ disabledAt: nextDisabledAt, updatedAt: nowIso })
          .where(eq(profilesTable.id, validId))
          .run();

        if (disabled) {
          db.update(accountSessionsTable)
            .set({ revokedAt: nowIso })
            .where(
              and(
                eq(accountSessionsTable.profileId, validId),
                isNull(accountSessionsTable.revokedAt),
              ),
            )
            .run();
        }

        const updated = db.select().from(profilesTable).where(eq(profilesTable.id, validId)).get();
        return updated ? rowToProfile(updated) : null;
      });
    },

    createAccountProfile(input: CreateAccountProfileInput): Profile {
      const parsed = parseAccountInputOrThrow(
        CreateAccountProfileInputSchema,
        input,
        "Invalid Account Profile input",
      );
      const id = parsed.id ?? randomUUID();
      const nowIso = resolveIsoNow(parsed.now);
      const avatarColor = parsed.avatarColor ?? DEFAULT_PROFILE_AVATAR_COLOR;
      const role = parsed.role ?? "member";

      try {
        return withImmediateTransaction(rawClient, () =>
          insertAccountProfileInTx(db, {
            id,
            username: parsed.username,
            name: parsed.name,
            passwordHash: parsed.passwordHash,
            avatarColor,
            role,
            nowIso,
          }),
        );
      } catch (err: unknown) {
        if (err instanceof HumDatabaseError) {
          throw err;
        }
        throw mapProfileUniqueConflict(err, parsed.username, parsed.name);
      }
    },

    createSession(input: CreateAccountSessionInput): AccountSessionSummary {
      const parsed = parseAccountInputOrThrow(
        CreateAccountSessionInputSchema,
        input,
        "Invalid AccountSession input",
      );
      const rawDeviceLabel = parsed.deviceLabel?.trim() ?? "";
      const deviceLabel =
        rawDeviceLabel.length > 0
          ? parseAccountInputOrThrow(
              SessionDeviceLabelSchema,
              rawDeviceLabel,
              "Invalid session deviceLabel",
            )
          : DEFAULT_SESSION_DEVICE_LABEL;
      const id = parsed.id ?? randomUUID();
      const nowIso = resolveIsoNow(parsed.now);

      const profileRow = db
        .select({ id: profilesTable.id, disabledAt: profilesTable.disabledAt })
        .from(profilesTable)
        .where(eq(profilesTable.id, parsed.profileId))
        .get();
      if (!profileRow) {
        throw new HumDatabaseError("NOT_FOUND", `Profile "${parsed.profileId}" does not exist`);
      }
      if (profileRow.disabledAt !== null) {
        throw new HumDatabaseError(
          "CONFLICT",
          `Cannot create an AccountSession for disabled Profile "${parsed.profileId}"`,
        );
      }

      try {
        db.insert(accountSessionsTable)
          .values({
            id,
            profileId: parsed.profileId,
            tokenHash: parsed.tokenHash,
            deviceLabel,
            createdAt: nowIso,
            lastUsedAt: nowIso,
            revokedAt: null,
          })
          .run();
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        if (/UNIQUE constraint failed/i.test(message)) {
          throw new HumDatabaseError("CONFLICT", "AccountSession token hash already exists", {
            cause: err,
          });
        }
        throw new HumDatabaseError("CONFLICT", `Failed to create AccountSession: ${message}`, {
          cause: err,
        });
      }

      const persisted = db
        .select()
        .from(accountSessionsTable)
        .where(eq(accountSessionsTable.id, id))
        .get();
      if (!persisted) {
        throw new HumDatabaseError("CONFLICT", `Failed to read created AccountSession "${id}"`);
      }
      return rowToAccountSessionSummary(persisted);
    },

    findActiveSessionByTokenHash(tokenHash: string): ActiveAccountSessionLookup | null {
      if (tokenHash.length === 0 || tokenHash !== tokenHash.trim()) {
        return null;
      }

      const row = db
        .select({ session: accountSessionsTable, profile: profilesTable })
        .from(accountSessionsTable)
        .innerJoin(profilesTable, eq(accountSessionsTable.profileId, profilesTable.id))
        .where(
          and(
            eq(accountSessionsTable.tokenHash, tokenHash),
            isNull(accountSessionsTable.revokedAt),
            isNull(profilesTable.disabledAt),
          ),
        )
        .get();
      if (!row) {
        return null;
      }
      return {
        session: rowToAccountSessionSummary(row.session),
        profile: rowToProfile(row.profile),
      };
    },

    touchSessionLastUsed(sessionId: string, now?: Date): boolean {
      const validId = parseAccountInputOrThrow(
        NonEmptyIdSchema,
        sessionId,
        "Invalid AccountSession id",
      );
      const nowIso = resolveIsoNow(now);
      const result = db
        .update(accountSessionsTable)
        .set({ lastUsedAt: nowIso })
        .where(
          and(
            eq(accountSessionsTable.id, validId),
            isNull(accountSessionsTable.revokedAt),
            sql`EXISTS (
              SELECT 1 FROM profiles
              WHERE profiles.id = ${accountSessionsTable.profileId}
                AND profiles.disabled_at IS NULL
            )`,
          ),
        )
        .run();
      return Number(result.changes) > 0;
    },

    revokeSessionById(sessionId: string, options?: RevokeSessionByIdOptions): boolean {
      const validId = parseAccountInputOrThrow(
        NonEmptyIdSchema,
        sessionId,
        "Invalid AccountSession id",
      );
      const nowIso = resolveIsoNow(options?.now);
      const conditions = [
        eq(accountSessionsTable.id, validId),
        isNull(accountSessionsTable.revokedAt),
      ];
      if (options?.profileId !== undefined) {
        const validProfileId = parseAccountInputOrThrow(
          NonEmptyIdSchema,
          options.profileId,
          "Invalid Profile id",
        );
        conditions.push(eq(accountSessionsTable.profileId, validProfileId));
      }
      const result = db
        .update(accountSessionsTable)
        .set({ revokedAt: nowIso })
        .where(and(...conditions))
        .run();
      return Number(result.changes) > 0;
    },

    revokeAllSessionsForProfile(profileId: string, options?: RevokeSessionsOptions): number {
      const validProfileId = parseAccountInputOrThrow(
        NonEmptyIdSchema,
        profileId,
        "Invalid Profile id",
      );
      const nowIso = resolveIsoNow(options?.now);
      const conditions = [
        eq(accountSessionsTable.profileId, validProfileId),
        isNull(accountSessionsTable.revokedAt),
      ];
      if (options?.excludeSessionId !== undefined) {
        const validExcludeId = parseAccountInputOrThrow(
          NonEmptyIdSchema,
          options.excludeSessionId,
          "Invalid AccountSession id",
        );
        conditions.push(ne(accountSessionsTable.id, validExcludeId));
      }
      const result = db
        .update(accountSessionsTable)
        .set({ revokedAt: nowIso })
        .where(and(...conditions))
        .run();
      return Number(result.changes);
    },

    listActiveSessionsForProfile(profileId: string): readonly AccountSessionSummary[] {
      const validProfileId = parseAccountInputOrThrow(
        NonEmptyIdSchema,
        profileId,
        "Invalid Profile id",
      );
      const rows = db
        .select()
        .from(accountSessionsTable)
        .where(
          and(
            eq(accountSessionsTable.profileId, validProfileId),
            isNull(accountSessionsTable.revokedAt),
          ),
        )
        .orderBy(
          desc(accountSessionsTable.lastUsedAt),
          desc(accountSessionsTable.createdAt),
          asc(accountSessionsTable.id),
        )
        .all();
      return rows.map(rowToAccountSessionSummary);
    },

    createInviteCode(input: CreateDbInviteCodeInput): InviteCodeSummary {
      const parsed = parseAccountInputOrThrow(
        CreateDbInviteCodeInputSchema,
        input,
        "Invalid InviteCode input",
      );
      const id = parsed.id ?? randomUUID();
      const nowIso = resolveIsoNow(parsed.now);
      const label = parsed.label ?? "";
      const maxUses = parsed.maxUses ?? 1;
      const expiresAt = parsed.expiresAt ?? null;

      const creator = db
        .select({ id: profilesTable.id })
        .from(profilesTable)
        .where(eq(profilesTable.id, parsed.createdByProfileId))
        .get();
      if (!creator) {
        throw new HumDatabaseError(
          "NOT_FOUND",
          `Profile "${parsed.createdByProfileId}" does not exist`,
        );
      }

      try {
        db.insert(inviteCodesTable)
          .values({
            id,
            codeHash: parsed.codeHash,
            codePrefix: parsed.codePrefix,
            label,
            createdByProfileId: parsed.createdByProfileId,
            maxUses,
            usedCount: 0,
            expiresAt,
            revokedAt: null,
            createdAt: nowIso,
          })
          .run();
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        if (/UNIQUE constraint failed/i.test(message)) {
          throw new HumDatabaseError("CONFLICT", "InviteCode hash already exists", { cause: err });
        }
        throw new HumDatabaseError("CONFLICT", `Failed to create InviteCode: ${message}`, {
          cause: err,
        });
      }

      const persisted = db.select().from(inviteCodesTable).where(eq(inviteCodesTable.id, id)).get();
      if (!persisted) {
        throw new HumDatabaseError("CONFLICT", `Failed to read created InviteCode "${id}"`);
      }
      return rowToInviteCodeSummary(persisted);
    },

    listInviteCodes(): readonly InviteCodeSummary[] {
      const rows = db
        .select()
        .from(inviteCodesTable)
        .orderBy(desc(inviteCodesTable.createdAt), asc(inviteCodesTable.id))
        .all();
      return rows.map(rowToInviteCodeSummary);
    },

    revokeInviteCode(id: string, now?: Date): InviteCodeSummary | null {
      const validId = parseAccountInputOrThrow(NonEmptyIdSchema, id, "Invalid InviteCode id");
      const nowIso = resolveIsoNow(now);

      const existing = db
        .select()
        .from(inviteCodesTable)
        .where(eq(inviteCodesTable.id, validId))
        .get();
      if (!existing) {
        return null;
      }
      if (existing.revokedAt === null) {
        db.update(inviteCodesTable)
          .set({ revokedAt: nowIso })
          .where(and(eq(inviteCodesTable.id, validId), isNull(inviteCodesTable.revokedAt)))
          .run();
      }
      const updated = db
        .select()
        .from(inviteCodesTable)
        .where(eq(inviteCodesTable.id, validId))
        .get();
      return updated ? rowToInviteCodeSummary(updated) : null;
    },

    consumeInviteCodeAndCreateAccount(
      input: ConsumeInviteCodeAndCreateAccountInput,
    ): ConsumeInviteCodeResult {
      const parsed = parseAccountInputOrThrow(
        ConsumeInviteCodeAndCreateAccountInputSchema,
        input,
        "Invalid InviteCode registration input",
      );
      const nowIso = resolveIsoNow(parsed.now);
      const nowMs = Date.parse(nowIso);
      const profileId = randomUUID();
      const avatarColor = parsed.avatarColor ?? DEFAULT_PROFILE_AVATAR_COLOR;

      try {
        return withImmediateTransaction(rawClient, () => {
          const invite = db
            .select()
            .from(inviteCodesTable)
            .where(eq(inviteCodesTable.codeHash, parsed.codeHash))
            .get();
          if (!invite) {
            throw new HumDatabaseError("NOT_FOUND", "Invite code is invalid");
          }
          if (invite.revokedAt !== null) {
            throw new HumDatabaseError("CONFLICT", "Invite code has been revoked");
          }
          if (invite.expiresAt !== null) {
            const expiresAtMs = Date.parse(invite.expiresAt);
            if (Number.isNaN(expiresAtMs) || expiresAtMs <= nowMs) {
              throw new HumDatabaseError("CONFLICT", "Invite code has expired");
            }
          }
          if (invite.usedCount >= invite.maxUses) {
            throw new HumDatabaseError("CONFLICT", "Invite code has reached its maximum uses");
          }

          const updateResult = db
            .update(inviteCodesTable)
            .set({ usedCount: sql`${inviteCodesTable.usedCount} + 1` })
            .where(
              and(
                eq(inviteCodesTable.id, invite.id),
                isNull(inviteCodesTable.revokedAt),
                sql`${inviteCodesTable.usedCount} < ${inviteCodesTable.maxUses}`,
              ),
            )
            .run();
          if (Number(updateResult.changes) !== 1) {
            throw new HumDatabaseError("CONFLICT", "Invite code is no longer available");
          }

          const profile = insertAccountProfileInTx(db, {
            id: profileId,
            username: parsed.username,
            name: parsed.name,
            passwordHash: parsed.passwordHash,
            avatarColor,
            role: "member",
            nowIso,
          });

          const updatedInvite = db
            .select()
            .from(inviteCodesTable)
            .where(eq(inviteCodesTable.id, invite.id))
            .get();
          if (!updatedInvite) {
            throw new HumDatabaseError(
              "CONFLICT",
              `Failed to read updated InviteCode "${invite.id}"`,
            );
          }
          return { profile, inviteCode: rowToInviteCodeSummary(updatedInvite) };
        });
      } catch (err: unknown) {
        if (err instanceof HumDatabaseError) {
          throw err;
        }
        throw mapProfileUniqueConflict(err, parsed.username, parsed.name);
      }
    },
  };
}
