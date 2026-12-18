const WINDOWS_RESERVED_BASENAMES = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

export interface SafeRelativePathOptions {
  /** Reject colons inside path segments (e.g., Windows Alternate Data Streams on win32). */
  readonly rejectColon?: boolean | undefined;
}

/**
 * Returns true if `value` contains any ASCII control characters (`0x00`-`0x1F` or `0x7F`).
 */
export function hasPathControlCharacters(value: string): boolean {
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true if a path segment resolves to a Windows reserved device name,
 * including sub-extensions (`CON.wav`, `NUL.mix.mp3`) and trailing dots/spaces (`CON .dir`).
 */
export function isWindowsReservedPathSegment(segment: string): boolean {
  const trimmedEnd = segment.replace(/[. ]+$/, "");
  const leading = (trimmedEnd.split(".")[0] ?? "").replace(/ +$/, "").toLowerCase();
  return WINDOWS_RESERVED_BASENAMES.has(leading);
}

/**
 * Pure lexical validator for untrusted relative paths (no I/O or Node dependencies).
 * Splits `relativePath` into safe segments or returns `null` if it contains traversal
 * segments, leading slashes, Windows drive prefixes, null bytes, control characters,
 * Windows reserved device names (including sub-extensions/trailing dots or spaces),
 * or (when `rejectColon` is enabled) colons.
 */
export function parseSafeRelativePathSegments(
  relativePath: string,
  options?: SafeRelativePathOptions,
): readonly string[] | null {
  if (
    relativePath.length === 0 ||
    relativePath.includes("\0") ||
    relativePath.startsWith("/") ||
    relativePath.startsWith("\\") ||
    /^[a-zA-Z]:/.test(relativePath)
  ) {
    return null;
  }

  const segments = relativePath.split(/[/\\]/);
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      return null;
    }
    if (hasPathControlCharacters(segment)) {
      return null;
    }
    if (options?.rejectColon && segment.includes(":")) {
      return null;
    }
    if (isWindowsReservedPathSegment(segment)) {
      return null;
    }
  }

  return segments;
}

/**
 * Validates that a Track relativePath is strictly relative and lexically safe.
 */
export function isSafeRelativePath(value: string, options?: SafeRelativePathOptions): boolean {
  return parseSafeRelativePathSegments(value, options) !== null;
}
