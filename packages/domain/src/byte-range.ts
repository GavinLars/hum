export interface ValidByteRange {
  readonly status: "ok";
  readonly start: number;
  readonly end: number;
  readonly contentLength: number;
}

export interface UnsatisfiableByteRange {
  readonly status: "unsatisfiable";
}

export interface InvalidByteRange {
  readonly status: "invalid";
}

export type ParsedByteRange = ValidByteRange | UnsatisfiableByteRange | InvalidByteRange;

const DIGITS_ONLY = /^\d+$/;

function parseNonNegativeSafeInt(raw: string): number | null {
  if (!DIGITS_ONLY.test(raw)) {
    return null;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    return null;
  }
  return value;
}

/**
 * Parses a single RFC 9110 `bytes=` HTTP `Range` header (`bytes=<start>-<end>`, `bytes=<start>-`,
 * or `bytes=-<suffix>`) against a resource of `totalSizeBytes`.
 *
 * - `"ok"`: Valid single byte range clamped to `[0, totalSizeBytes - 1]`.
 * - `"unsatisfiable"`: Well-formed `bytes=` range that cannot be satisfied against `totalSizeBytes`
 *   (out-of-bounds offset, inverted bounds, zero-length suffix, or safe-integer overflow).
 * - `"invalid"`: Syntactically invalid header, non-`bytes` unit, multi-range request, or invalid `totalSizeBytes`.
 */
export function parseByteRangeHeader(
  rangeHeader: string | null | undefined,
  totalSizeBytes: number,
): ParsedByteRange {
  if (!rangeHeader || !Number.isSafeInteger(totalSizeBytes) || totalSizeBytes <= 0) {
    return { status: "invalid" };
  }

  const trimmed = rangeHeader.trim();
  const prefixMatch = /^bytes=(.+)$/i.exec(trimmed);
  const spec = prefixMatch?.[1]?.trim();
  if (!spec || spec.includes(",")) {
    return { status: "invalid" };
  }

  const dashIndex = spec.indexOf("-");
  if (dashIndex === -1 || spec.indexOf("-", dashIndex + 1) !== -1) {
    return { status: "invalid" };
  }

  const startRaw = spec.slice(0, dashIndex).trim();
  const endRaw = spec.slice(dashIndex + 1).trim();

  if (startRaw.length === 0 && endRaw.length === 0) {
    return { status: "invalid" };
  }

  // Suffix range: bytes=-<suffixLength>
  if (startRaw.length === 0) {
    if (!DIGITS_ONLY.test(endRaw)) {
      return { status: "invalid" };
    }
    const suffixLength = parseNonNegativeSafeInt(endRaw);
    if (suffixLength === null || suffixLength <= 0) {
      return { status: "unsatisfiable" };
    }
    const start = Math.max(0, totalSizeBytes - suffixLength);
    const end = totalSizeBytes - 1;
    return {
      status: "ok",
      start,
      end,
      contentLength: end - start + 1,
    };
  }

  if (!DIGITS_ONLY.test(startRaw)) {
    return { status: "invalid" };
  }
  const start = parseNonNegativeSafeInt(startRaw);
  if (start === null || start >= totalSizeBytes) {
    return { status: "unsatisfiable" };
  }

  // Open-ended range: bytes=<start>-
  if (endRaw.length === 0) {
    const end = totalSizeBytes - 1;
    return {
      status: "ok",
      start,
      end,
      contentLength: end - start + 1,
    };
  }

  // Bounded range: bytes=<start>-<end>
  if (!DIGITS_ONLY.test(endRaw)) {
    return { status: "invalid" };
  }
  const requestedEnd = parseNonNegativeSafeInt(endRaw);
  if (requestedEnd === null || requestedEnd < start) {
    return { status: "unsatisfiable" };
  }

  const end = Math.min(requestedEnd, totalSizeBytes - 1);
  return {
    status: "ok",
    start,
    end,
    contentLength: end - start + 1,
  };
}
