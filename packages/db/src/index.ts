/**
 * Deep module entry point for `hum` SQLite persistence (Drizzle ORM + WAL + FTS5).
 * All database access must flow through `openHumDatabase` and its narrow repository interfaces.
 */

export type { TrackListSortField } from "./cursor.js";
export { TrackListSortFieldSchema } from "./cursor.js";
export {
  type DatabasePragmaState,
  type HumDatabase,
  type OpenDatabaseOptions,
  openHumDatabase,
} from "./database.js";
export { HumDatabaseError, type HumDatabaseErrorCode } from "./errors.js";
export type { MigrationDefinition, MigrationResult } from "./migrations.js";
export type {
  CreateLibraryRootInput,
  CreateScanRunInput,
  CreateSmartPlaylistInput,
  FinishScanRunInput,
  LibraryRootRepository,
  ScanRunRepository,
  SettingsRepository,
  SmartPlaylistRepository,
  TagRepository,
  UpdateSmartPlaylistInput,
} from "./repositories/other-repositories.js";
export {
  DEFAULT_PAGE_SIZE,
  type ListTracksInput,
  MAX_PAGE_SIZE,
  type SearchTracksInput,
  type TrackMetadataPatch,
  type TrackPage,
  type TrackRepository,
  type UpsertTrackInput,
} from "./repositories/track-repository.js";
export {
  type HumSchema,
  humSchema,
  libraryRootsTable,
  scanRunsTable,
  settingsTable,
  smartPlaylistsTable,
  tagsTable,
  trackGenresTable,
  tracksTable,
  trackTagsTable,
} from "./schema.js";
