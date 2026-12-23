import { createHmac, randomBytes } from "node:crypto";
import type { HumDatabase } from "@hum/db";
import {
  type AccountSessionSummary,
  DEFAULT_SESSION_DEVICE_LABEL,
  MAX_SESSION_DEVICE_LABEL_LENGTH,
  type Profile,
} from "@hum/domain";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { constantTimeEquals, hashSecretToken, sha256Buffer } from "./account-crypto.js";
import { ApiError } from "./errors.js";
import {
  type RateLimitStatus,
  createSlidingWindowRateLimiter,
  resolveClientRateLimitKey,
} from "./rate-limit.js";

export const SESSION_COOKIE_NAME = "hum_session";
export const IMPERSONATE_COOKIE_NAME = "hum_impersonate_profile";
export const IMPERSONATE_HEADER_NAME = "x-hum-impersonate-profile";
export const SESSION_COOKIE_MAX_AGE_SECONDS = 34_560_000; // ~400 days (rolling)
export const IMPERSONATE_COOKIE_MAX_AGE_SECONDS = 12 * 60 * 60; // 12 hours
export const DEFAULT_LAST_USED_THROTTLE_MS = 60 * 60 * 1000; // 1 hour

const IMPERSONATE_COOKIE_VERSION = "v2";
const ACCOUNT_COOKIE_SECRET_SETTING_KEY = "account_cookie_secret";
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const DEFAULT_LOGIN_MAX_ATTEMPTS = 5;
const DEFAULT_LOGIN_IP_MAX_ATTEMPTS = 15;
const DEFAULT_LOGIN_GLOBAL_MAX_ATTEMPTS = 60;
const DEFAULT_REGISTER_MAX_ATTEMPTS = 5;
const DEFAULT_SETUP_ADMIN_MAX_ATTEMPTS = 5;

export interface AccountAuthConfig {
  readonly db: HumDatabase;
  readonly sessionSecret?: string | undefined;
  readonly secureCookies?: boolean | undefined;
  readonly now?: (() => number) | undefined;
  readonly lastUsedThrottleMs?: number | undefined;
  readonly rateLimitWindowMs?: number | undefined;
  readonly loginMaxAttempts?: number | undefined;
  readonly loginGlobalMaxAttempts?: number | undefined;
  readonly registerMaxAttempts?: number | undefined;
  readonly setupAdminMaxAttempts?: number | undefined;
}

export interface RequestAuthContext {
  readonly actor: Profile;
  readonly effectiveProfile: Profile;
  readonly session: AccountSessionSummary;
  readonly isImpersonating: boolean;
  readonly transport: "cookie" | "bearer";
}

export interface AccountAuthService {
  readonly enabled: true;
  nowMs(): number;
  deriveDeviceLabel(c: Context, explicit?: string): string;
  issueSessionCookie(c: Context, rawToken: string): void;
  clearSessionCookies(c: Context): void;
  issueImpersonationCookie(
    c: Context,
    actorProfileId: string,
    sessionId: string,
    targetProfileId: string,
  ): void;
  clearImpersonationCookie(c: Context): void;
  revokeRequestSession(c: Context): boolean;
  resolveRequestAuth(c: Context): RequestAuthContext | null;
  requireAuthMiddleware(): MiddlewareHandler;
  checkLoginRateLimit(c: Context, username?: string): RateLimitStatus;
  recordLoginFailure(c: Context, username?: string): void;
  clearLoginUsernameRateLimit(username: string): void;
  checkChangePasswordRateLimit(profileId: string): RateLimitStatus;
  recordChangePasswordFailure(profileId: string): void;
  clearChangePasswordRateLimit(profileId: string): void;
  checkRegisterRateLimit(c: Context): RateLimitStatus;
  recordRegisterFailure(c: Context): void;
  checkSetupAdminRateLimit(c: Context): RateLimitStatus;
  recordSetupAdminAttempt(c: Context): void;
}

const authContextByRequest = new WeakMap<Request, RequestAuthContext>();

export function isSecureRequest(c: Context, forceSecure: boolean): boolean {
  if (forceSecure) {
    return true;
  }
  const forwardedProto = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwardedProto === "https") {
    return true;
  }
  return c.req.url.startsWith("https://");
}

/**
 * Returns the authenticated request context attached by `AccountAuthService.requireAuthMiddleware()`.
 * Fails closed with `401 UNAUTHORIZED` when missing.
 */
