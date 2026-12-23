import type {
  ArtistTopTrackCacheSource,
  ArtworkMimeType,
  AudioFeaturesSource,
  CamelotKey,
  CleanVariantKind,
  ContentRating,
  ContentRatingSource,
  LibraryRootKind,
  LyricsSource,
  LyricsStatus,
  PlaylistCoverPreset,
  PlaylistCoverStyle,
  Preference,
  ProfileAvatarColor,
  ScanRunStatus,
  SortDirection,
  SortField,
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

export const profilesTable = sqliteTable(
  "profiles",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    avatarColor: text("avatar_color").$type<ProfileAvatarColor>().notNull().default("indigo"),
    pinHash: text("pin_hash"),
    isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_profiles_name_nocase").on(sql`${table.name} COLLATE NOCASE`),
    check(
      "chk_profiles_avatar_color",
      sql`${table.avatarColor} IN ('indigo', 'emerald', 'rose', 'amber', 'sky', 'violet', 'teal', 'coral')`,
    ),
    check("chk_profiles_is_default", sql`${table.isDefault} IN (0, 1)`),
  ],
);

export const profileTrackPreferencesTable = sqliteTable(
  "profile_track_preferences",
  {
    profileId: text("profile_id")
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    trackId: text("track_id")
      .notNull()
      .references(() => tracksTable.id, { onDelete: "cascade" }),
    preference: text("preference").$type<Preference>().notNull().default("neutral"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.profileId, table.trackId] }),
    index("idx_profile_track_preferences_track_id").on(table.trackId),
    index("idx_profile_track_preferences_profile_pref").on(table.profileId, table.preference),
    check(
      "chk_profile_track_preferences_preference",
      sql`${table.preference} IN ('liked', 'neutral', 'disliked')`,
    ),
  ],
);

export const profileSettingsTable = sqliteTable(
  "profile_settings",
  {
    profileId: text("profile_id")
      .primaryKey()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    familyMode: integer("family_mode", { mode: "boolean" }).notNull().default(false),
    hideLiveRecordings: integer("hide_live_recordings", { mode: "boolean" })
      .notNull()
      .default(false),
    crossfadeSeconds: integer("crossfade_seconds").notNull().default(0),
    smartCrossfade: integer("smart_crossfade", { mode: "boolean" }).notNull().default(true),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check("chk_profile_settings_family_mode", sql`${table.familyMode} IN (0, 1)`),
    check("chk_profile_settings_hide_live_recordings", sql`${table.hideLiveRecordings} IN (0, 1)`),
    check(
      "chk_profile_settings_crossfade_seconds",
      sql`${table.crossfadeSeconds} >= 0 AND ${table.crossfadeSeconds} <= 10`,
    ),
    check("chk_profile_settings_smart_crossfade", sql`${table.smartCrossfade} IN (0, 1)`),
  ],
);

export const smartPlaylistsTable = sqliteTable(
  "smart_playlists",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    ruleGroupJson: text("rule_group_json").notNull(),
    sortField: text("sort_field").$type<SortField>().notNull(),
    sortDirection: text("sort_direction").$type<SortDirection>().notNull(),
    trackLimit: integer("track_limit"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    profileId: text("profile_id")
      .notNull()
      .default("default")
      .references(() => profilesTable.id, { onDelete: "cascade" }),
  },
  (table) => [
    uniqueIndex("idx_smart_playlists_profile_name_nocase").on(
      table.profileId,
      sql`${table.name} COLLATE NOCASE`,
    ),
    check(
      "chk_smart_playlists_sort_field",
      sql`${table.sortField} IN ('addedAt', 'playCount', 'title', 'artist', 'random')`,
    ),
    check("chk_smart_playlists_sort_direction", sql`${table.sortDirection} IN ('asc', 'desc')`),
    check(
      "chk_smart_playlists_track_limit",
      sql`${table.trackLimit} IS NULL OR ${table.trackLimit} > 0`,
    ),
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
  ],
);

