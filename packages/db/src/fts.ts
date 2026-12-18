const MAX_FTS_TOKENS = 16;

/**
 * Converts arbitrary user search input into a safe FTS5 MATCH expression using
 * quoted prefix tokens (`"token"*`), preventing FTS5 syntax errors and operator injection.
 *
 * Returns `null` when the input contains no searchable alphanumeric tokens.
 */
export function buildSafeFtsQuery(rawQuery: string): string | null {
  const trimmed = rawQuery.trim();
  if (trimmed.length === 0) {
    return null;
  }

  // Extract Unicode letter/number runs matching FTS5's unicode61 tokenizer.
  const rawTokens = trimmed.match(/[\p{L}\p{N}]+/gu);
  if (!rawTokens || rawTokens.length === 0) {
    return null;
  }

  const tokens = rawTokens.slice(0, MAX_FTS_TOKENS);
  return tokens.map((token) => `"${token.replaceAll('"', '""')}"*`).join(" ");
}
