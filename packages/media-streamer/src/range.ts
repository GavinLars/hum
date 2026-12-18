export interface ValidByteRange {
  readonly kind: "valid";
  readonly start: number;
  readonly end: number;
  readonly contentLength: number;
}

export interface UnsatisfiableByteRange {
  readonly kind: "unsatisfiable";
}

export type ParsedByteRange = ValidByteRange | UnsatisfiableByteRange;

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
 * Parses a single HTTP `Range` header (`bytes=<start>-<end>`, `bytes=<start>-`, or
 * `bytes=-<suffix>`) per RFC 9110 against a resource of `totalSizeBytes`.
 *
 * Returns `{ kind: "unsatisfiable" }` for syntactically invalid ranges, multi-range
 * requests, out-of-bounds offsets, inverted bounds, zero-length suffixes, or empty files.
 */
export function parseByteRangeHeader(rangeHeader: string, totalSizeBytes: number): ParsedByteRange {
  if (!Number.isSafeInteger(totalSizeBytes) || totalSizeBytes <= 0) {
    return { kind: "unsatisfiable" };
  }

  const trimmed = rangeHeader.trim();
  const prefixMatch = /^bytes=(.+)$/i.exec(trimmed);
  const spec = prefixMatch?.[1]?.trim();
  if (!spec || spec.includes(",")) {
    return { kind: "unsatisfiable" };
  }

  const dashIndex = spec.indexOf("-");
  if (dashIndex === -1 || spec.indexOf("-", dashIndex + 1) !== -1) {
    return { kind: "unsatisfiable" };
  }

  const startRaw = spec.slice(0, dashIndex).trim();
  const endRaw = spec.slice(dashIndex + 1).trim();

  if (startRaw.length === 0 && endRaw.length === 0) {
    return { kind: "unsatisfiable" };
  }

  // Suffix range: bytes=-<suffixLength>
  if (startRaw.length === 0) {
    const suffixLength = parseNonNegativeSafeInt(endRaw);
    if (suffixLength === null || suffixLength <= 0) {
      return { kind: "unsatisfiable" };
    }
    const start = Math.max(0, totalSizeBytes - suffixLength);
    const end = totalSizeBytes - 1;
    return {
      kind: "valid",
      start,
      end,
      contentLength: end - start + 1,
    };
  }

  const start = parseNonNegativeSafeInt(startRaw);
  if (start === null || start >= totalSizeBytes) {
    return { kind: "unsatisfiable" };
  }

  // Open-ended range: bytes=<start>-
  if (endRaw.length === 0) {
    const end = totalSizeBytes - 1;
    return {
      kind: "valid",
      start,
      end,
      contentLength: end - start + 1,
    };
  }

  // Bounded range: bytes=<start>-<end>
  const requestedEnd = parseNonNegativeSafeInt(endRaw);
  if (requestedEnd === null || requestedEnd < start) {
    return { kind: "unsatisfiable" };
  }

  const end = Math.min(requestedEnd, totalSizeBytes - 1);
  return {
    kind: "valid",
    start,
    end,
    contentLength: end - start + 1,
  };
}
