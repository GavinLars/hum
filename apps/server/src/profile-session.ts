import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { HumDatabase } from "@hum/db";
import { DEFAULT_PROFILE_ID, ProfilePinSchema } from "@hum/domain";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { isSecureRequest } from "./auth.js";

export const PROFILE_COOKIE_NAME = "hum_profile_id";
const PROFILE_COOKIE_VERSION = "v1";
const PROFILE_COOKIE_TTL_SECONDS = 365 * 24 * 60 * 60; // 1 year
const PROFILE_COOKIE_SECRET_SETTING_KEY = "profile_cookie_secret";
const DEFAULT_PIN_MAX_FAILED_ATTEMPTS = 5;
const DEFAULT_PIN_RATE_LIMIT_WINDOW_MS = 60_000;

const SCRYPT_PREFIX = "scrypt";
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LENGTH = 32;
const SCRYPT_SALT_LENGTH = 16;

const MIN_SCRYPT_N = 1024;
const MAX_SCRYPT_N = 65536;
const MIN_SCRYPT_R = 1;
const MAX_SCRYPT_R = 32;
const MIN_SCRYPT_P = 1;
const MAX_SCRYPT_P = 8;

const activeProfileByRequest = new WeakMap<Request, string>();

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function constantTimeEquals(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

function isPowerOfTwo(value: number): boolean {
  return value > 0 && (value & (value - 1)) === 0;
}

function isEvenHexString(value: string, minBytes: number, maxBytes: number): boolean {
  if (value.length % 2 !== 0) {
    return false;
  }
  const byteLength = value.length / 2;
  if (byteLength < minBytes || byteLength > maxBytes) {
    return false;
  }
  return /^[0-9a-f]+$/i.test(value);
}

/**
 * Hashes a validated 4-digit Profile PIN using `crypto.scryptSync` with a fresh
 * 16-byte cryptographic salt. Never stores plaintext PINs.
 */
export function hashProfilePin(pin: string): string {
  const parsed = ProfilePinSchema.safeParse(pin);
  if (!parsed.success) {
    throw new Error("Profile PIN must be a 4-digit numeric string");
  }
  const salt = randomBytes(SCRYPT_SALT_LENGTH);
  const derived = scryptSync(parsed.data, salt, SCRYPT_KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `${SCRYPT_PREFIX}$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("hex")}$${derived.toString("hex")}`;
}

/**
 * Verifies a candidate 4-digit Profile PIN against a stored `scrypt` hash in constant time
 * via `crypto.timingSafeEqual`.
 */
export function verifyProfilePin(candidatePin: string, storedHash: string): boolean {
  const parsed = ProfilePinSchema.safeParse(candidatePin);
  if (!parsed.success) {
    return false;
  }

  const parts = storedHash.split("$");
  if (parts.length !== 6) {
    return false;
  }
  const [scheme, rawN, rawR, rawP, saltHex, keyHex] = parts;
  if (
    scheme !== SCRYPT_PREFIX ||
    !rawN ||
    !rawR ||
    !rawP ||
    !saltHex ||
    !keyHex ||
    !/^\d+$/.test(rawN) ||
    !/^\d+$/.test(rawR) ||
    !/^\d+$/.test(rawP)
  ) {
    return false;
  }

  const costN = Number.parseInt(rawN, 10);
  const blockSizeR = Number.parseInt(rawR, 10);
  const parallelizationP = Number.parseInt(rawP, 10);
  if (
    !Number.isSafeInteger(costN) ||
    !Number.isSafeInteger(blockSizeR) ||
    !Number.isSafeInteger(parallelizationP) ||
    costN < MIN_SCRYPT_N ||
    costN > MAX_SCRYPT_N ||
    !isPowerOfTwo(costN) ||
    blockSizeR < MIN_SCRYPT_R ||
    blockSizeR > MAX_SCRYPT_R ||
    parallelizationP < MIN_SCRYPT_P ||
    parallelizationP > MAX_SCRYPT_P ||
    !isEvenHexString(saltHex, 16, 64) ||
    !isEvenHexString(keyHex, 16, 64)
  ) {
    return false;
  }

  const salt = Buffer.from(saltHex, "hex");
  const expectedKey = Buffer.from(keyHex, "hex");
  const derivedKey = scryptSync(parsed.data, salt, expectedKey.length, {
    N: costN,
    r: blockSizeR,
    p: parallelizationP,
  });

  return constantTimeEquals(derivedKey, expectedKey);
}

export interface ProfileSessionConfig {
  readonly db: HumDatabase;
  readonly sessionSecret?: string | undefined;
  readonly secureCookies?: boolean | undefined;
  readonly now?: (() => number) | undefined;
  readonly maxFailedPinAttempts?: number | undefined;
  readonly pinRateLimitWindowMs?: number | undefined;
}

export interface PinRateLimitStatus {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
}

export interface ProfileSessionService {
  issueProfileCookie(c: Context, profileId: string): void;
  clearProfileCookie(c: Context): void;
  checkPinRateLimit(profileId: string): PinRateLimitStatus;
  recordFailedPinAttempt(profileId: string): void;
  clearPinAttempts(profileId: string): void;
  resolveProfileMiddleware(): MiddlewareHandler;
}

/**
 * Reads the resolved active Profile ID attached to the current HTTP request by
 * `ProfileSessionService.resolveProfileMiddleware()`, safely defaulting to `DEFAULT_PROFILE_ID`.
 */
export function getActiveProfileId(c: Context): string {
  return activeProfileByRequest.get(c.req.raw) ?? DEFAULT_PROFILE_ID;
}

export function createProfileSessionService(config: ProfileSessionConfig): ProfileSessionService {
  const { db } = config;
  const forceSecure = config.secureCookies ?? false;
  const now = config.now ?? Date.now;
  const maxFailedPinAttempts = config.maxFailedPinAttempts ?? DEFAULT_PIN_MAX_FAILED_ATTEMPTS;
  const pinRateLimitWindowMs = config.pinRateLimitWindowMs ?? DEFAULT_PIN_RATE_LIMIT_WINDOW_MS;
  let cachedSigningKey: Buffer | null = config.sessionSecret ? sha256(config.sessionSecret) : null;
  const failedPinAttemptsByProfile = new Map<string, number[]>();

  function getSigningKey(): Buffer {
    if (cachedSigningKey) {
      return cachedSigningKey;
    }
    const persisted = db.settings.get(PROFILE_COOKIE_SECRET_SETTING_KEY);
    if (persisted && persisted.length >= 32) {
      cachedSigningKey = sha256(persisted);
      return cachedSigningKey;
    }
    const generated = randomBytes(32).toString("hex");
    db.settings.set(PROFILE_COOKIE_SECRET_SETTING_KEY, generated);
    cachedSigningKey = sha256(generated);
    return cachedSigningKey;
  }

  function pinBindingTag(pinHash: string | null): string {
    if (pinHash === null || pinHash.length === 0) {
      return "none";
    }
    return createHash("sha256").update(pinHash, "utf8").digest("base64url");
  }

  function computeProfileSignature(profileId: string, pinHash: string | null): string {
    const message = `${PROFILE_COOKIE_VERSION}.${profileId}.${pinBindingTag(pinHash)}`;
    return createHmac("sha256", getSigningKey()).update(message, "utf8").digest("base64url");
  }

  function signProfileId(profileId: string): string {
    const storedPinHash = db.profiles.getPinHashById(profileId);
    const payload = `${PROFILE_COOKIE_VERSION}.${profileId}`;
    const signature = computeProfileSignature(profileId, storedPinHash);
    return `${payload}.${signature}`;
  }

  function parseUnverifiedCookieToken(
    token: string | undefined,
  ): { readonly profileId: string; readonly providedSig: string } | null {
    if (!token) {
      return null;
    }
    const firstDot = token.indexOf(".");
    const lastDot = token.lastIndexOf(".");
    if (firstDot <= 0 || lastDot <= firstDot + 1 || lastDot >= token.length - 1) {
      return null;
    }
    const version = token.slice(0, firstDot);
    const profileId = token.slice(firstDot + 1, lastDot);
    const providedSig = token.slice(lastDot + 1);
    if (version !== PROFILE_COOKIE_VERSION || profileId.length === 0 || providedSig.length === 0) {
      return null;
    }
    return { profileId, providedSig };
  }

  function verifyProfileCookieToken(token: string | undefined): string | null {
    const parsed = parseUnverifiedCookieToken(token);
    if (!parsed) {
      return null;
    }
    const existing = db.profiles.getById(parsed.profileId);
    if (!existing) {
      return null;
    }
    const storedPinHash = db.profiles.getPinHashById(existing.id);
    const expectedSig = computeProfileSignature(existing.id, storedPinHash);
    if (
      !constantTimeEquals(Buffer.from(parsed.providedSig, "utf8"), Buffer.from(expectedSig, "utf8"))
    ) {
      return null;
    }
    return existing.id;
  }

  function pruneAttempts(profileId: string, currentMs: number): number[] {
    const existing = failedPinAttemptsByProfile.get(profileId);
    if (!existing || existing.length === 0) {
      return [];
    }
    const cutoff = currentMs - pinRateLimitWindowMs;
    const recent = existing.filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      failedPinAttemptsByProfile.delete(profileId);
    } else if (recent.length !== existing.length) {
      failedPinAttemptsByProfile.set(profileId, recent);
    }
    return recent;
  }

  function checkPinRateLimit(profileId: string): PinRateLimitStatus {
    const currentMs = now();
    const recent = pruneAttempts(profileId, currentMs);
    if (recent.length < maxFailedPinAttempts) {
      return { allowed: true, retryAfterSeconds: 0 };
    }
    const oldestInWindow = recent[0] ?? currentMs;
    const remainingMs = Math.max(1000, oldestInWindow + pinRateLimitWindowMs - currentMs);
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil(remainingMs / 1000),
    };
  }

  function recordFailedPinAttempt(profileId: string): void {
    const currentMs = now();
    const recent = pruneAttempts(profileId, currentMs);
    recent.push(currentMs);
    failedPinAttemptsByProfile.set(profileId, recent);
  }

  function clearPinAttempts(profileId: string): void {
    failedPinAttemptsByProfile.delete(profileId);
  }

  function issueProfileCookie(c: Context, profileId: string): void {
    const token = signProfileId(profileId);
    setCookie(c, PROFILE_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "Lax",
      secure: isSecureRequest(c, forceSecure),
      path: "/",
      maxAge: PROFILE_COOKIE_TTL_SECONDS,
    });
    activeProfileByRequest.set(c.req.raw, profileId);
  }

  function clearProfileCookie(c: Context): void {
    deleteCookie(c, PROFILE_COOKIE_NAME, {
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
      secure: isSecureRequest(c, forceSecure),
    });
  }

  return {
    issueProfileCookie,
    clearProfileCookie,
    checkPinRateLimit,
    recordFailedPinAttempt,
    clearPinAttempts,

    resolveProfileMiddleware(): MiddlewareHandler {
      return async (c, next) => {
        const rawCookie = getCookie(c, PROFILE_COOKIE_NAME);
        const verifiedProfileId = verifyProfileCookieToken(rawCookie);

        if (verifiedProfileId !== null) {
          activeProfileByRequest.set(c.req.raw, verifiedProfileId);
          await next();
          return;
        }

        // Fall back safely to default Profile when cookie is unset, invalid, rotated, or deleted.
        if (rawCookie !== undefined) {
          clearProfileCookie(c);
        }
        const defaultProfile = db.profiles.getDefault();
        activeProfileByRequest.set(c.req.raw, defaultProfile.id);
        await next();
      };
    },
  };
}
