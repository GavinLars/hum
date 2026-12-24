import type {
  ArtworkMimeType,
  ContentRating,
  ContentRatingSource,
  LibraryRootKind,
  LyricsSource,
  LyricsStatus,
  Preference,
  ScanRunStatus,
  TrackTagSource,
  TrackVibeOverrideState,
  VibeId,
} from "@hum/domain";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const libraryRootsTable = sqliteTable(
  "library_roots",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    path: text("path").notNull(),
    kind: text("kind").$type<LibraryRootKind>().notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_library_roots_path").on(table.path),
    check("chk_library_roots_kind", sql`${table.kind} IN ('watched', 'uploads')`),
  ],
);

export const tracksTable = sqliteTable(
  "tracks",
  {
    id: text("id").primaryKey(),
    libraryRootId: text("library_root_id")
      .notNull()
      .references(() => libraryRootsTable.id, { onDelete: "cascade" }),
    relativePath: text("relative_path").notNull(),
    contentHash: text("content_hash").notNull(),
    codec: text("codec").notNull(),
    bitrateKbps: real("bitrate_kbps"),
    durationSeconds: real("duration_seconds").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    mtimeMs: real("mtime_ms").notNull(),
    title: text("title").notNull(),
    artist: text("artist"),
    album: text("album"),
    albumArtist: text("album_artist"),
    trackNumber: integer("track_number"),
    year: integer("year"),
    preference: text("preference").$type<Preference>().notNull().default("neutral"),
    playCount: integer("play_count").notNull().default(0),
    addedAt: text("added_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    missing: integer("missing", { mode: "boolean" }).notNull().default(false),
    artworkHash: text("artwork_hash"),
    lastPlayedAt: text("last_played_at"),
    discNumber: integer("disc_number"),
    contentRating: text("content_rating").$type<ContentRating>().notNull().default("unknown"),
    contentRatingSource: text("content_rating_source")
      .$type<ContentRatingSource>()
      .notNull()
      .default("unknown"),
  },
  (table) => [
    uniqueIndex("idx_tracks_root_relative_path").on(table.libraryRootId, table.relativePath),
    index("idx_tracks_content_hash").on(table.contentHash),
    index("idx_tracks_artwork_hash").on(table.artworkHash),
    index("idx_tracks_preference").on(table.preference),
    index("idx_tracks_added_at_id").on(table.addedAt, table.id),
    index("idx_tracks_title_id").on(sql`${table.title} COLLATE NOCASE`, table.id),
    index("idx_tracks_artist_id").on(sql`${table.artist} COLLATE NOCASE`, table.id),
    index("idx_tracks_album_nocase").on(sql`${table.album} COLLATE NOCASE`),
    index("idx_tracks_album_artist_nocase").on(sql`${table.albumArtist} COLLATE NOCASE`),
    index("idx_tracks_missing_album_artist").on(
      table.missing,
      sql`${table.album} COLLATE NOCASE`,
      sql`${table.artist} COLLATE NOCASE`,
    ),
    index("idx_tracks_play_count_id").on(table.playCount, table.id),
    index("idx_tracks_missing").on(table.missing),
    index("idx_tracks_content_rating").on(table.contentRating),
    check("chk_tracks_preference", sql`${table.preference} IN ('liked', 'neutral', 'disliked')`),
    check("chk_tracks_play_count", sql`${table.playCount} >= 0`),
    check("chk_tracks_size_bytes", sql`${table.sizeBytes} >= 0`),
    check("chk_tracks_duration_seconds", sql`${table.durationSeconds} >= 0`),
    check("chk_tracks_mtime_ms", sql`${table.mtimeMs} >= 0`),
    check(
      "chk_tracks_bitrate_kbps",
      sql`${table.bitrateKbps} IS NULL OR ${table.bitrateKbps} >= 0`,
    ),
    check("chk_tracks_track_number", sql`${table.trackNumber} IS NULL OR ${table.trackNumber} > 0`),
    check("chk_tracks_disc_number", sql`${table.discNumber} IS NULL OR ${table.discNumber} > 0`),
    check(
      "chk_tracks_year",
      sql`${table.year} IS NULL OR (${table.year} >= 1000 AND ${table.year} <= 9999)`,
    ),
    check("chk_tracks_missing", sql`${table.missing} IN (0, 1)`),
    check(
      "chk_tracks_content_rating",
      sql`${table.contentRating} IN ('explicit', 'clean', 'unknown')`,
    ),
    check(
      "chk_tracks_content_rating_source",
      sql`${table.contentRatingSource} IN ('tag', 'lyrics', 'manual', 'unknown')`,
    ),
  ],
);

export const trackGenresTable = sqliteTable(
  "track_genres",
  {
    trackId: text("track_id")
      .notNull()
      .references(() => tracksTable.id, { onDelete: "cascade" }),
    genre: text("genre").notNull(),
    genreNormalized: text("genre_normalized").notNull(),
    position: integer("position").notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.trackId, table.genreNormalized] }),
    index("idx_track_genres_normalized").on(table.genreNormalized),
  ],
);

