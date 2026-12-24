import type {
  ArtistMediaSource,
  ArtistTopTrackCacheSource,
  AudioFeaturesSource,
  CamelotKey,
  CleanVariantKind,
  DjChapterKind,
  DjFeedbackEvent,
  FeedbackNoteCategory,
  FeedbackNoteStatus,
  PlaylistCoverPreset,
  PlaylistCoverStyle,
  Preference,
  ProfileAvatarColor,
  ProfileRole,
  SimilarArtistSource,
  SortDirection,
  SortField,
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
import { tracksTable } from "./schema-library.js";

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
    username: text("username"),
    passwordHash: text("password_hash"),
    role: text("role").$type<ProfileRole>().notNull().default("member"),
    disabledAt: text("disabled_at"),
  },
  (table) => [
    uniqueIndex("idx_profiles_name_nocase").on(sql`${table.name} COLLATE NOCASE`),
    uniqueIndex("idx_profiles_username_unique")
      .on(sql`${table.username} COLLATE NOCASE`)
      .where(sql`${table.username} IS NOT NULL`),
    check(
      "chk_profiles_avatar_color",
      sql`${table.avatarColor} IN ('indigo', 'emerald', 'rose', 'amber', 'sky', 'violet', 'teal', 'coral')`,
    ),
    check("chk_profiles_is_default", sql`${table.isDefault} IN (0, 1)`),
    check("chk_profiles_role", sql`${table.role} IN ('admin', 'member')`),
  ],
);

export const accountSessionsTable = sqliteTable(
  "account_sessions",
  {
    id: text("id").primaryKey(),
    profileId: text("profile_id")
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    deviceLabel: text("device_label").notNull().default("Unknown Device"),
    createdAt: text("created_at").notNull(),
    lastUsedAt: text("last_used_at").notNull(),
    revokedAt: text("revoked_at"),
  },
  (table) => [
    uniqueIndex("idx_account_sessions_token_hash").on(table.tokenHash),
    index("idx_account_sessions_profile_revoked").on(table.profileId, table.revokedAt),
  ],
);

export const inviteCodesTable = sqliteTable(
  "invite_codes",
  {
    id: text("id").primaryKey(),
    codeHash: text("code_hash").notNull(),
    codePrefix: text("code_prefix").notNull(),
    label: text("label").notNull().default(""),
    createdByProfileId: text("created_by_profile_id")
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    maxUses: integer("max_uses").notNull().default(1),
    usedCount: integer("used_count").notNull().default(0),
    expiresAt: text("expires_at"),
    revokedAt: text("revoked_at"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_invite_codes_code_hash").on(table.codeHash),
    index("idx_invite_codes_created_by_profile_id").on(table.createdByProfileId),
    check("chk_invite_codes_max_uses", sql`${table.maxUses} >= 1`),
    check("chk_invite_codes_used_count", sql`${table.usedCount} >= 0`),
    check("chk_invite_codes_used_lte_max", sql`${table.usedCount} <= ${table.maxUses}`),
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
    loudnessAnalyzed: integer("loudness_analyzed", { mode: "boolean" }).notNull().default(true),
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
    check("chk_track_audio_analysis_loudness_analyzed", sql`${table.loudnessAnalyzed} IN (0, 1)`),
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
    index("idx_play_events_profile_track_played_at").on(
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

export const djFeedbackTable = sqliteTable(
  "dj_feedback",
  {
    id: text("id").primaryKey(),
    profileId: text("profile_id")
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    chapterKind: text("chapter_kind").$type<DjChapterKind>().notNull(),
    vibeSlug: text("vibe_slug").$type<VibeId>(),
    artist: text("artist"),
    genre: text("genre"),
    trackId: text("track_id").references(() => tracksTable.id, { onDelete: "set null" }),
    event: text("event").$type<DjFeedbackEvent>().notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_dj_feedback_profile_created").on(table.profileId, table.createdAt),
    index("idx_dj_feedback_profile_chapter").on(table.profileId, table.chapterKind),
    index("idx_dj_feedback_track_id").on(table.trackId),
    check(
      "chk_dj_feedback_chapter_kind",
      sql`${table.chapterKind} IN ('heavy_rotation', 'time_of_day_vibe', 'rediscover_liked', 'energy_lift', 'artist_spotlight', 'genre_deep_dive', 'fresh_additions')`,
    ),
    check(
      "chk_dj_feedback_vibe_slug",
      sql`${table.vibeSlug} IS NULL OR ${table.vibeSlug} IN ('car', 'flight', 'focus', 'gym', 'late-night', 'chill', 'hype')`,
    ),
    check("chk_dj_feedback_event", sql`${table.event} IN ('completed', 'early_skip', 'pivot_set')`),
  ],
);

export const feedbackNotesTable = sqliteTable(
  "feedback_notes",
  {
    id: text("id").primaryKey(),
    profileId: text("profile_id")
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    category: text("category").$type<FeedbackNoteCategory>().notNull(),
    status: text("status").$type<FeedbackNoteStatus>().notNull().default("open"),
    body: text("body").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_feedback_notes_profile_status_created").on(
      table.profileId,
      table.status,
      sql`${table.createdAt} DESC`,
    ),
    check("chk_feedback_notes_category", sql`${table.category} IN ('bug', 'idea', 'thought')`),
    check("chk_feedback_notes_status", sql`${table.status} IN ('open', 'done')`),
  ],
);

export const artistMediaTable = sqliteTable(
  "artist_media",
  {
    artistKey: text("artist_key").primaryKey(),
    displayName: text("display_name").notNull(),
    bio: text("bio"),
    portraitPath: text("portrait_path"),
    heroImagePath: text("hero_image_path"),
    wordmarkPath: text("wordmark_path"),
    heroVideoPath: text("hero_video_path"),
    accentHex: text("accent_hex"),
    source: text("source").$type<ArtistMediaSource>().notNull().default("none"),
    manualOverride: integer("manual_override", { mode: "boolean" }).notNull().default(false),
    enrichedAt: text("enriched_at"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_artist_media_enriched_at").on(table.enrichedAt),
    check(
      "chk_artist_media_source",
      sql`${table.source} IN ('none', 'deezer', 'wikipedia', 'theaudiodb', 'mixed', 'manual')`,
    ),
    check("chk_artist_media_manual_override", sql`${table.manualOverride} IN (0, 1)`),
  ],
);

export const artistSimilarArtistsTable = sqliteTable(
  "artist_similar_artists",
  {
    artistKey: text("artist_key").notNull(),
    similarArtistKey: text("similar_artist_key").notNull(),
    score: real("score").notNull(),
    source: text("source").$type<SimilarArtistSource>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.artistKey, table.similarArtistKey] }),
    index("idx_artist_similar_artists_score").on(table.artistKey, sql`${table.score} DESC`),
    check("chk_artist_similar_artists_score", sql`${table.score} >= 0 AND ${table.score} <= 1`),
    check(
      "chk_artist_similar_artists_source",
      sql`${table.source} IN ('deezer', 'local_features', 'hybrid')`,
    ),
    check(
      "chk_artist_similar_artists_not_self",
      sql`${table.artistKey} != ${table.similarArtistKey}`,
    ),
  ],
);
