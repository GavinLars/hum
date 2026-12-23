import { describe, expect, it } from "vitest";
import {
  AccountAuthStatusSchema,
  AccountSessionSummarySchema,
  AdminAccountSummarySchema,
  AdminImpersonateInputSchema,
  AdminResetPasswordInputSchema,
  AuthSessionResponseSchema,
  AuthUserSchema,
  ChangePasswordInputSchema,
  CreateInviteCodeInputSchema,
  CreateInviteCodeResponseSchema,
  DEFAULT_ADMIN_USERNAME,
  DEFAULT_SESSION_DEVICE_LABEL,
  InviteCodeInputSchema,
  InviteCodeSummarySchema,
  LoginInputSchema,
  MAX_INVITE_CODE_USES,
  MAX_PASSWORD_LENGTH,
  MAX_USERNAME_LENGTH,
  MIN_PASSWORD_LENGTH,
  MIN_USERNAME_LENGTH,
  PROFILE_ROLES,
  PasswordSchema,
  ProfileRoleSchema,
  RegisterAccountInputSchema,
  SetupAdminInputSchema,
  UsernameSchema,
  toAdminAccountSummary,
  toAuthUser,
} from "./index.js";

describe("@hum/domain Account, InviteCode, and AccountSession schemas", () => {
  it("validates ProfileRoleSchema strictly", () => {
    expect(PROFILE_ROLES).toEqual(["admin", "member"]);
    for (const role of ProfileRoleSchema.options) {
      expect(ProfileRoleSchema.parse(role)).toBe(role);
    }
    expect(ProfileRoleSchema.safeParse("owner").success).toBe(false);
    expect(ProfileRoleSchema.safeParse("guest").success).toBe(false);
    expect(ProfileRoleSchema.safeParse("").success).toBe(false);
    expect(DEFAULT_ADMIN_USERNAME).toBe("gavin");
  });

  it("normalizes and validates UsernameSchema (3-32 lowercase alphanumeric + _/-)", () => {
    expect(UsernameSchema.parse("  Gavin_01-Home  ")).toBe("gavin_01-home");
    expect(UsernameSchema.parse("abc")).toBe("abc");
    expect(UsernameSchema.parse("a".repeat(MAX_USERNAME_LENGTH))).toBe(
      "a".repeat(MAX_USERNAME_LENGTH),
    );

    expect(UsernameSchema.safeParse("ab").success).toBe(false);
    expect(UsernameSchema.safeParse("  ab  ").success).toBe(false);
    expect(UsernameSchema.safeParse("a".repeat(MAX_USERNAME_LENGTH + 1)).success).toBe(false);
    expect(UsernameSchema.safeParse("ga vin").success).toBe(false);
    expect(UsernameSchema.safeParse("gavin@hum").success).toBe(false);
    expect(UsernameSchema.safeParse("gavin.dev").success).toBe(false);
    expect(MIN_USERNAME_LENGTH).toBe(3);
  });

  it("validates PasswordSchema (8-128 chars) without trimming valid passphrases", () => {
    expect(PasswordSchema.parse("correct horse battery staple")).toBe(
      "correct horse battery staple",
    );
    expect(PasswordSchema.parse("  padded pass  ")).toBe("  padded pass  ");
    expect(PasswordSchema.parse("x".repeat(MIN_PASSWORD_LENGTH))).toBe(
      "x".repeat(MIN_PASSWORD_LENGTH),
    );
    expect(PasswordSchema.parse("x".repeat(MAX_PASSWORD_LENGTH))).toBe(
      "x".repeat(MAX_PASSWORD_LENGTH),
    );

    expect(PasswordSchema.safeParse("short77").success).toBe(false);
    expect(PasswordSchema.safeParse("        ").success).toBe(false);
    expect(PasswordSchema.safeParse("x".repeat(MAX_PASSWORD_LENGTH + 1)).success).toBe(false);
  });

  it("validates InviteCodeInputSchema, CreateInviteCodeInputSchema, and InviteCodeSummarySchema", () => {
    expect(InviteCodeInputSchema.parse("  HUM-ABCD-1234  ")).toBe("HUM-ABCD-1234");
    expect(InviteCodeInputSchema.safeParse("abc").success).toBe(false);

    expect(
      CreateInviteCodeInputSchema.parse({
        label: "  Brother iPhone  ",
        maxUses: 3,
        expiresAt: "2027-01-01T00:00:00.000Z",
      }),
    ).toEqual({
      label: "Brother iPhone",
      maxUses: 3,
      expiresAt: "2027-01-01T00:00:00.000Z",
    });
    expect(CreateInviteCodeInputSchema.parse({})).toEqual({});
    expect(CreateInviteCodeInputSchema.safeParse({ maxUses: 0 }).success).toBe(false);
    expect(
      CreateInviteCodeInputSchema.safeParse({ maxUses: MAX_INVITE_CODE_USES + 1 }).success,
    ).toBe(false);
    expect(CreateInviteCodeInputSchema.safeParse({ expiresAt: "not-a-date" }).success).toBe(false);

    const summary = {
      id: "inv-1",
      codePrefix: "HUM-ABCD",
      label: "Friends",
      createdByProfileId: "default",
      maxUses: 5,
      usedCount: 1,
      expiresAt: null,
      revokedAt: null,
      createdAt: "2026-12-23T12:00:00.000Z",
    };
    expect(InviteCodeSummarySchema.parse(summary)).toEqual(summary);

    // Must never leak codeHash or raw code fields.
    expect(InviteCodeSummarySchema.safeParse({ ...summary, codeHash: "sha256" }).success).toBe(
      false,
    );
    expect(InviteCodeSummarySchema.safeParse({ ...summary, code_hash: "sha256" }).success).toBe(
      false,
    );
    expect(InviteCodeSummarySchema.safeParse({ ...summary, code: "HUM-SECRET" }).success).toBe(
      false,
    );
  });

  it("validates AccountSessionSummarySchema and rejects tokenHash leakage", () => {
    const summary = {
      id: "sess-1",
      profileId: "default",
      deviceLabel: DEFAULT_SESSION_DEVICE_LABEL,
      createdAt: "2026-12-23T12:00:00.000Z",
      lastUsedAt: "2026-12-23T13:00:00.000Z",
      revokedAt: null,
    };
    expect(AccountSessionSummarySchema.parse(summary)).toEqual(summary);

    expect(
      AccountSessionSummarySchema.safeParse({ ...summary, tokenHash: "sha256-secret" }).success,
    ).toBe(false);
    expect(
      AccountSessionSummarySchema.safeParse({ ...summary, token_hash: "sha256-secret" }).success,
    ).toBe(false);
    expect(AccountSessionSummarySchema.safeParse({ ...summary, token: "raw-token" }).success).toBe(
      false,
    );
  });

  it("validates AuthUserSchema, projects cleanly via toAuthUser, and rejects secret fields", () => {
    const profile = {
      id: "default",
      username: "gavin",
      name: "Gavin",
      avatarColor: "indigo" as const,
      role: "admin" as const,
      hasPassword: true,
      hasPin: false,
      isDefault: true,
      disabledAt: null,
      createdAt: "2026-12-23T12:00:00.000Z",
      updatedAt: "2026-12-23T12:00:00.000Z",
    };

    const user = toAuthUser(profile);
    expect(user).toEqual({
      id: "default",
      username: "gavin",
      name: "Gavin",
      avatarColor: "indigo",
      role: "admin",
      hasPassword: true,
      isDefault: true,
      disabledAt: null,
      createdAt: "2026-12-23T12:00:00.000Z",
      updatedAt: "2026-12-23T12:00:00.000Z",
    });

    expect(AuthUserSchema.safeParse({ ...user, passwordHash: "scrypt$1" }).success).toBe(false);
    expect(AuthUserSchema.safeParse({ ...user, pinHash: "scrypt$2" }).success).toBe(false);
    expect(AuthUserSchema.safeParse({ ...user, tokenHash: "sha256$3" }).success).toBe(false);

    // Discriminated AccountAuthStatusSchema & AdminAccountSummarySchema
    expect(
      AccountAuthStatusSchema.parse({
        state: "needs_admin_setup",
        actor: null,
        effectiveProfile: null,
        isImpersonating: false,
      }),
    ).toEqual({
      state: "needs_admin_setup",
      actor: null,
      effectiveProfile: null,
      isImpersonating: false,
    });
    expect(
      AccountAuthStatusSchema.parse({
        state: "authenticated",
        actor: user,
        effectiveProfile: user,
        isImpersonating: false,
      }).state,
    ).toBe("authenticated");
    expect(
      AccountAuthStatusSchema.safeParse({
        state: "unauthenticated",
        actor: user,
        effectiveProfile: user,
        isImpersonating: false,
      }).success,
    ).toBe(false);

    const adminAccount = toAdminAccountSummary(profile, 2);
    expect(adminAccount.activeSessionCount).toBe(2);
    expect(
      AdminAccountSummarySchema.safeParse({ ...adminAccount, passwordHash: "leak" }).success,
    ).toBe(false);

    expect(
      SetupAdminInputSchema.parse({
        username: "Gavin",
        password: "super-secret-password",
      }).username,
    ).toBe("gavin");
    expect(
      RegisterAccountInputSchema.parse({
        inviteCode: "HUM-ABCD-EFGH-JKLM",
        username: "Alex_01",
        displayName: "Alex",
        password: "member-secret-password",
      }).username,
    ).toBe("alex_01");
    expect(
      LoginInputSchema.parse({
        username: "Gavin",
        password: "x",
        includeToken: true,
      }),
    ).toEqual({
      username: "gavin",
      password: "x",
      includeToken: true,
    });
    expect(
      ChangePasswordInputSchema.parse({
        currentPassword: "old",
        newPassword: "new-valid-password",
      }).newPassword,
    ).toBe("new-valid-password");
    expect(
      AdminResetPasswordInputSchema.parse({ newPassword: "reset-valid-password" }).newPassword,
    ).toBe("reset-valid-password");
    expect(AdminImpersonateInputSchema.parse({ profileId: "member-1" }).profileId).toBe("member-1");
    expect(
      CreateInviteCodeResponseSchema.parse({
        inviteCode: {
          id: "inv-1",
          codePrefix: "HUM-ABCD",
          label: "Friend",
          createdByProfileId: "default",
          maxUses: 1,
          usedCount: 0,
          expiresAt: null,
          revokedAt: null,
          createdAt: "2026-12-23T12:00:00.000Z",
        },
        code: "HUM-ABCD-EFGH-JKLM",
      }).code,
    ).toBe("HUM-ABCD-EFGH-JKLM");
    expect(
      AuthSessionResponseSchema.parse({
        state: "authenticated",
        actor: user,
        effectiveProfile: user,
        isImpersonating: false,
        profile: user,
        session: {
          id: "sess-1",
          profileId: "default",
          deviceLabel: "Desktop",
          createdAt: "2026-12-23T12:00:00.000Z",
          lastUsedAt: "2026-12-23T12:00:00.000Z",
          revokedAt: null,
        },
      }).token,
    ).toBeUndefined();
  });
});