export const listeningProfilesTable = sqliteTable(
  "listening_profiles",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    isBuiltIn: integer("is_built_in", { mode: "boolean" }).notNull().default(false),
    hz60: real("hz_60").notNull().default(0),
    hz230: real("hz_230").notNull().default(0),
    hz910: real("hz_910").notNull().default(0),
    hz3600: real("hz_3600").notNull().default(0),
    hz14000: real("hz_14000").notNull().default(0),
    preampDb: real("preamp_db").notNull().default(0),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    profileId: text("profile_id")
      .notNull()
      .default("default")
      .references(() => profilesTable.id, { onDelete: "cascade" }),
  },
  (table) => [
    uniqueIndex("idx_listening_profiles_profile_name").on(
      table.profileId,
      sql`${table.name} COLLATE NOCASE`,
    ),
    check("chk_listening_profiles_is_built_in", sql`${table.isBuiltIn} IN (0, 1)`),
    check("chk_listening_profiles_hz_60", sql`${table.hz60} >= -12 AND ${table.hz60} <= 12`),
    check("chk_listening_profiles_hz_230", sql`${table.hz230} >= -12 AND ${table.hz230} <= 12`),
    check("chk_listening_profiles_hz_910", sql`${table.hz910} >= -12 AND ${table.hz910} <= 12`),
    check("chk_listening_profiles_hz_3600", sql`${table.hz3600} >= -12 AND ${table.hz3600} <= 12`),
    check(
      "chk_listening_profiles_hz_14000",
      sql`${table.hz14000} >= -12 AND ${table.hz14000} <= 12`,
    ),
    check(
      "chk_listening_profiles_preamp_db",
      sql`${table.preampDb} >= -12 AND ${table.preampDb} <= 12`,
    ),
  ],
);

export const trackEqOverridesTable = sqliteTable(
  "track_eq_overrides",
  {
    profileId: text("profile_id")
      .notNull()
      .default("default")
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    trackId: text("track_id")
      .notNull()
      .references(() => tracksTable.id, { onDelete: "cascade" }),
    hz60: real("hz_60").notNull().default(0),
    hz230: real("hz_230").notNull().default(0),
    hz910: real("hz_910").notNull().default(0),
    hz3600: real("hz_3600").notNull().default(0),
    hz14000: real("hz_14000").notNull().default(0),
    preampDb: real("preamp_db").notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.profileId, table.trackId] }),
    index("idx_track_eq_overrides_track_id").on(table.trackId),
    check("chk_track_eq_overrides_hz_60", sql`${table.hz60} >= -12 AND ${table.hz60} <= 12`),
    check("chk_track_eq_overrides_hz_230", sql`${table.hz230} >= -12 AND ${table.hz230} <= 12`),
    check("chk_track_eq_overrides_hz_910", sql`${table.hz910} >= -12 AND ${table.hz910} <= 12`),
    check("chk_track_eq_overrides_hz_3600", sql`${table.hz3600} >= -12 AND ${table.hz3600} <= 12`),
    check(
      "chk_track_eq_overrides_hz_14000",
      sql`${table.hz14000} >= -12 AND ${table.hz14000} <= 12`,
    ),
    check(
      "chk_track_eq_overrides_preamp_db",
      sql`${table.preampDb} >= -12 AND ${table.preampDb} <= 12`,
    ),
  ],
);

