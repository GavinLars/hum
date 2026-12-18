import { parseByteRangeHeader as parseDomainByteRangeHeader } from "@hum/domain";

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

/**
 * Delegates HTTP `Range` parsing to `@hum/domain`'s canonical `parseByteRangeHeader`,
 * treating both invalid and unsatisfiable ranges as `"unsatisfiable"` (416) at the server boundary.
 */
export function parseByteRangeHeader(rangeHeader: string, totalSizeBytes: number): ParsedByteRange {
  const parsed = parseDomainByteRangeHeader(rangeHeader, totalSizeBytes);
  if (parsed.status !== "ok") {
    return { kind: "unsatisfiable" };
  }
  return {
    kind: "valid",
    start: parsed.start,
    end: parsed.end,
    contentLength: parsed.contentLength,
  };
}
