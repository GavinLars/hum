import { createRequire } from "node:module";
import type { DatabaseSync, DatabaseSyncOptions, SQLInputValue } from "node:sqlite";
import {
  extractPrimaryArtist,
  isLiveRecordingTrack,
  normalizeArtistKey,
  normalizeSearchText,
} from "@hum/domain";
import { z } from "zod";
import { HumDatabaseError } from "./errors.js";
import { type MigrationResult, runMigrations } from "./migrations.js";
import { createNodeSQLiteDrizzle } from "./node-sqlite-driver.js";
import {
  type AccountRepository,
  createAccountRepository,
} from "./repositories/account-repository.js";
import {
  type ArtistMediaRepository,
  createArtistMediaRepository,
} from "./repositories/artist-media-repository.js";
import {
  type ArtistTopTracksRepository,
  createArtistTopTracksRepository,
} from "./repositories/artist-top-tracks-repository.js";
import {
  type ArtworkRepository,
  createArtworkRepository,
} from "./repositories/artwork-repository.js";
import { type BrowseRepository, createBrowseRepository } from "./repositories/browse-repository.js";
import {
  type CleanVariantRepository,
  createCleanVariantRepository,
} from "./repositories/clean-variant-repository.js";
import {
  type DjFeedbackRepository,
  createDjFeedbackRepository,
} from "./repositories/dj-feedback-repository.js";
import { type EqRepository, createEqRepository } from "./repositories/eq-repository.js";
import {
  type FeedbackNotesRepository,
  createFeedbackNotesRepository,
} from "./repositories/feedback-notes-repository.js";
import { type HomeRepository, createHomeRepository } from "./repositories/home-repository.js";
import { type LyricsRepository, createLyricsRepository } from "./repositories/lyrics-repository.js";
import {
  type MetadataCleanupRepository,
  createMetadataCleanupRepository,
} from "./repositories/metadata-cleanup-repository.js";
import {
  type MetadataEnrichmentRepository,
  createMetadataEnrichmentRepository,
} from "./repositories/metadata-enrichment-repository.js";
import {
  type LibraryRootRepository,
  type ScanRunRepository,
  type SettingsRepository,
  type SmartPlaylistRepository,
  type TagRepository,
  createLibraryRootRepository,
  createScanRunRepository,
  createSettingsRepository,
  createSmartPlaylistRepository,
  createTagRepository,
} from "./repositories/other-repositories.js";
import {
  type PlaylistRepository,
  createPlaylistRepository,
} from "./repositories/playlist-repository.js";
import {
  type ProfileRepository,
  type ProfileSettingsRepository,
  createProfileRepository,
  createProfileSettingsRepository,
} from "./repositories/profile-repository.js";
import { type SearchRepository, createSearchRepository } from "./repositories/search-repository.js";
import { type StatsRepository, createStatsRepository } from "./repositories/stats-repository.js";
import { type TrackRepository, createTrackRepository } from "./repositories/track-repository.js";
import {
  type VibeAutoTagRepository,
  createVibeAutoTagRepository,
} from "./repositories/vibe-auto-tag-repository.js";
import { humSchema } from "./schema.js";

const DEFAULT_BUSY_TIMEOUT_MS = 5000;

export interface OpenDatabaseOptions {
  /** SQLite file path or `":memory:"` for in-memory test databases. */
  readonly path: string;
  /** SQLite busy timeout in milliseconds. Defaults to 5000. */
  readonly busyTimeoutMs?: number | undefined;
  /** Automatically apply pending schema migrations on open. Defaults to true. */
  readonly autoMigrate?: boolean | undefined;
}

export interface DatabasePragmaState {
  readonly journalMode: string;
  readonly foreignKeys: boolean;
}

export interface ReadOnlySqlitePreparedStatement {
  all(...params: readonly (string | number)[]): unknown[];
}

export interface ReadOnlySqliteQueryClient {
  prepare(sql: string): ReadOnlySqlitePreparedStatement;
}