export const trackAudioAnalysisTable = sqliteTable(
  "track_audio_analysis",
  {
    trackId: text("track_id")
      .primaryKey()
      .references(() => tracksTable.id, { onDelete: "cascade" }),
    integratedLufs: real("integrated_lufs").notNull(),
    recommendedPreampDb: real("recommended_preamp_db").notNull(),
    hz60: real("hz60").notNull(),
    hz230: real("hz230").notNull(),
    hz910: real("hz910").notNull(),
    hz3600: real("hz3600").notNull(),
    hz14000: real("hz14000").notNull(),
    analyzedAt: text("analyzed_at").notNull(),
    bpm: real("bpm"),
    musicalKey: text("musical_key").$type<CamelotKey>(),
    energy: real("energy"),
    valence: real("valence"),
    introSilenceMs: integer("intro_silence_ms"),
    outroSilenceMs: integer("outro_silence_ms"),
    featuresSource: text("features_source").$type<AudioFeaturesSource>(),
  },
  (table) => [
    index("idx_track_audio_analysis_features_source").on(table.featuresSource),
    check(
      "chk_track_audio_analysis_recommended_preamp_db",
      sql`${table.recommendedPreampDb} >= -6 AND ${table.recommendedPreampDb} <= 6`,
    ),
    check("chk_track_audio_analysis_hz60", sql`${table.hz60} >= -3.5 AND ${table.hz60} <= 3.5`),
    check("chk_track_audio_analysis_hz230", sql`${table.hz230} >= -3.5 AND ${table.hz230} <= 3.5`),
    check("chk_track_audio_analysis_hz910", sql`${table.hz910} >= -3.5 AND ${table.hz910} <= 3.5`),
    check(
      "chk_track_audio_analysis_hz3600",
      sql`${table.hz3600} >= -3.5 AND ${table.hz3600} <= 3.5`,
    ),
    check(
      "chk_track_audio_analysis_hz14000",
      sql`${table.hz14000} >= -3.5 AND ${table.hz14000} <= 3.5`,
    ),
    check("chk_track_audio_analysis_bpm", sql`${table.bpm} IS NULL OR ${table.bpm} > 0`),
    check(
      "chk_track_audio_analysis_musical_key",
      sql`${table.musicalKey} IS NULL OR ${table.musicalKey} IN ('1A', '2A', '3A', '4A', '5A', '6A', '7A', '8A', '9A', '10A', '11A', '12A', '1B', '2B', '3B', '4B', '5B', '6B', '7B', '8B', '9B', '10B', '11B', '12B')`,
    ),
    check(
      "chk_track_audio_analysis_energy",
      sql`${table.energy} IS NULL OR (${table.energy} >= 0 AND ${table.energy} <= 1)`,
    ),
    check(
      "chk_track_audio_analysis_valence",
      sql`${table.valence} IS NULL OR (${table.valence} >= 0 AND ${table.valence} <= 1)`,
    ),
    check(
      "chk_track_audio_analysis_intro_silence_ms",
      sql`${table.introSilenceMs} IS NULL OR ${table.introSilenceMs} >= 0`,
    ),
    check(
      "chk_track_audio_analysis_outro_silence_ms",
      sql`${table.outroSilenceMs} IS NULL OR ${table.outroSilenceMs} >= 0`,
    ),
    check(
      "chk_track_audio_analysis_features_source",
      sql`${table.featuresSource} IS NULL OR ${table.featuresSource} IN ('heuristic', 'python_dsp')`,
    ),
  ],
);