export function getAuthContext(c: Context): RequestAuthContext {
  const ctx = authContextByRequest.get(c.req.raw);
  if (!ctx) {
    throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  }
  return ctx;
}

/**
 * Returns the authenticated actor Profile (the real signed-in user, unaffected by impersonation).
 */
export function getActorProfile(c: Context): Profile {
  return getAuthContext(c).actor;
}

/**
 * Returns the effective Profile ID for personal/profile-scoped endpoints
 * (either `actor.id` or the impersonated target Profile ID when an `'admin'` is impersonating).
 */
export function getEffectiveProfileId(c: Context): string {
  return getAuthContext(c).effectiveProfile.id;
}

/**
 * Fail-closed RBAC middleware checking `actor.role === "admin"` (never `effectiveProfile.role`).
 */
export function requireAdminMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    const authCtx = getAuthContext(c);
    if (authCtx.actor.role !== "admin") {
      throw new ApiError(403, "FORBIDDEN", "Admin privileges required");
    }
    await next();
  };
}

function parseBearerToken(authHeader: string | undefined): {
  readonly present: boolean;
  readonly token: string | null;
} {
  if (authHeader === undefined) {
    return { present: false, token: null };
  }
  const trimmed = authHeader.trim();
  if (trimmed.length === 0) {
    return { present: true, token: null };
  }
  const match = /^Bearer\s+(\S+)$/i.exec(trimmed);
  if (!match?.[1]) {
    return { present: true, token: null };
  }
  return { present: true, token: match[1] };
}

function encodeTokenSegment(value: string): string {
  return Buffer.from(value, "utf8").toString("base64url");
}

function decodeTokenSegment(encoded: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) {
    return null;
  }
  const decoded = Buffer.from(encoded, "base64url").toString("utf8");
  if (decoded.length === 0 || decoded.length > 200) {
    return null;
  }
  return decoded;
}

function parseUnverifiedImpersonationToken(token: string | undefined): {
  readonly encodedActorId: string;
  readonly encodedSessionId: string;
  readonly encodedTargetId: string;
  readonly actorId: string;
  readonly sessionId: string;
  readonly targetId: string;
  readonly providedSig: string;
} | null {
  if (!token) {
    return null;
  }
  const parts = token.split(".");
  if (parts.length !== 5) {
    return null;
  }
  const [version, encodedActorId, encodedSessionId, encodedTargetId, providedSig] = parts;
  if (
    version !== IMPERSONATE_COOKIE_VERSION ||
    !encodedActorId ||
    !encodedSessionId ||
    !encodedTargetId ||
    !providedSig
  ) {
    return null;
  }
  const actorId = decodeTokenSegment(encodedActorId);
  const sessionId = decodeTokenSegment(encodedSessionId);
  const targetId = decodeTokenSegment(encodedTargetId);
  if (!actorId || !sessionId || !targetId) {
    return null;
  }
  return {
    encodedActorId,
    encodedSessionId,
    encodedTargetId,
    actorId,
    sessionId,
    targetId,
    providedSig,
  };
}