export interface HumDatabase {
  readonly accounts: AccountRepository;
  readonly profiles: ProfileRepository;
  readonly profileSettings: ProfileSettingsRepository;
  readonly tracks: TrackRepository;
  readonly browse: BrowseRepository;
  readonly search: SearchRepository;
  readonly libraryRoots: LibraryRootRepository;
  readonly tags: TagRepository;
  readonly smartPlaylists: SmartPlaylistRepository;
  readonly playlists: PlaylistRepository;
  readonly scanRuns: ScanRunRepository;
  readonly settings: SettingsRepository;
  readonly artwork: ArtworkRepository;
  readonly lyrics: LyricsRepository;
  readonly eq: EqRepository;
  readonly stats: StatsRepository;
  readonly home: HomeRepository;
  readonly metadataCleanup: MetadataCleanupRepository;
  readonly metadataEnrichment: MetadataEnrichmentRepository;
  readonly artistMedia: ArtistMediaRepository;
  readonly artistTopTracks: ArtistTopTracksRepository;
  readonly cleanVariants: CleanVariantRepository;
  readonly vibes: VibeAutoTagRepository;
  readonly djFeedback: DjFeedbackRepository;
  readonly feedbackNotes: FeedbackNotesRepository;
  /** Narrow read-only SQLite query seam for query engines such as `@hum/playlist-engine`. */
  readonly queryClient: ReadOnlySqliteQueryClient;
  migrate(): MigrationResult;
  getPragmaState(): DatabasePragmaState;
  verifyFtsIntegrity(): void;
  close(): void;
}

function readPragmaState(client: DatabaseSync): DatabasePragmaState {
  const journalRow = client.prepare("PRAGMA journal_mode").get();
  const fkRow = client.prepare("PRAGMA foreign_keys").get();
  const rawJournalMode = journalRow?.journal_mode;
  const journalMode = typeof rawJournalMode === "string" ? rawJournalMode.toLowerCase() : "unknown";
  const foreignKeys = fkRow?.foreign_keys === 1;
  return { journalMode, foreignKeys };
}

type NodeSqliteModule = {
  readonly DatabaseSync: new (path: string, options?: DatabaseSyncOptions) => DatabaseSync;
};

const nodeRequire = createRequire(import.meta.url);

function loadDatabaseSyncConstructor(): NodeSqliteModule["DatabaseSync"] {
  // Loaded via createRequire because `node:sqlite` is a scheme-only Node built-in
  // that Vite 5 / Vitest 2's static ESM resolver otherwise strips to bare `sqlite`.
  const sqliteMod = nodeRequire("node:sqlite") as NodeSqliteModule;
  return sqliteMod.DatabaseSync;
}

const OpenDatabaseOptionsSchema = z.strictObject({
  path: z.string().trim().min(1, "Database path must be non-empty"),
  busyTimeoutMs: z.int().nonnegative().max(60_000).optional(),
  autoMigrate: z.boolean().optional(),
});

function createReadOnlyQueryClient(client: DatabaseSync): ReadOnlySqliteQueryClient {
  return {
    prepare(sql: string): ReadOnlySqlitePreparedStatement {
      const trimmed = sql.trimStart();
      if (!/^SELECT\b/i.test(trimmed)) {
        throw new HumDatabaseError(
          "VALIDATION_ERROR",
          "Read-only queryClient only permits SELECT statements",
        );
      }
      const stmt = client.prepare(sql);
      return {
        all(...params: readonly (string | number)[]): unknown[] {
          return stmt.all(...params);
        },
      };
    },
  };
}

