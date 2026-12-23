import { type HumDatabase, HumDatabaseError } from "@hum/db";
import {
  type AccountAuthStatus,
  type AuthSessionResponse,
  ChangePasswordInputSchema,
  DEFAULT_PROFILE_ID,
  LoginInputSchema,
  type Profile,
  RegisterAccountInputSchema,
  SetupAdminInputSchema,
  toAuthUser,
} from "@hum/domain";
import { type Context, Hono } from "hono";
import { getCookie } from "hono/cookie";
import { type AccountAuthService, IMPERSONATE_COOKIE_NAME } from "../account-auth.js";
import {
  generateSessionToken,
  hashPassword,
  hashSecretToken,
  normalizeInviteCode,
  verifyDummyPassword,
  verifyPassword,
} from "../account-crypto.js";
import { ApiError } from "../errors.js";
import type { RateLimitStatus } from "../rate-limit.js";
import { parseJsonBody } from "../schemas.js";

export interface AuthRoutesDeps {
  readonly db: HumDatabase;
  readonly auth: AccountAuthService;
  readonly serverVersion: string;
}

function assertRateLimitAllowed(c: Context, status: RateLimitStatus, message: string): void {
  if (!status.allowed) {
    c.header("Retry-After", String(status.retryAfterSeconds));
    c.header("Cache-Control", "no-store");
    throw new ApiError(
      429,
      "RATE_LIMITED",
      `${message} Try again in ${status.retryAfterSeconds}s.`,
    );
  }
}

function resolveDefaultAdminProfile(db: HumDatabase): Profile {
  const byDefaultId = db.profiles.getById(DEFAULT_PROFILE_ID);
  if (byDefaultId && byDefaultId.role === "admin") {
    return byDefaultId;
  }
  const existingAdmin = db.profiles.list().find((profile) => profile.role === "admin");
  if (existingAdmin) {
    return existingAdmin;
  }
  return db.profiles.getDefault();
}

function buildAuthStatusResponse(
  db: HumDatabase,
  auth: AccountAuthService,
  c: Context,
): AccountAuthStatus {
  if (!db.accounts.hasAnyAdminWithPassword()) {
    return {
      state: "needs_admin_setup",
      actor: null,
      effectiveProfile: null,
      isImpersonating: false,
    };
  }
  const authCtx = auth.resolveRequestAuth(c);
  if (!authCtx) {
    return {
      state: "unauthenticated",
      actor: null,
      effectiveProfile: null,
      isImpersonating: false,
    };
  }
  return {
    state: "authenticated",
    actor: toAuthUser(authCtx.actor),
    effectiveProfile: toAuthUser(authCtx.effectiveProfile),
    isImpersonating: authCtx.isImpersonating,
  };
}

function createPersistentSessionResponse(
  db: HumDatabase,
  auth: AccountAuthService,
  c: Context,
  profile: Profile,
  options: {
    readonly deviceLabel?: string | undefined;
    readonly includeToken?: boolean | undefined;
  },
): AuthSessionResponse {
  const rawToken = generateSessionToken();
  const tokenHash = hashSecretToken(rawToken);
  const deviceLabel = auth.deriveDeviceLabel(c, options.deviceLabel);
  const session = db.accounts.createSession({
    profileId: profile.id,
    tokenHash,
    deviceLabel,
    now: new Date(auth.nowMs()),
  });

  auth.issueSessionCookie(c, rawToken);
  if (getCookie(c, IMPERSONATE_COOKIE_NAME) !== undefined) {
    auth.clearImpersonationCookie(c);
  }

  const authUser = toAuthUser(profile);
  const payload: AuthSessionResponse = {
    state: "authenticated",
    actor: authUser,
    effectiveProfile: authUser,
    isImpersonating: false,
    profile: authUser,
    session,
    ...(options.includeToken === true ? { token: rawToken } : {}),
  };
  return payload;
}