export const tagsTable = sqliteTable(
  "tags",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [uniqueIndex("idx_tags_name").on(table.name)],
);

export const trackTagsTable = sqliteTable(
  "track_tags",
  {
    trackId: text("track_id")
      .notNull()
      .references(() => tracksTable.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => tagsTable.id, { onDelete: "cascade" }),
    createdAt: text("created_at").notNull(),
    source: text("source").$type<TrackTagSource>().notNull().default("manual"),
  },
  (table) => [
    primaryKey({ columns: [table.trackId, table.tagId] }),
    index("idx_track_tags_tag_id").on(table.tagId),
    check("chk_track_tags_source", sql`${table.source} IN ('manual', 'auto')`),
  ],
);

export const trackVibeOverridesTable = sqliteTable(
  "track_vibe_overrides",
  {
    trackId: text("track_id")
      .notNull()
      .references(() => tracksTable.id, { onDelete: "cascade" }),
    vibeSlug: text("vibe_slug").$type<VibeId>().notNull(),
    state: text("state").$type<TrackVibeOverrideState>().notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.trackId, table.vibeSlug] }),
    index("idx_track_vibe_overrides_vibe_state").on(table.vibeSlug, table.state),
    check(
      "chk_track_vibe_overrides_vibe_slug",
      sql`${table.vibeSlug} IN ('car', 'flight', 'focus', 'gym', 'late-night', 'chill', 'hype')`,
    ),
    check("chk_track_vibe_overrides_state", sql`${table.state} IN ('pinned', 'suppressed')`),
  ],
);

export const scanRunsTable = sqliteTable(
  "scan_runs",
  {
    id: text("id").primaryKey(),
    libraryRootIdsJson: text("library_root_ids_json").notNull(),
    status: text("status").$type<ScanRunStatus>().notNull(),
    startedAt: text("started_at").notNull(),
    finishedAt: text("finished_at"),
    addedCount: integer("added_count").notNull().default(0),
    updatedCount: integer("updated_count").notNull().default(0),
    missingCount: integer("missing_count").notNull().default(0),
    errorCount: integer("error_count").notNull().default(0),
    errorMessage: text("error_message"),
  },
  (table) => [
    index("idx_scan_runs_started_at").on(table.startedAt),
    check("chk_scan_runs_status", sql`${table.status} IN ('running', 'completed', 'failed')`),
    check(
      "chk_scan_runs_finished_at",
      sql`(${table.status} = 'running' AND ${table.finishedAt} IS NULL) OR (${table.status} IN ('completed', 'failed') AND ${table.finishedAt} IS NOT NULL)`,
    ),
    check(
      "chk_scan_runs_counts",
      sql`${table.addedCount} >= 0 AND ${table.updatedCount} >= 0 AND ${table.missingCount} >= 0 AND ${table.errorCount} >= 0`,
    ),
  ],
);

export const settingsTable = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const artworkTable = sqliteTable(
  "artwork",
  {
    hash: text("hash").primaryKey(),
    mimeType: text("mime_type").$type<ArtworkMimeType>().notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    check(
      "chk_artwork_mime_type",
      sql`${table.mimeType} IN ('image/jpeg', 'image/png', 'image/webp')`,
    ),
    check("chk_artwork_size_bytes", sql`${table.sizeBytes} > 0`),
  ],
);

export const trackLyricsTable = sqliteTable(
  "track_lyrics",
  {
    trackId: text("track_id")
      .primaryKey()
      .references(() => tracksTable.id, { onDelete: "cascade" }),
    source: text("source").$type<LyricsSource>(),
    plainLyrics: text("plain_lyrics"),
    syncedLrc: text("synced_lrc"),
    status: text("status").$type<LyricsStatus>().notNull(),
    fetchedAt: text("fetched_at").notNull(),
    syncOffsetMs: integer("sync_offset_ms").notNull().default(0),
  },
  (table) => [
    check(
      "chk_track_lyrics_source",
      sql`${table.source} IS NULL OR ${table.source} IN ('embedded', 'sidecar', 'lrclib', 'manual')`,
    ),
    check("chk_track_lyrics_status", sql`${table.status} IN ('found', 'not_found')`),
    check(
      "chk_track_lyrics_state",
      sql`(${table.status} = 'not_found' AND ${table.source} IS NULL AND ${table.plainLyrics} IS NULL AND ${table.syncedLrc} IS NULL) OR (${table.status} = 'found' AND ${table.source} IS NOT NULL AND (${table.plainLyrics} IS NOT NULL OR ${table.syncedLrc} IS NOT NULL))`,
    ),
    check(
      "chk_track_lyrics_sync_offset_ms",
      sql`${table.syncOffsetMs} >= -5000 AND ${table.syncOffsetMs} <= 5000`,
    ),
  ],
);