export function createAccountAuthService(config: AccountAuthConfig): AccountAuthService {
  const { db } = config;
  const forceSecure = config.secureCookies ?? false;
  const now = config.now ?? Date.now;
  const lastUsedThrottleMs = config.lastUsedThrottleMs ?? DEFAULT_LAST_USED_THROTTLE_MS;
  const rateLimitWindowMs = config.rateLimitWindowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS;
  const loginMaxAttempts = config.loginMaxAttempts ?? DEFAULT_LOGIN_MAX_ATTEMPTS;
  const registerMaxAttempts = config.registerMaxAttempts ?? DEFAULT_REGISTER_MAX_ATTEMPTS;
  const setupAdminMaxAttempts = config.setupAdminMaxAttempts ?? DEFAULT_SETUP_ADMIN_MAX_ATTEMPTS;

  const loginUserLimiter = createSlidingWindowRateLimiter({
    maxAttempts: loginMaxAttempts,
    windowMs: rateLimitWindowMs,
    now,
  });
  const loginIpLimiter = createSlidingWindowRateLimiter({
    maxAttempts: Math.max(loginMaxAttempts, DEFAULT_LOGIN_IP_MAX_ATTEMPTS),
    windowMs: rateLimitWindowMs,
    now,
  });
  const loginGlobalLimiter = createSlidingWindowRateLimiter({
    maxAttempts:
      config.loginGlobalMaxAttempts ??
      Math.max(loginMaxAttempts * 10, DEFAULT_LOGIN_GLOBAL_MAX_ATTEMPTS),
    windowMs: rateLimitWindowMs,
    now,
  });
  const registerLimiter = createSlidingWindowRateLimiter({
    maxAttempts: registerMaxAttempts,
    windowMs: rateLimitWindowMs,
    now,
  });
  const registerGlobalLimiter = createSlidingWindowRateLimiter({
    maxAttempts: Math.max(registerMaxAttempts * 4, 20),
    windowMs: rateLimitWindowMs,
    now,
  });
  const setupAdminLimiter = createSlidingWindowRateLimiter({
    maxAttempts: setupAdminMaxAttempts,
    windowMs: rateLimitWindowMs,
    now,
  });
  const setupAdminGlobalLimiter = createSlidingWindowRateLimiter({
    maxAttempts: Math.max(setupAdminMaxAttempts * 2, 10),
    windowMs: rateLimitWindowMs,
    now,
  });
  const changePasswordLimiter = createSlidingWindowRateLimiter({
    maxAttempts: loginMaxAttempts,
    windowMs: rateLimitWindowMs,
    now,
  });

  let cachedSigningKey: Buffer | null = config.sessionSecret
    ? sha256Buffer(config.sessionSecret)
    : null;

  function getSigningKey(): Buffer {
    if (cachedSigningKey) {
      return cachedSigningKey;
    }
    const persisted = db.settings.get(ACCOUNT_COOKIE_SECRET_SETTING_KEY);
    if (persisted && persisted.length >= 32) {
      cachedSigningKey = sha256Buffer(persisted);
      return cachedSigningKey;
    }
    const generated = randomBytes(32).toString("hex");
    db.settings.set(ACCOUNT_COOKIE_SECRET_SETTING_KEY, generated);
    cachedSigningKey = sha256Buffer(generated);
    return cachedSigningKey;
  }

  function signImpersonation(
    actorProfileId: string,
    sessionId: string,
    targetProfileId: string,
  ): string {
    const payload = `${IMPERSONATE_COOKIE_VERSION}.${encodeTokenSegment(actorProfileId)}.${encodeTokenSegment(sessionId)}.${encodeTokenSegment(targetProfileId)}`;
    const signature = createHmac("sha256", getSigningKey())
      .update(payload, "utf8")
      .digest("base64url");
    return `${payload}.${signature}`;
  }

  function verifyImpersonationCookie(
    rawCookie: string | undefined,
    expectedActorId: string,
    expectedSessionId: string,
  ): Profile | null {
    const parsed = parseUnverifiedImpersonationToken(rawCookie);
    if (!parsed || parsed.actorId !== expectedActorId || parsed.sessionId !== expectedSessionId) {
      return null;
    }
    const payload = `${IMPERSONATE_COOKIE_VERSION}.${parsed.encodedActorId}.${parsed.encodedSessionId}.${parsed.encodedTargetId}`;
    const expectedSig = createHmac("sha256", getSigningKey())
      .update(payload, "utf8")
      .digest("base64url");
    if (
      !constantTimeEquals(Buffer.from(parsed.providedSig, "utf8"), Buffer.from(expectedSig, "utf8"))
    ) {
      return null;
    }
    const target = db.profiles.getById(parsed.targetId);
    if (!target || target.disabledAt !== null) {
      return null;
    }
    return target;
  }

  function issueSessionCookie(c: Context, rawToken: string): void {
    setCookie(c, SESSION_COOKIE_NAME, rawToken, {
      httpOnly: true,
      sameSite: "Lax",
      secure: isSecureRequest(c, forceSecure),
      path: "/",
      maxAge: SESSION_COOKIE_MAX_AGE_SECONDS,
    });
  }

  function clearImpersonationCookie(c: Context): void {
    deleteCookie(c, IMPERSONATE_COOKIE_NAME, {
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
      secure: isSecureRequest(c, forceSecure),
    });
  }

  function clearSessionCookies(c: Context): void {
    const secure = isSecureRequest(c, forceSecure);
    deleteCookie(c, SESSION_COOKIE_NAME, {
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
      secure,
    });
    deleteCookie(c, IMPERSONATE_COOKIE_NAME, {
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
      secure,
    });
    deleteCookie(c, "hum_profile_id", {
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
      secure,
    });
  }

  function issueImpersonationCookie(
    c: Context,
    actorProfileId: string,
    sessionId: string,
    targetProfileId: string,
  ): void {
    const signed = signImpersonation(actorProfileId, sessionId, targetProfileId);
    setCookie(c, IMPERSONATE_COOKIE_NAME, signed, {
      httpOnly: true,
      sameSite: "Lax",
      secure: isSecureRequest(c, forceSecure),
      path: "/",
      maxAge: IMPERSONATE_COOKIE_MAX_AGE_SECONDS,
    });
  }

  function deriveDeviceLabel(c: Context, explicit?: string): string {
    const trimmedExplicit = explicit?.trim() ?? "";
    if (trimmedExplicit.length > 0) {
      return trimmedExplicit.slice(0, MAX_SESSION_DEVICE_LABEL_LENGTH);
    }
    const ua = c.req.header("user-agent")?.trim() ?? "";
    if (ua.length > 0) {
      return ua.slice(0, MAX_SESSION_DEVICE_LABEL_LENGTH);
    }
    return DEFAULT_SESSION_DEVICE_LABEL;
  }

  function revokeRequestSession(c: Context): boolean {
    const bearer = parseBearerToken(c.req.header("authorization"));
    const cookieToken = getCookie(c, SESSION_COOKIE_NAME)?.trim() ?? null;
    const candidateTokens = new Set<string>();
    if (bearer.present && bearer.token && bearer.token.length > 0) {
      candidateTokens.add(bearer.token);
    }
    if (cookieToken && cookieToken.length > 0) {
      candidateTokens.add(cookieToken);
    }
    let revoked = false;
    const nowDate = new Date(now());
    for (const rawToken of candidateTokens) {
      const lookup = db.accounts.findActiveSessionByTokenHash(hashSecretToken(rawToken));
      if (lookup && db.accounts.revokeSessionById(lookup.session.id, { now: nowDate })) {
        revoked = true;
      }
    }
    clearSessionCookies(c);
    return revoked;
  }

  function resolveRequestAuth(c: Context): RequestAuthContext | null {
    const existing = authContextByRequest.get(c.req.raw);
    if (existing) {
      return existing;
    }

    const bearer = parseBearerToken(c.req.header("authorization"));
    let rawToken: string | null = null;
    let transport: "cookie" | "bearer" | null = null;

    if (bearer.present) {
      // Explicit Authorization header never silently falls back to cookie auth.
      if (!bearer.token) {
        return null;
      }
      rawToken = bearer.token;
      transport = "bearer";
    } else {
      const cookieToken = getCookie(c, SESSION_COOKIE_NAME)?.trim() ?? "";
      if (cookieToken.length > 0) {
        rawToken = cookieToken;
        transport = "cookie";
      }
    }

    if (!rawToken || !transport) {
      return null;
    }

    const tokenHash = hashSecretToken(rawToken);
    const lookup = db.accounts.findActiveSessionByTokenHash(tokenHash);
    if (!lookup) {
      if (transport === "cookie") {
        clearSessionCookies(c);
      }
      return null;
    }

    const currentMs = now();
    const lastUsedMs = Date.parse(lookup.session.lastUsedAt);
    const shouldRefreshActivity =
      Number.isNaN(lastUsedMs) || currentMs - lastUsedMs >= lastUsedThrottleMs;
    let activeSession = lookup.session;
    if (shouldRefreshActivity) {
      const nowDate = new Date(currentMs);
      db.accounts.touchSessionLastUsed(lookup.session.id, nowDate);
      activeSession = { ...lookup.session, lastUsedAt: nowDate.toISOString() };
      if (transport === "cookie") {
        issueSessionCookie(c, rawToken);
      }
    }

    const actor = lookup.profile;
    let effectiveProfile = actor;
    let isImpersonating = false;

    const rawImpersonateHeader = c.req.header(IMPERSONATE_HEADER_NAME)?.trim() ?? "";
    const rawImpersonateCookie = getCookie(c, IMPERSONATE_COOKIE_NAME);

    if (actor.role !== "admin") {
      if (rawImpersonateHeader.length > 0) {
        throw new ApiError(
          403,
          "FORBIDDEN",
          "Admin privileges required to impersonate another Profile",
        );
      }
      if (rawImpersonateCookie !== undefined) {
        clearImpersonationCookie(c);
      }
    } else if (rawImpersonateHeader.length > 0) {
      const target = db.profiles.getById(rawImpersonateHeader);
      if (!target) {
        throw new ApiError(
          404,
          "NOT_FOUND",
          `Impersonation target Profile "${rawImpersonateHeader}" not found`,
        );
      }
      if (target.disabledAt !== null) {
        throw new ApiError(
          409,
          "ACCOUNT_DISABLED",
          `Cannot impersonate disabled Profile "${target.id}"`,
        );
      }
      if (target.id !== actor.id) {
        effectiveProfile = target;
        isImpersonating = true;
      }
    } else if (rawImpersonateCookie !== undefined) {
      const target = verifyImpersonationCookie(rawImpersonateCookie, actor.id, activeSession.id);
      if (!target) {
        clearImpersonationCookie(c);
      } else if (target.id !== actor.id) {
        effectiveProfile = target;
        isImpersonating = true;
      } else {
        clearImpersonationCookie(c);
      }
    }

    const context: RequestAuthContext = {
      actor,
      effectiveProfile,
      session: activeSession,
      isImpersonating,
      transport,
    };
    authContextByRequest.set(c.req.raw, context);
    return context;
  }

  return {
    enabled: true,

    nowMs(): number {
      return now();
    },

    deriveDeviceLabel,
    issueSessionCookie,
    clearSessionCookies,
    issueImpersonationCookie,
    clearImpersonationCookie,
    revokeRequestSession,
    resolveRequestAuth,

    requireAuthMiddleware(): MiddlewareHandler {
      return async (c, next) => {
        const authCtx = resolveRequestAuth(c);
        if (!authCtx) {
          throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
        }
        await next();
      };
    },

    checkLoginRateLimit(c: Context, username?: string): RateLimitStatus {
      const globalStatus = loginGlobalLimiter.check("global");
      if (!globalStatus.allowed) {
        return globalStatus;
      }
      const ipStatus = loginIpLimiter.check(`ip:${resolveClientRateLimitKey(c)}`);
      if (!ipStatus.allowed) {
        return ipStatus;
      }
      if (username !== undefined && username.length > 0) {
        return loginUserLimiter.check(`user:${username.trim().toLowerCase()}`);
      }
      return { allowed: true, retryAfterSeconds: 0 };
    },

    recordLoginFailure(c: Context, username?: string): void {
      loginGlobalLimiter.record("global");
      loginIpLimiter.record(`ip:${resolveClientRateLimitKey(c)}`);
      if (username !== undefined && username.length > 0) {
        loginUserLimiter.record(`user:${username.trim().toLowerCase()}`);
      }
    },

    clearLoginUsernameRateLimit(username: string): void {
      if (username.length > 0) {
        loginUserLimiter.clear(`user:${username.trim().toLowerCase()}`);
      }
    },

    checkChangePasswordRateLimit(profileId: string): RateLimitStatus {
      return changePasswordLimiter.check(profileId);
    },

    recordChangePasswordFailure(profileId: string): void {
      changePasswordLimiter.record(profileId);
    },

    clearChangePasswordRateLimit(profileId: string): void {
      changePasswordLimiter.clear(profileId);
    },

    checkRegisterRateLimit(c: Context): RateLimitStatus {
      const globalStatus = registerGlobalLimiter.check("global");
      if (!globalStatus.allowed) {
        return globalStatus;
      }
      return registerLimiter.check(`ip:${resolveClientRateLimitKey(c)}`);
    },

    recordRegisterFailure(c: Context): void {
      registerGlobalLimiter.record("global");
      registerLimiter.record(`ip:${resolveClientRateLimitKey(c)}`);
    },

    checkSetupAdminRateLimit(c: Context): RateLimitStatus {
      const globalStatus = setupAdminGlobalLimiter.check("global");
      if (!globalStatus.allowed) {
        return globalStatus;
      }
      return setupAdminLimiter.check(`ip:${resolveClientRateLimitKey(c)}`);
    },

    recordSetupAdminAttempt(c: Context): void {
      setupAdminGlobalLimiter.record("global");
      setupAdminLimiter.record(`ip:${resolveClientRateLimitKey(c)}`);
    },
  };
}
