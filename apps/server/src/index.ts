import type { LibraryIndexerConfig } from "@hum/library-indexer";
import type { ResolvedStream } from "@hum/media-streamer";
import type { CompiledPlaylistQuery } from "@hum/playlist-engine";

/**
 * Thin Hono HTTP API entry point wiring deep modules together.
 * Implemented in Ticket 006.
 */
export interface ServerWiringCheck {
  readonly indexer: LibraryIndexerConfig;
  readonly stream: ResolvedStream;
  readonly query: CompiledPlaylistQuery;
}
