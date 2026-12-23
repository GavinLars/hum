import type { HumDatabase } from "@hum/db";
import {
  type AccountAuthStatus,
  type AdminAccountSummary,
  AdminImpersonateInputSchema,
  AdminResetPasswordInputSchema,
  CreateInviteCodeInputSchema,
  type Profile,
  toAdminAccountSummary,
  toAuthUser,
} from "@hum/domain";
import { Hono } from "hono";
import {
  type AccountAuthService,
  getAuthContext,
  requireAdminMiddleware,
} from "../account-auth.js";
import { generateInviteCode, hashPassword } from "../account-crypto.js";
import { ApiError } from "../errors.js";
import { IdParamSchema, parseJsonBody, parseOptionalJsonBody, parseValue } from "../schemas.js";

export interface AdminAccountRoutesDeps {
  readonly db: HumDatabase;
  readonly auth: AccountAuthService;
}

function countActiveAdminsExcluding(db: HumDatabase, excludedProfileId: string): number {
  return db.profiles
    .list()
    .filter(
      (profile) =>
        profile.id !== excludedProfileId && profile.role === "admin" && profile.disabledAt === null,
    ).length;
}

function toSafeAccount(db: HumDatabase, profile: Profile): AdminAccountSummary {
  const activeSessionCount = db.accounts.listActiveSessionsForProfile(profile.id).length;
  return toAdminAccountSummary(profile, activeSessionCount);
}

