import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { ApiError } from "./errors.js";

export const SESSION_COOKIE_NAME = "hum_session";
const SESSION_TOKEN_VERSION = "v1";
const DEFAULT_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

export interface PassphraseAuthConfig {
  /** Optional single-user passphrase. When unset/empty, auth is disabled. */
  readonly passphrase?: string | undefined;
  /** Optional HMAC signing key for session cookies. Defaults to a random 32-byte key per process. */
  readonly sessionSecret?: string | undefined;
  /** Session lifetime in seconds. Defaults to 30 days. */
  readonly sessionTtlSeconds?: number | undefined;
  /** Force the Secure cookie attribute regardless of request protocol. */
  readonly secureCookies?: boolean | undefined;
  /** Clock provider for deterministic testing. Defaults to `Date.now`. */
  readonly now?: (() => number) | undefined;
}

export interface PassphraseAuthService {
  readonly enabled: boolean;
  verifyPassphrase(candidate: string): boolean;
  issueSessionCookie(c: Context): void;
  clearSessionCookie(c: Context): void;
  isRequestAuthenticated(c: Context): boolean;
  requireAuthMiddleware(): MiddlewareHandler;
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function constantTimeEquals(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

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

function signPayload(secret: Buffer, payload: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("base64url");
}

export function createPassphraseAuth(config: PassphraseAuthConfig = {}): PassphraseAuthService {
  const configuredPassphrase = config.passphrase?.trim() ?? "";
  const enabled = configuredPassphrase.length > 0;
  const passphraseDigest = enabled ? sha256(configuredPassphrase) : null;
  const signingKey = config.sessionSecret ? sha256(config.sessionSecret) : randomBytes(32);
  const ttlSeconds = config.sessionTtlSeconds ?? DEFAULT_SESSION_TTL_SECONDS;
  const forceSecure = config.secureCookies ?? false;
  const now = config.now ?? Date.now;

  function createSessionToken(): string {
    const issuedAtSec = Math.floor(now() / 1000);
    const expiresAtSec = issuedAtSec + ttlSeconds;
    const nonce = randomBytes(16).toString("hex");
    const payload = `${SESSION_TOKEN_VERSION}.${issuedAtSec}.${expiresAtSec}.${nonce}`;
    const signature = signPayload(signingKey, payload);
    return `${payload}.${signature}`;
  }

  function verifySessionToken(token: string | undefined): boolean {
    if (!token) {
      return false;
    }
    const parts = token.split(".");
    if (parts.length !== 5) {
      return false;
    }
    const [version, issuedRaw, expiresRaw, nonce, providedSig] = parts;
    if (
      version !== SESSION_TOKEN_VERSION ||
      !issuedRaw ||
      !expiresRaw ||
      !nonce ||
      !providedSig ||
      !/^\d+$/.test(issuedRaw) ||
      !/^\d+$/.test(expiresRaw) ||
      !/^[0-9a-f]{32}$/.test(nonce)
    ) {
      return false;
    }

    const expiresAtSec = Number.parseInt(expiresRaw, 10);
    const nowSec = Math.floor(now() / 1000);
    if (!Number.isSafeInteger(expiresAtSec) || nowSec >= expiresAtSec) {
      return false;
    }

    const payload = `${version}.${issuedRaw}.${expiresRaw}.${nonce}`;
    const expectedSig = signPayload(signingKey, payload);
    return constantTimeEquals(Buffer.from(providedSig, "utf8"), Buffer.from(expectedSig, "utf8"));
  }

  return {
    enabled,

    verifyPassphrase(candidate: string): boolean {
      if (!enabled || !passphraseDigest) {
        return true;
      }
      return constantTimeEquals(sha256(candidate), passphraseDigest);
    },

    issueSessionCookie(c: Context): void {
      const token = createSessionToken();
      setCookie(c, SESSION_COOKIE_NAME, token, {
        httpOnly: true,
        sameSite: "Lax",
        secure: isSecureRequest(c, forceSecure),
        path: "/",
        maxAge: ttlSeconds,
      });
    },

    clearSessionCookie(c: Context): void {
      deleteCookie(c, SESSION_COOKIE_NAME, {
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
        secure: isSecureRequest(c, forceSecure),
      });
    },

    isRequestAuthenticated(c: Context): boolean {
      if (!enabled) {
        return true;
      }
      return verifySessionToken(getCookie(c, SESSION_COOKIE_NAME));
    },

    requireAuthMiddleware(): MiddlewareHandler {
      return async (c, next) => {
        if (!enabled) {
          await next();
          return;
        }
        if (!verifySessionToken(getCookie(c, SESSION_COOKIE_NAME))) {
          throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
        }
        await next();
      };
    },
  };
}
