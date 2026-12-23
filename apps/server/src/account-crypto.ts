import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { PasswordSchema } from "@hum/domain";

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

const INVITE_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
const INVITE_CODE_GROUPS = 3;
const INVITE_CODE_GROUP_LENGTH = 4;
const INVITE_CODE_PREFIX_LENGTH = 8;

// Valid scrypt format used when verifying nonexistent users so login latency stays uniform.
const DUMMY_PASSWORD_HASH =
  "scrypt$16384$8$1$000102030405060708090a0b0c0d0e0f$101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f";

export function sha256Buffer(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function hashSecretToken(rawValue: string): string {
  return createHash("sha256").update(rawValue, "utf8").digest("hex");
}

export function constantTimeEquals(a: Buffer, b: Buffer): boolean {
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

function deriveScryptKey(
  password: string,
  salt: Buffer,
  keyLength: number,
  options: { readonly N: number; readonly r: number; readonly p: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLength, options, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(derivedKey);
    });
  });
}

/**
 * Hashes a validated account password using `node:crypto` `scrypt` with a fresh 16-byte salt.
 */
export async function hashPassword(password: string): Promise<string> {
  const parsed = PasswordSchema.safeParse(password);
  if (!parsed.success) {
    throw new Error(parsed.error.issues.map((issue) => issue.message).join("; "));
  }
  const salt = randomBytes(SCRYPT_SALT_LENGTH);
  const derived = await deriveScryptKey(parsed.data, salt, SCRYPT_KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `${SCRYPT_PREFIX}$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("hex")}$${derived.toString("hex")}`;
}

/**
 * Verifies a candidate password against a stored `scrypt` hash in constant time via `timingSafeEqual`.
 */
export async function verifyPassword(candidate: string, storedHash: string): Promise<boolean> {
  if (candidate.length === 0) {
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
  const derivedKey = await deriveScryptKey(candidate, salt, expectedKey.length, {
    N: costN,
    r: blockSizeR,
    p: parallelizationP,
  });

  return constantTimeEquals(derivedKey, expectedKey);
}

/**
 * Executes a dummy `scrypt` derivation to reduce user-enumeration timing differences on login.
 */
export async function verifyDummyPassword(candidate: string): Promise<void> {
  await verifyPassword(candidate.length > 0 ? candidate : "dummy-password", DUMMY_PASSWORD_HASH);
}

/**
 * Generates a 32-byte cryptographically random opaque AccountSession token (`base64url`).
 */
export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Normalizes user-supplied InviteCode input prior to SHA-256 hashing.
 */
export function normalizeInviteCode(rawCode: string): string {
  return rawCode.trim().toUpperCase();
}

export interface GeneratedInviteCode {
  readonly code: string;
  readonly codePrefix: string;
  readonly codeHash: string;
}

/**
 * Generates a human-friendly InviteCode (`HUM-XXXX-XXXX-XXXX`) and its SHA-256 hash.
 * Only `codeHash` and `codePrefix` are persisted in SQLite; plaintext `code` is shown once.
 */
export function generateInviteCode(): GeneratedInviteCode {
  const totalChars = INVITE_CODE_GROUPS * INVITE_CODE_GROUP_LENGTH;
  const alphabetLen = INVITE_CODE_ALPHABET.length;
  const maxUnbiasedByte = Math.floor(256 / alphabetLen) * alphabetLen;
  const chars: string[] = [];

  while (chars.length < totalChars) {
    const bytes = randomBytes(totalChars * 2);
    for (const byte of bytes) {
      if (byte >= maxUnbiasedByte) {
        continue;
      }
      const ch = INVITE_CODE_ALPHABET[byte % alphabetLen];
      if (ch !== undefined) {
        chars.push(ch);
      }
      if (chars.length === totalChars) {
        break;
      }
    }
  }

  const groups: string[] = [];
  for (let i = 0; i < INVITE_CODE_GROUPS; i += 1) {
    const start = i * INVITE_CODE_GROUP_LENGTH;
    groups.push(chars.slice(start, start + INVITE_CODE_GROUP_LENGTH).join(""));
  }
  const code = `HUM-${groups.join("-")}`;
  return {
    code,
    codePrefix: code.slice(0, INVITE_CODE_PREFIX_LENGTH),
    codeHash: hashSecretToken(code),
  };
}
