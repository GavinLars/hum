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
  type ReadOnlySqlitePreparedStatement,
  type ReadOnlySqliteQueryClient,
  openHumDatabase,
} from "./database.js";
export { HumDatabaseError, type HumDatabaseErrorCode } from "./errors.js";
export type { MigrationDefinition, MigrationResult } from "./migrations.js";
export type {
  AccountRepository,
  ActiveAccountSessionLookup,
  ConsumeInviteCodeAndCreateAccountInput,
  ConsumeInviteCodeResult,
  CreateAccountProfileInput,
  CreateAccountSessionInput,
  CreateDbInviteCodeInput,
  ProfileAuthRecord,
  RevokeSessionByIdOptions,
  RevokeSessionsOptions,
  SetProfileCredentialsInput,
} from "./repositories/account-repository.js";
export type {
  ApplyArtistMediaOverridePatch,
  ArtistMediaRecord,
  ArtistMediaRepository,
  OwnedArtistMediaProfile,
  OwnedSimilarArtistRecord,
  ReplaceSimilarArtistsInput,
  UpsertArtistMediaInput,
  UpsertEnrichedArtistMediaResult,
} from "./repositories/artist-media-repository.js";
export type {
  ArtistTopTracksCacheRecord,
  ArtistTopTracksRepository,
  ReplaceArtistTopTracksInput,
} from "./repositories/artist-top-tracks-repository.js";
export type { ArtworkRepository, UpsertArtworkInput } from "./repositories/artwork-repository.js";
export type {
  AlbumPage,
  ArtistPage,
  BrowseRepository,
  ListAlbumsInput,
  ListArtistAppearancesInput,
  ListArtistsInput,
  ListGenresInput,
} from "./repositories/browse-repository.js";
export type {
  CleanVariantRepository,
  ListExplicitReviewInput,
} from "./repositories/clean-variant-repository.js";
export type {
  DjFeedbackRepository,
  RecordDjFeedbackInput,
} from "./repositories/dj-feedback-repository.js";
export type {
  CreateListeningProfileInput,
  EqRepository,
  EstimateMissingAudioFeaturesOptions,
  TrackAudioAnalysisCounts,
  UpdateListeningProfilePatch,
  UpsertTrackAudioAnalysisInput,
  UpsertTrackEqOverrideInput,
} from "./repositories/eq-repository.js";
export type {
  FeedbackNotesRepository,
  ListFeedbackNotesOptions,
} from "./repositories/feedback-notes-repository.js";
export type { EditorialCollectionResult } from "./repositories/editorial-collections.js";
export type {
  GetEditorialCollectionInput,
  GetHomeShelvesInput,
  HomeRepository,
  HomeShelvesData,
} from "./repositories/home-repository.js";
export type { LyricsRepository, UpsertTrackLyricsInput } from "./repositories/lyrics-repository.js";
export type { MetadataCleanupRepository } from "./repositories/metadata-cleanup-repository.js";
export type {
  AlbumEnrichmentTarget,
  AlbumTrackPosition,
  ApplyAlbumEnrichmentInput,
  ApplyAlbumEnrichmentResult,
  ListAlbumTargetsInput,
  MetadataEnrichmentRepository,
} from "./repositories/metadata-enrichment-repository.js";
export type {
  AddPlaylistTracksOutcome,
  PlaylistDetail,
  PlaylistRepository,
  RemovePlaylistTrackResult,
} from "./repositories/playlist-repository.js";
export type {
  CreateDbProfileInput,
  ProfileRepository,
  ProfileSettingsRepository,
  UpdateDbProfileInput,
} from "./repositories/profile-repository.js";
export type {
  SearchRepository,
  UniversalSearchInput,
} from "./repositories/search-repository.js";
export type {
  GetRecapInput,
  RecordPlayEventResult,
  StatsRepository,
} from "./repositories/stats-repository.js";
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
export type { LiveRecordingCounts } from "./repositories/track-query-helpers.js";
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
export type {
  AutoTagTrackIdsOptions,
  VibeAutoTagRepository,
} from "./repositories/vibe-auto-tag-repository.js";