export const playEventsTable = sqliteTable(
  "play_events",
  {
    id: text("id").primaryKey(),
    trackId: text("track_id")
      .notNull()
      .references(() => tracksTable.id, { onDelete: "cascade" }),
    playedAt: text("played_at").notNull(),
    listenedSeconds: real("listened_seconds").notNull(),
    completed: integer("completed", { mode: "boolean" }).notNull().default(false),
    profileId: text("profile_id")
      .notNull()
      .default("default")
      .references(() => profilesTable.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("idx_play_events_played_at").on(table.playedAt),
    index("idx_play_events_track_id").on(table.trackId),
    index("idx_play_events_profile_played_at").on(table.profileId, table.playedAt),
    index("idx_play_events_profile_track_played").on(
      table.profileId,
      table.trackId,
      table.playedAt,
    ),
    check("chk_play_events_listened_seconds", sql`${table.listenedSeconds} > 0`),
    check("chk_play_events_completed", sql`${table.completed} IN (0, 1)`),
  ],
);

export const playlistsTable = sqliteTable(
  "playlists",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    coverStyle: text("cover_style").$type<PlaylistCoverStyle>().notNull().default("mosaic"),
    coverPreset: text("cover_preset").$type<PlaylistCoverPreset>(),
    coverImageHash: text("cover_image_hash"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    profileId: text("profile_id")
      .notNull()
      .default("default")
      .references(() => profilesTable.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("idx_playlists_profile_id").on(table.profileId),
    check(
      "chk_playlists_cover_style",
      sql`${table.coverStyle} IN ('mosaic', 'gradient', 'custom')`,
    ),
    check(
      "chk_playlists_cover_preset",
      sql`${table.coverPreset} IS NULL OR ${table.coverPreset} IN ('sunset', 'ocean', 'midnight', 'emerald', 'rose', 'amber', 'violet', 'slate')`,
    ),
    check(
      "chk_playlists_gradient_preset",
      sql`${table.coverStyle} != 'gradient' OR ${table.coverPreset} IS NOT NULL`,
    ),
    check(
      "chk_playlists_custom_image",
      sql`${table.coverStyle} != 'custom' OR ${table.coverImageHash} IS NOT NULL`,
    ),
  ],
);

export const playlistTracksTable = sqliteTable(
  "playlist_tracks",
  {
    playlistId: text("playlist_id")
      .notNull()
      .references(() => playlistsTable.id, { onDelete: "cascade" }),
    trackId: text("track_id")
      .notNull()
      .references(() => tracksTable.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    addedAt: text("added_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.playlistId, table.trackId] }),
    index("idx_playlist_tracks_playlist_position").on(table.playlistId, table.position),
    index("idx_playlist_tracks_track_id").on(table.trackId),
    check("chk_playlist_tracks_position", sql`${table.position} >= 0`),
  ],
);

export const artistTopTracksTable = sqliteTable(
  "artist_top_tracks",
  {
    artistKey: text("artist_key").notNull(),
    rank: integer("rank").notNull(),
    trackTitleNormalized: text("track_title_normalized").notNull(),
    rawTitle: text("raw_title").notNull(),
    source: text("source").$type<ArtistTopTrackCacheSource>().notNull(),
    fetchedAt: text("fetched_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.artistKey, table.rank] }),
    index("idx_artist_top_tracks_artist_fetched").on(table.artistKey, table.fetchedAt),
    check("chk_artist_top_tracks_rank", sql`${table.rank} >= 0`),
    check(
      "chk_artist_top_tracks_source",
      sql`${table.source} IN ('deezer', 'listenbrainz', 'not_found')`,
    ),
    check(
      "chk_artist_top_tracks_state",
      sql`(${table.source} = 'not_found' AND ${table.rank} = 0 AND ${table.trackTitleNormalized} = '' AND ${table.rawTitle} = '') OR (${table.source} IN ('deezer', 'listenbrainz') AND ${table.rank} >= 1 AND ${table.trackTitleNormalized} != '' AND ${table.rawTitle} != '')`,
    ),
  ],
);

export const cleanVariantsTable = sqliteTable(
  "clean_variants",
  {
    trackId: text("track_id")
      .primaryKey()
      .references(() => tracksTable.id, { onDelete: "cascade" }),
    kind: text("kind").$type<CleanVariantKind>().notNull(),
    linkedTrackId: text("linked_track_id").references(() => tracksTable.id, {
      onDelete: "cascade",
    }),
    generatedAudioPath: text("generated_audio_path"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_clean_variants_linked_track_id").on(table.linkedTrackId),
    check("chk_clean_variants_kind", sql`${table.kind} IN ('linked_track', 'generated_audio')`),
    check(
      "chk_clean_variants_payload",
      sql`(${table.kind} = 'linked_track' AND ${table.linkedTrackId} IS NOT NULL AND ${table.linkedTrackId} != ${table.trackId} AND ${table.generatedAudioPath} IS NULL) OR (${table.kind} = 'generated_audio' AND ${table.generatedAudioPath} IS NOT NULL AND TRIM(${table.generatedAudioPath}) != '' AND ${table.linkedTrackId} IS NULL)`,
    ),
  ],
);

export const metadataCleanupBatchesTable = sqliteTable(
  "metadata_cleanup_batches",
  {
    id: text("id").primaryKey(),
    summary: text("summary").notNull(),
    beforeJson: text("before_json").notNull(),
    appliedAt: text("applied_at").notNull(),
  },
  (table) => [index("idx_metadata_cleanup_batches_applied_at").on(table.appliedAt)],
);

export const humSchema = {
  libraryRootsTable,
  tracksTable,
  trackGenresTable,
  tagsTable,
  trackTagsTable,
  trackVibeOverridesTable,
  profilesTable,
  profileTrackPreferencesTable,
  profileSettingsTable,
  smartPlaylistsTable,
  playlistsTable,
  playlistTracksTable,
  scanRunsTable,
  settingsTable,
  artworkTable,
  trackLyricsTable,
  listeningProfilesTable,
  trackEqOverridesTable,
  trackAudioAnalysisTable,
  playEventsTable,
  artistTopTracksTable,
  cleanVariantsTable,
  metadataCleanupBatchesTable,
};

export type HumSchema = typeof humSchema;