export function createAuthRoutes({ db, auth, serverVersion }: AuthRoutesDeps): Hono {
  const routes = new Hono();

  routes.use("/auth/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Cookie, Authorization");
    await next();
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Cookie, Authorization");
  });

  routes.get("/health", (c) => {
    return c.json({
      status: "ok",
      version: serverVersion,
      authEnabled: auth.enabled,
    });
  });

  const handleAuthStatus = (c: Context): Response => {
    c.header("Cache-Control", "no-store");
    return c.json(buildAuthStatusResponse(db, auth, c));
  };

  routes.get("/auth/status", handleAuthStatus);
  routes.get("/auth/me", handleAuthStatus);

  routes.post("/auth/setup-admin", async (c) => {
    assertRateLimitAllowed(c, auth.checkSetupAdminRateLimit(c), "Too many admin setup attempts.");

    if (db.accounts.hasAnyAdminWithPassword()) {
      auth.recordSetupAdminAttempt(c);
      throw new ApiError(409, "CONFLICT", "Admin account is already configured");
    }

    let body: {
      readonly username: string;
      readonly displayName?: string | undefined;
      readonly password: string;
      readonly deviceLabel?: string | undefined;
      readonly includeToken?: boolean | undefined;
    };
    try {
      body = await parseJsonBody(c, SetupAdminInputSchema);
    } catch (err) {
      auth.recordSetupAdminAttempt(c);
      throw err;
    }

    // Re-check after awaiting request body and password hashing to prevent race conditions.
    if (db.accounts.hasAnyAdminWithPassword()) {
      auth.recordSetupAdminAttempt(c);
      throw new ApiError(409, "CONFLICT", "Admin account is already configured");
    }

    const passwordHash = await hashPassword(body.password);
    if (db.accounts.hasAnyAdminWithPassword()) {
      auth.recordSetupAdminAttempt(c);
      throw new ApiError(409, "CONFLICT", "Admin account is already configured");
    }

    const targetAdmin = resolveDefaultAdminProfile(db);
    let updatedAdmin = db.accounts.setProfileCredentials(targetAdmin.id, {
      username: body.username,
      passwordHash,
      role: "admin",
      now: new Date(auth.nowMs()),
    });
    if (!updatedAdmin) {
      throw new ApiError(404, "NOT_FOUND", "Default admin Profile not found");
    }
    if (body.displayName !== undefined && body.displayName !== updatedAdmin.name) {
      updatedAdmin =
        db.profiles.update(updatedAdmin.id, { name: body.displayName }) ?? updatedAdmin;
    }

    const payload = createPersistentSessionResponse(db, auth, c, updatedAdmin, {
      deviceLabel: body.deviceLabel,
      includeToken: body.includeToken,
    });
    return c.json(payload, 201);
  });

  routes.post("/auth/register", async (c) => {
    assertRateLimitAllowed(c, auth.checkRegisterRateLimit(c), "Too many registration attempts.");

    let body: {
      readonly inviteCode: string;
      readonly username: string;
      readonly displayName: string;
      readonly password: string;
      readonly avatarColor?: Profile["avatarColor"] | undefined;
      readonly deviceLabel?: string | undefined;
      readonly includeToken?: boolean | undefined;
    };
    try {
      body = await parseJsonBody(c, RegisterAccountInputSchema);
    } catch (err) {
      auth.recordRegisterFailure(c);
      throw err;
    }

    const normalizedCode = normalizeInviteCode(body.inviteCode);
    const codeHash = hashSecretToken(normalizedCode);
    const passwordHash = await hashPassword(body.password);

    let createdProfile: Profile;
    try {
      const result = db.accounts.consumeInviteCodeAndCreateAccount({
        codeHash,
        username: body.username,
        name: body.displayName,
        passwordHash,
        avatarColor: body.avatarColor,
        now: new Date(auth.nowMs()),
      });
      createdProfile = result.profile;
    } catch (err) {
      auth.recordRegisterFailure(c);
      if (
        err instanceof HumDatabaseError &&
        (err.code === "NOT_FOUND" || /^Invite code/i.test(err.message))
      ) {
        throw new ApiError(403, "INVALID_INVITE_CODE", err.message, { cause: err });
      }
      throw err;
    }

    const payload = createPersistentSessionResponse(db, auth, c, createdProfile, {
      deviceLabel: body.deviceLabel,
      includeToken: body.includeToken,
    });
    return c.json(payload, 201);
  });

  routes.post("/auth/login", async (c) => {
    assertRateLimitAllowed(c, auth.checkLoginRateLimit(c), "Too many login attempts.");

    let body: {
      readonly username: string;
      readonly password: string;
      readonly deviceLabel?: string | undefined;
      readonly includeToken?: boolean | undefined;
    };
    try {
      body = await parseJsonBody(c, LoginInputSchema);
    } catch (err) {
      auth.recordLoginFailure(c);
      throw err;
    }

    assertRateLimitAllowed(
      c,
      auth.checkLoginRateLimit(c, body.username),
      "Too many login attempts.",
    );

    const record = db.accounts.getProfileAuthByUsername(body.username);
    if (!record || !record.passwordHash) {
      await verifyDummyPassword(body.password);
      auth.recordLoginFailure(c, body.username);
      throw new ApiError(401, "INVALID_CREDENTIALS", "Invalid username or password");
    }

    const passwordValid = await verifyPassword(body.password, record.passwordHash);
    if (!passwordValid) {
      auth.recordLoginFailure(c, body.username);
      throw new ApiError(401, "INVALID_CREDENTIALS", "Invalid username or password");
    }

    if (record.profile.disabledAt !== null) {
      auth.recordLoginFailure(c, body.username);
      throw new ApiError(403, "ACCOUNT_DISABLED", "This account has been disabled");
    }

    auth.clearLoginUsernameRateLimit(body.username);

    const payload = createPersistentSessionResponse(db, auth, c, record.profile, {
      deviceLabel: body.deviceLabel,
      includeToken: body.includeToken,
    });
    return c.json(payload);
  });

  routes.post("/auth/logout", (c) => {
    auth.revokeRequestSession(c);

    const status: AccountAuthStatus = {
      state: db.accounts.hasAnyAdminWithPassword() ? "unauthenticated" : "needs_admin_setup",
      actor: null,
      effectiveProfile: null,
      isImpersonating: false,
    };
    return c.json(status);
  });

  routes.post("/auth/change-password", async (c) => {
    const authCtx = auth.resolveRequestAuth(c);
    if (!authCtx) {
      throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
    }

    assertRateLimitAllowed(
      c,
      auth.checkChangePasswordRateLimit(authCtx.actor.id),
      "Too many password change attempts.",
    );

    const body = await parseJsonBody(c, ChangePasswordInputSchema);
    const authRecord = db.accounts.getProfileAuthById(authCtx.actor.id);
    if (!authRecord || !authRecord.passwordHash) {
      auth.recordChangePasswordFailure(authCtx.actor.id);
      throw new ApiError(401, "INVALID_CREDENTIALS", "Current password is incorrect");
    }

    const validCurrent = await verifyPassword(body.currentPassword, authRecord.passwordHash);
    if (!validCurrent) {
      auth.recordChangePasswordFailure(authCtx.actor.id);
      throw new ApiError(401, "INVALID_CREDENTIALS", "Current password is incorrect");
    }
    auth.clearChangePasswordRateLimit(authCtx.actor.id);

    const newPasswordHash = await hashPassword(body.newPassword);
    const updated = db.accounts.setProfileCredentials(authCtx.actor.id, {
      passwordHash: newPasswordHash,
      revokeAllSessions: true,
      keepSessionId: authCtx.session.id,
      now: new Date(auth.nowMs()),
    });
    if (!updated) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${authCtx.actor.id}" not found`);
    }

    return c.json({
      updated: true,
      profile: toAuthUser(updated),
    });
  });

  return routes;
}
