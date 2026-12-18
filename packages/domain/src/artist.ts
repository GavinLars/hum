/**
 * Pure domain helper for collapsing featured/collaborator artist credits into a
 * single canonical primary artist name for Library grouping and filtering.
 *
 * Invariant: Zero I/O or Node-only dependencies.
 */

const VARIOUS_ARTISTS_PATTERN = /^various(?:\s+artists?)?$/i;

/**
 * Well-known artist names whose canonical spelling contains a comma and should
 * not be split at `, `. Matched case-insensitively as an exact name or as a
 * prefix before a collaborator separator.
 */
const PRESERVED_COMMA_ARTISTS: readonly string[] = [
  "Tyler, The Creator",
  "Earth, Wind & Fire",
  "Crosby, Stills, Nash & Young",
  "Crosby, Stills & Nash",
  "Emerson, Lake & Palmer",
  "Blood, Sweat & Tears",
  "Peter, Paul and Mary",
  "Peter, Paul & Mary",
];

/**
 * Matches featured / collaborator suffix markers when preceded by whitespace:
 * e.g. `feat.`, `feat`, `ft.`, `ft`, `featuring`, `with`, optionally wrapped in
 * parentheses or brackets like `(feat. Kacey Musgraves)` or `[ft. Shakira]`.
 */
const COLLABORATOR_SUFFIX_PATTERN = /\s+[([]?\s*(?:feat\.?|ft\.?|featuring|with)(?=\s|$|[)\]])/i;

function isBoundaryAfterPrefix(rest: string): boolean {
  if (rest.length === 0) {
    return true;
  }
  return rest.startsWith(",") || rest.startsWith(";") || COLLABORATOR_SUFFIX_PATTERN.test(rest);
}

function matchPreservedCommaArtist(raw: string): string | null {
  const lower = raw.toLowerCase();
  for (const canonical of PRESERVED_COMMA_ARTISTS) {
    const canonicalLower = canonical.toLowerCase();
    if (lower.startsWith(canonicalLower)) {
      const rest = raw.slice(canonical.length);
      if (isBoundaryAfterPrefix(rest)) {
        return raw.slice(0, canonical.length).trim();
      }
    }
  }
  return null;
}

function normalizePrimaryArtistCredit(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return "";
  }

  const preserved = matchPreservedCommaArtist(trimmed);
  if (preserved !== null) {
    return preserved;
  }

  let candidate = trimmed;

  // Strip semicolon-delimited multi-artist lists first (e.g. "Artist A; Artist B").
  const semicolonIndex = candidate.indexOf(";");
  if (semicolonIndex >= 0) {
    candidate = candidate.slice(0, semicolonIndex).trim();
  }

  // Strip featured / collaborator suffixes (feat., ft., featuring, with).
  const collabMatch = COLLABORATOR_SUFFIX_PATTERN.exec(candidate);
  if (collabMatch !== null) {
    candidate = candidate.slice(0, collabMatch.index).trim();
  }

  // Re-check preserved comma artists after stripping suffix (e.g. "Tyler, The Creator feat. X").
  const preservedAfterSuffix = matchPreservedCommaArtist(candidate);
  if (preservedAfterSuffix !== null) {
    return preservedAfterSuffix;
  }

  // Collapse comma-separated collaborator lists (e.g. "Baby Keem, Kendrick Lamar" -> "Baby Keem").
  const commaSpaceIndex = candidate.indexOf(", ");
  if (commaSpaceIndex >= 0) {
    candidate = candidate.slice(0, commaSpaceIndex).trim();
  }

  return candidate;
}

/**
 * Extracts the primary artist name from a Track's `artist` and optional `albumArtist`.
 *
 * 1. Uses `albumArtist` when present, non-empty, and not `"Various Artists"`.
 * 2. Otherwise falls back to `artist`.
 * 3. Strips featured/collaborator suffixes (`feat.`, `ft.`, `featuring`, `with`,
 *    `;`, and `, `) while preserving comma-containing artist names such as
 *    `"Tyler, The Creator"`.
 */
export function extractPrimaryArtist(
  artist: string | null | undefined,
  albumArtist?: string | null | undefined,
): string {
  const trimmedAlbumArtist = albumArtist?.trim() ?? "";
  if (trimmedAlbumArtist.length > 0 && !VARIOUS_ARTISTS_PATTERN.test(trimmedAlbumArtist)) {
    const normalizedAlbumArtist = normalizePrimaryArtistCredit(trimmedAlbumArtist);
    if (normalizedAlbumArtist.length > 0) {
      return normalizedAlbumArtist;
    }
  }

  const trimmedArtist = artist?.trim() ?? "";
  if (trimmedArtist.length === 0) {
    return "";
  }

  return normalizePrimaryArtistCredit(trimmedArtist);
}
