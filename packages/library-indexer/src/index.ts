import type { LibraryRoot } from "@hum/domain";

/**
 * Deep module entry point for incremental folder scanning, watching, and upload ingestion.
 * Implemented in Ticket 003.
 */
export interface LibraryIndexerConfig {
  readonly roots: readonly LibraryRoot[];
}