export function createAdminAccountRoutes({ db, auth }: AdminAccountRoutesDeps): Hono {
  const routes = new Hono();
  const requireAdmin = requireAdminMiddleware();

  routes.use("/admin/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Cookie, Authorization");
    await next();
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Cookie, Authorization");
  });
  routes.use("/admin/*", requireAdmin);

  routes.get("/admin/accounts", (c) => {
    const items = db.profiles.list().map((profile) => toSafeAccount(db, profile));
    return c.json({ items });
  });

  routes.post("/admin/invites", async (c) => {
    const { actor } = getAuthContext(c);
    const body = await parseOptionalJsonBody(c, CreateInviteCodeInputSchema, {});
    if (body.expiresAt !== undefined && body.expiresAt !== null) {
      const expiresAtMs = Date.parse(body.expiresAt);
      if (Number.isNaN(expiresAtMs) || expiresAtMs <= auth.nowMs()) {
        throw new ApiError(400, "VALIDATION_ERROR", "InviteCode expiresAt must be in the future");
      }
    }

    const generated = generateInviteCode();
    const inviteCode = db.accounts.createInviteCode({
      codeHash: generated.codeHash,
      codePrefix: generated.codePrefix,
      label: body.label,
      createdByProfileId: actor.id,
      maxUses: body.maxUses,
      expiresAt: body.expiresAt,
      now: new Date(auth.nowMs()),
    });

    return c.json({ inviteCode, code: generated.code }, 201);
  });

  routes.get("/admin/invites", (c) => {
    const items = db.accounts.listInviteCodes();
    return c.json({ items });
  });

  routes.delete("/admin/invites/:id", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid InviteCode id");
    const inviteCode = db.accounts.revokeInviteCode(id, new Date(auth.nowMs()));
    if (!inviteCode) {
      throw new ApiError(404, "NOT_FOUND", `InviteCode "${id}" not found`);
    }
    return c.json({ inviteCode });
  });

  routes.post("/admin/accounts/:id/reset-password", async (c) => {
    const { actor, session } = getAuthContext(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Profile id");
    const existing = db.profiles.getById(id);
    if (!existing) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${id}" not found`);
    }

    const body = await parseJsonBody(c, AdminResetPasswordInputSchema);
    const passwordHash = await hashPassword(body.newPassword);
    const updated = db.accounts.setProfileCredentials(id, {
      passwordHash,
      revokeAllSessions: true,
      keepSessionId: id === actor.id ? session.id : undefined,
      now: new Date(auth.nowMs()),
    });
    if (!updated) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${id}" not found`);
    }

    return c.json({ account: toSafeAccount(db, updated) });
  });

  routes.post("/admin/accounts/:id/disable", (c) => {
    const { actor, effectiveProfile } = getAuthContext(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Profile id");
    const existing = db.profiles.getById(id);
    if (!existing) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${id}" not found`);
    }
    if (existing.id === actor.id) {
      throw new ApiError(409, "CONFLICT", "Cannot disable your own admin account");
    }
    if (existing.role === "admin" && countActiveAdminsExcluding(db, existing.id) === 0) {
      throw new ApiError(409, "CONFLICT", "Cannot disable the last active admin account");
    }

    const updated = db.accounts.setProfileDisabled(id, true, new Date(auth.nowMs()));
    if (!updated) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${id}" not found`);
    }
    if (effectiveProfile.id === id) {
      auth.clearImpersonationCookie(c);
    }
    return c.json({ account: toSafeAccount(db, updated) });
  });

  routes.post("/admin/accounts/:id/enable", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Profile id");
    const existing = db.profiles.getById(id);
    if (!existing) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${id}" not found`);
    }

    const updated = db.accounts.setProfileDisabled(id, false, new Date(auth.nowMs()));
    if (!updated) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${id}" not found`);
    }
    return c.json({ account: toSafeAccount(db, updated) });
  });

  routes.post("/admin/accounts/:id/revoke-sessions", (c) => {
    const { actor, session } = getAuthContext(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Profile id");
    const existing = db.profiles.getById(id);
    if (!existing) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${id}" not found`);
    }

    const revokedCount = db.accounts.revokeAllSessionsForProfile(id, {
      excludeSessionId: id === actor.id ? session.id : undefined,
      now: new Date(auth.nowMs()),
    });
    return c.json({
      revokedCount,
      account: toSafeAccount(db, existing),
    });
  });

  routes.delete("/admin/accounts/:id", (c) => {
    const { actor, effectiveProfile } = getAuthContext(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Profile id");
    const existing = db.profiles.getById(id);
    if (!existing) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${id}" not found`);
    }
    if (existing.id === actor.id) {
      throw new ApiError(409, "CONFLICT", "Cannot delete your own account");
    }
    if (existing.role === "admin" && countActiveAdminsExcluding(db, existing.id) === 0) {
      throw new ApiError(409, "CONFLICT", "Cannot delete the last active admin account");
    }

    const deleted = db.profiles.delete(id);
    if (!deleted) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${id}" not found`);
    }
    if (effectiveProfile.id === id) {
      auth.clearImpersonationCookie(c);
    }
    return c.body(null, 204);
  });

  routes.post("/admin/impersonate", async (c) => {
    const { actor, session } = getAuthContext(c);
    const body = await parseJsonBody(c, AdminImpersonateInputSchema);
    const target = db.profiles.getById(body.profileId);
    if (!target) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${body.profileId}" not found`);
    }
    if (target.disabledAt !== null) {
      throw new ApiError(
        409,
        "ACCOUNT_DISABLED",
        `Cannot impersonate disabled Profile "${target.id}"`,
      );
    }

    if (target.id === actor.id) {
      auth.clearImpersonationCookie(c);
      const status: AccountAuthStatus = {
        state: "authenticated",
        actor: toAuthUser(actor),
        effectiveProfile: toAuthUser(actor),
        isImpersonating: false,
      };
      return c.json(status);
    }

    auth.issueImpersonationCookie(c, actor.id, session.id, target.id);
    const status: AccountAuthStatus = {
      state: "authenticated",
      actor: toAuthUser(actor),
      effectiveProfile: toAuthUser(target),
      isImpersonating: true,
    };
    return c.json(status);
  });

  routes.post("/admin/impersonate/stop", (c) => {
    const { actor } = getAuthContext(c);
    auth.clearImpersonationCookie(c);
    const status: AccountAuthStatus = {
      state: "authenticated",
      actor: toAuthUser(actor),
      effectiveProfile: toAuthUser(actor),
      isImpersonating: false,
    };
    return c.json(status);
  });

  return routes;
}