export function openHumDatabase(options: OpenDatabaseOptions): HumDatabase {
  const parsed = OpenDatabaseOptionsSchema.safeParse(options);
  if (!parsed.success) {
    throw new HumDatabaseError(
      "VALIDATION_ERROR",
      `Invalid openHumDatabase options: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    );
  }
  const busyTimeoutMs = parsed.data.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;
  const DatabaseSyncCtor = loadDatabaseSyncConstructor();
  const client = new DatabaseSyncCtor(parsed.data.path, {
    enableForeignKeyConstraints: true,
    timeout: busyTimeoutMs,
  });

  // Always enforce WAL mode and foreign key constraints per ADR 002 & coding-standards.md.
  client.exec("PRAGMA journal_mode = WAL;");
  client.exec("PRAGMA foreign_keys = ON;");
  client.exec("PRAGMA synchronous = NORMAL;");

  // Register deterministic primary-artist UDF backed by the canonical @hum/domain helper.
  client.function(
    "hum_primary_artist",
    { deterministic: true },
    (artist: SQLInputValue, albumArtist: SQLInputValue): string =>
      extractPrimaryArtist(
        typeof artist === "string" ? artist : null,
        typeof albumArtist === "string" ? albumArtist : null,
      ),
  );

  // Register deterministic live-recording UDF backed by the canonical @hum/domain helper.
  client.function(
    "hum_is_live_recording",
    { deterministic: true },
    (title: SQLInputValue, album: SQLInputValue): number =>
      isLiveRecordingTrack({
        title: typeof title === "string" ? title : "",
        album: typeof album === "string" ? album : null,
      })
        ? 1
        : 0,
  );

  // Register deterministic search-normalization UDF backed by the canonical @hum/domain helper.
  client.function("hum_normalize_search", { deterministic: true }, (raw: SQLInputValue): string =>
    typeof raw === "string" ? normalizeSearchText(raw) : "",
  );

  // Register deterministic canonical artist-key UDF backed by @hum/domain extractPrimaryArtist + normalizeArtistKey.
  client.function(
    "hum_artist_key",
    { deterministic: true },
    (artist: SQLInputValue, albumArtist: SQLInputValue): string => {
      const primary = extractPrimaryArtist(
        typeof artist === "string" ? artist : null,
        typeof albumArtist === "string" ? albumArtist : null,
      );
      return primary.length > 0 ? normalizeArtistKey(primary) : "";
    },
  );

  if (parsed.data.autoMigrate ?? true) {
    runMigrations(client);
  }

  const db = createNodeSQLiteDrizzle(client, humSchema);
  const queryClient = createReadOnlyQueryClient(client);
  const accounts = createAccountRepository(db, client);
  const profiles = createProfileRepository(db, client);
  const profileSettings = createProfileSettingsRepository(db);
  const tracks = createTrackRepository(db, client);
  const smartPlaylists = createSmartPlaylistRepository(db);
  const playlists = createPlaylistRepository(db, client);

  return {
    accounts,
    profiles,
    profileSettings,
    tracks,
    browse: createBrowseRepository(client),
    search: createSearchRepository({ db, rawClient: client, playlists, smartPlaylists }),
    libraryRoots: createLibraryRootRepository(db),
    tags: createTagRepository(db),
    smartPlaylists,
    playlists,
    scanRuns: createScanRunRepository(db),
    settings: createSettingsRepository(db, profileSettings),
    artwork: createArtworkRepository(db),
    lyrics: createLyricsRepository(db),
    eq: createEqRepository(db, client),
    stats: createStatsRepository(db, client, tracks),
    home: createHomeRepository(db, client),
    metadataCleanup: createMetadataCleanupRepository(client),
    metadataEnrichment: createMetadataEnrichmentRepository(db, client),
    artistMedia: createArtistMediaRepository(db, client),
    artistTopTracks: createArtistTopTracksRepository(db, client),
    cleanVariants: createCleanVariantRepository(db, client),
    vibes: createVibeAutoTagRepository(db, client),
    djFeedback: createDjFeedbackRepository(db),
    feedbackNotes: createFeedbackNotesRepository(db),
    queryClient,

    migrate(): MigrationResult {
      return runMigrations(client);
    },

    getPragmaState(): DatabasePragmaState {
      return readPragmaState(client);
    },

    verifyFtsIntegrity(): void {
      client.exec("INSERT INTO tracks_fts(tracks_fts) VALUES('integrity-check');");
    },

    close(): void {
      client.close();
    },
  };
}
