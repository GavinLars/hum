import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { HumDatabase } from "@hum/db";
import { ProfilePinSchema } from "@hum/domain";
import type { Context } from "hono";
import { deleteCookie } from "hono/cookie";
import { getEffectiveProfileId, isSecureRequest } from "./account-auth.js";
import { type RateLimitStatus, createSlidingWindowRateLimiter } from "./rate-limit.js";

export const PROFILE_COOKIE_NAME = "hum_profile_id";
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
  readonly secureCookies?: boolean | undefined;
  readonly now?: (() => number) | undefined;
  readonly maxFailedPinAttempts?: number | undefined;
  readonly pinRateLimitWindowMs?: number | undefined;
}

export type PinRateLimitStatus = RateLimitStatus;

export interface ProfileSessionService {
  clearLegacyProfileCookie(c: Context): void;
  checkPinRateLimit(profileId: string): PinRateLimitStatus;
  recordFailedPinAttempt(profileId: string): void;
  clearPinAttempts(profileId: string): void;
}

/**
 * Resolves the active effective Profile ID for profile-scoped routes from the authenticated
 * AccountSession (honoring admin impersonation when active). Fails closed with 401 when unauthenticated.
 */
export function getActiveProfileId(c: Context): string {
  return getEffectiveProfileId(c);
}

export function createProfileSessionService(config: ProfileSessionConfig): ProfileSessionService {
  const forceSecure = config.secureCookies ?? false;
  const pinLimiter = createSlidingWindowRateLimiter({
    maxAttempts: config.maxFailedPinAttempts ?? DEFAULT_PIN_MAX_FAILED_ATTEMPTS,
    windowMs: config.pinRateLimitWindowMs ?? DEFAULT_PIN_RATE_LIMIT_WINDOW_MS,
    now: config.now,
  });

  return {
    clearLegacyProfileCookie(c: Context): void {
      deleteCookie(c, PROFILE_COOKIE_NAME, {
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
        secure: isSecureRequest(c, forceSecure),
      });
    },

    checkPinRateLimit(profileId: string): PinRateLimitStatus {
      return pinLimiter.check(profileId);
    },

    recordFailedPinAttempt(profileId: string): void {
      pinLimiter.record(profileId);
    },

    clearPinAttempts(profileId: string): void {
      pinLimiter.clear(profileId);
    },
  };
}
