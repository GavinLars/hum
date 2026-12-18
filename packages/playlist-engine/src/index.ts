import type { Preference } from "@hum/domain";

/**
 * Deep module entry point for compiling SmartPlaylist RuleGroups into parameterized SQLite queries.
 * Implemented in Ticket 004.
 */
export interface CompiledPlaylistQuery {
  readonly sql: string;
  readonly params: readonly (string | number | Preference)[];
}
