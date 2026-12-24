import os from "node:os";
import path from "node:path";
import type { HumDatabase } from "@hum/db";
import {
  type AudioMetadataReader,
  type LibraryIndexer,
  createArtistMediaStore,
  createArtworkCache,
  createLibraryIndexer,
} from "@hum/library-indexer";
import { type MediaStreamer, createMediaStreamer } from "@hum/media-streamer";
import { type PlaylistEngine, createPlaylistEngine } from "@hum/playlist-engine";
import { Hono } from "hono";
import {
  type AccountAuthConfig,
  type AccountAuthService,
  createAccountAuthService,
} from "./account-auth.js";
import type {
  ArtistMediaFetchLike,
  ArtistMediaFetcher,
  ArtistMediaSleepFn,
} from "./artist-media-fetcher.js";
import { type ArtistMediaService, createArtistMediaService } from "./artist-media-service.js";
import type {
  ArtistPopularityFetcher,
  PopularityFetchLike,
  PopularitySleepFn,
} from "./artist-popularity-fetcher.js";
import {
  type ArtistTopTracksService,
  createArtistTopTracksService,
} from "./artist-top-tracks-service.js";
import { type AudioAnalysisRunner, createAudioAnalysisRunner } from "./audio-analysis-runner.js";
import {
  type CleanReleaseFetchLike,
  type CleanReleaseFinder,
  type CleanReleaseSleepFn,
  createCleanReleaseFinder,
} from "./clean-release-finder.js";
import { handleApiError } from "./errors.js";
import {
  type LyricsFetchLike,
  type LyricsResolver,
  createLyricsResolver,
} from "./lyrics-resolver.js";
import {
  type MetadataEnricher,
  type MetadataEnricherFetchLike,
  type MetadataEnricherSleepFn,
  createMetadataEnricher,
} from "./metadata-enricher.js";
import { type ProfileSessionService, createProfileSessionService } from "./profile-session.js";
import type { SlidingWindowRateLimiterOptions } from "./rate-limit.js";
import { createAdminAccountRoutes } from "./routes/admin-accounts.js";
import { createAdminTranscodeCacheRoutes } from "./routes/admin-transcode-cache.js";
import { createArtistMediaRoutes } from "./routes/artist-media.js";
import { createArtworkRoutes } from "./routes/artwork.js";
import { createAuthRoutes } from "./routes/auth.js";
import { createBrowseRoutes } from "./routes/browse.js";
import { createDjRoutes } from "./routes/dj.js";
import { createEqRoutes } from "./routes/eq.js";
import { createFamilyModeRoutes } from "./routes/family-mode.js";
import { createFeedbackNotesRoutes } from "./routes/feedback-notes.js";
import { createHomeRoutes } from "./routes/home.js";
import { createLibraryRoutes } from "./routes/library.js";
import { createMetadataCleanupRoutes } from "./routes/metadata-cleanup.js";
import { createMetadataRoutes } from "./routes/metadata.js";
import { createPlaylistRoutes } from "./routes/playlists.js";
import { createProfileRoutes } from "./routes/profiles.js";
import { createQueueRoutes } from "./routes/queue.js";
import { createRadioRoutes } from "./routes/radio.js";
import { createSearchRoutes } from "./routes/search.js";
import { createSettingsRoutes } from "./routes/settings.js";
import { createSmartPlaylistRoutes } from "./routes/smart-playlists.js";
import { createStatsRoutes } from "./routes/stats.js";
import { createTagRoutes } from "./routes/tags.js";
import { createTrackRoutes } from "./routes/tracks.js";
import { createVibesRoutes } from "./routes/vibes.js";
import { createStaticAssetsMiddleware } from "./static-assets.js";
import {
  type TranscodePrewarmRunner,
  createTranscodePrewarmRunner,
} from "./transcode-prewarm-runner.js";
import { type WatcherManager, createWatcherManager } from "./watcher-manager.js";

export const SERVER_VERSION = "0.1.0";

export interface CreateServerAppOptions {
  readonly db: HumDatabase;
  readonly auth?: Omit<AccountAuthConfig, "db"> | undefined;
  readonly indexer?: LibraryIndexer | undefined;
  readonly playlistEngine?: PlaylistEngine | undefined;
  readonly mediaStreamer?: MediaStreamer | undefined;
  readonly lyricsResolver?: LyricsResolver | undefined;
  /** Optional fetch implementation override for LRCLIB lookups (used in tests). */
  readonly lrclibFetch?: LyricsFetchLike | undefined;
  /** Optional LRCLIB HTTP timeout in milliseconds. */
  readonly lrclibTimeoutMs?: number | undefined;
  readonly metadataEnricher?: MetadataEnricher | undefined;
  /** Optional fetch implementation override for MusicBrainz lookups (used in tests). */
  readonly musicBrainzFetch?: MetadataEnricherFetchLike | undefined;
  /** Optional minimum interval between MusicBrainz requests in ms (defaults to 1100ms). */
  readonly musicBrainzMinIntervalMs?: number | undefined;
  /** Optional MusicBrainz HTTP timeout in milliseconds. */
  readonly musicBrainzTimeoutMs?: number | undefined;
  /** Optional sleep override for MusicBrainz rate-limiting (used in tests). */
  readonly musicBrainzSleep?: MetadataEnricherSleepFn | undefined;
  readonly artistTopTracksService?: ArtistTopTracksService | undefined;
  readonly artistPopularityFetcher?: ArtistPopularityFetcher | undefined;
  readonly artistMediaService?: ArtistMediaService | undefined;
  readonly artistMediaFetcher?: ArtistMediaFetcher | undefined;
  /** Optional directory for cached ArtistMedia assets (`data/artist-media/`). */
  readonly artistMediaDir?: string | undefined;
  /** Optional max image size in bytes for ArtistMedia downloads/uploads. */
  readonly maxArtistImageBytes?: number | undefined;
  /** Optional max hero video size in bytes for ArtistMedia uploads. */
  readonly maxArtistVideoBytes?: number | undefined;
  /** Optional fetch implementation override for ArtistMedia enrichment (used in tests). */
  readonly artistMediaFetch?: ArtistMediaFetchLike | undefined;
  /** Optional per-request timeout in ms for ArtistMedia enrichment. */
  readonly artistMediaTimeoutMs?: number | undefined;
  /** Optional minimum interval between ArtistMedia requests in ms (used in tests). */
  readonly artistMediaMinIntervalMs?: number | undefined;
  /** Optional retry cap for ArtistMedia requests (used in tests). */
  readonly artistMediaMaxRetries?: number | undefined;
  /** Optional sleep override for ArtistMedia rate-limiting/backoff (used in tests). */
  readonly artistMediaSleep?: ArtistMediaSleepFn | undefined;
  /** Optional fetch implementation override for Deezer/ListenBrainz popularity lookups (used in tests). */
  readonly popularityFetch?: PopularityFetchLike | undefined;
  /** Optional minimum interval between popularity API requests in ms (used in tests). */
  readonly popularityMinIntervalMs?: number | undefined;
  /** Optional per-request timeout in ms for popularity API requests. */
  readonly popularityTimeoutMs?: number | undefined;
  /** Optional retry cap for popularity API requests (used in tests). */
  readonly popularityMaxRetries?: number | undefined;
  /** Optional sleep override for popularity API backoff (used in tests). */
  readonly popularitySleep?: PopularitySleepFn | undefined;
  /** Optional metadata reader override passed to default LibraryIndexer. */
  readonly readMetadata?: AudioMetadataReader | undefined;
  /** Optional max upload size in bytes passed to default LibraryIndexer. */
  readonly maxUploadBytes?: number | undefined;
  /** Optional directory for deduplicated embedded artwork cache passed to default LibraryIndexer. */
  readonly artworkCacheDir?: string | undefined;
  /** Optional max embedded artwork size in bytes passed to default LibraryIndexer. */
  readonly maxArtworkBytes?: number | undefined;
  /** Optional transcode cache directory passed to default MediaStreamer. */
  readonly transcodeCacheDir?: string | undefined;
  /** Optional directory for app-managed CleanVariant audio files (`data/clean-variants/`). */
  readonly cleanVariantsDir?: string | undefined;
  /** Optional CleanReleaseFinder override (used in tests). */
  readonly cleanReleaseFinder?: CleanReleaseFinder | undefined;
  /** Optional fetch implementation override for CleanReleaseFinder lookups (used in tests). */
  readonly cleanReleaseFetch?: CleanReleaseFetchLike | undefined;
  /** Optional per-request timeout in ms for CleanReleaseFinder lookups. */
  readonly cleanReleaseTimeoutMs?: number | undefined;
  /** Optional minimum interval between CleanReleaseFinder requests in ms (used in tests). */
  readonly cleanReleaseMinIntervalMs?: number | undefined;
  /** Optional sleep override for CleanReleaseFinder backoff (used in tests). */
  readonly cleanReleaseSleep?: CleanReleaseSleepFn | undefined;
  /** Optional max bytes retained in the default MediaStreamer transcode cache. */
  readonly transcodeCacheMaxBytes?: number | undefined;
  /** Optional concurrency for background TranscodePrewarmRunner workers (defaults to 2). */
  readonly transcodePrewarmConcurrency?: number | undefined;
  /** Optional FFmpeg path passed to default MediaStreamer. */
  readonly ffmpegPath?: string | undefined;
  /** Optional clock override for deterministic PIN rate-limiting tests. */
  readonly profileSessionNow?: (() => number) | undefined;
  /** Optional rate-limit override for `POST /api/tracks/:id/prewarm` (used in tests). */
  readonly prewarmRateLimit?: SlidingWindowRateLimiterOptions | undefined;
  /** Optional directory containing built `apps/web` static PWA assets. */
  readonly staticAssetsDir?: string | undefined;
  /** Automatically watch & scan `watched` LibraryRoots when created. Defaults to false in unit app instances, true in `startServer`. */
  readonly autoWatch?: boolean | undefined;
}

export interface HumServerApp {
  readonly app: Hono;
  readonly db: HumDatabase;
  readonly auth: AccountAuthService;
  readonly profileSession: ProfileSessionService;
  readonly indexer: LibraryIndexer;
  readonly playlistEngine: PlaylistEngine;
  readonly mediaStreamer: MediaStreamer;
  readonly transcodePrewarmRunner: TranscodePrewarmRunner;
  readonly audioAnalysisRunner: AudioAnalysisRunner;
  readonly lyricsResolver: LyricsResolver;
  readonly metadataEnricher: MetadataEnricher;
  readonly artistMediaService: ArtistMediaService;
  readonly artistTopTracksService: ArtistTopTracksService;
  readonly cleanReleaseFinder: CleanReleaseFinder;
  readonly watcherManager: WatcherManager;
}

export function createServerApp(options: CreateServerAppOptions): HumServerApp {
  const db = options.db;
  const auth = createAccountAuthService({
    db,
    ...options.auth,
  });
  const profileSession = createProfileSessionService({
    db,
    secureCookies: options.auth?.secureCookies,
    now: options.profileSessionNow ?? options.auth?.now,
  });
  const artworkCacheDir = options.artworkCacheDir ?? path.join(os.tmpdir(), "hum-artwork-cache");
  const artworkCache = createArtworkCache({
    cacheDir: artworkCacheDir,
    maxArtworkBytes: options.maxArtworkBytes,
  });
  const artistMediaDir = options.artistMediaDir ?? path.join(os.tmpdir(), "hum-artist-media");
  const artistMediaStore = createArtistMediaStore({
    mediaDir: artistMediaDir,
    maxImageBytes: options.maxArtistImageBytes,
    maxVideoBytes: options.maxArtistVideoBytes,
  });
  const indexer =
    options.indexer ??
    createLibraryIndexer({
      store: {
        tracks: db.tracks,
        libraryRoots: db.libraryRoots,
        scanRuns: db.scanRuns,
        artwork: db.artwork,
        settings: db.settings,
      },
      readMetadata: options.readMetadata,
      maxUploadBytes: options.maxUploadBytes,
      artworkCacheDir,
      maxArtworkBytes: options.maxArtworkBytes,
    });
  const playlistEngine =
    options.playlistEngine ??
    createPlaylistEngine({
      sqlite: db.queryClient,
    });
  const mediaStreamer =
    options.mediaStreamer ??
    createMediaStreamer({
      libraryRoots: (id) => db.libraryRoots.getById(id),
      cacheDir: options.transcodeCacheDir,
      cleanVariantsDir: options.cleanVariantsDir,
      maxCacheBytes: options.transcodeCacheMaxBytes,
      ffmpegPath: options.ffmpegPath,
    });
  const transcodePrewarmRunner = createTranscodePrewarmRunner({
    db,
    mediaStreamer,
    concurrency: options.transcodePrewarmConcurrency,
  });
  const audioAnalysisRunner = createAudioAnalysisRunner({
    db,
    mediaStreamer,
  });
  const lyricsResolver =
    options.lyricsResolver ??
    createLyricsResolver({
      db,
      serverVersion: SERVER_VERSION,
      fetchImpl: options.lrclibFetch,
      lrclibTimeoutMs: options.lrclibTimeoutMs,
    });
  const metadataEnricher =
    options.metadataEnricher ??
    createMetadataEnricher({
      db,
      serverVersion: SERVER_VERSION,
      fetchImpl: options.musicBrainzFetch,
      minRequestIntervalMs: options.musicBrainzMinIntervalMs,
      timeoutMs: options.musicBrainzTimeoutMs,
      sleep: options.musicBrainzSleep,
    });
  const artistMediaService =
    options.artistMediaService ??
    createArtistMediaService({
      db,
      store: artistMediaStore,
      serverVersion: SERVER_VERSION,
      fetcher: options.artistMediaFetcher,
      fetchImpl: options.artistMediaFetch,
      timeoutMs: options.artistMediaTimeoutMs,
      minIntervalMs: options.artistMediaMinIntervalMs,
      maxRetries: options.artistMediaMaxRetries,
      sleep: options.artistMediaSleep,
    });
  const artistTopTracksService =
    options.artistTopTracksService ??
    createArtistTopTracksService({
      db,
      serverVersion: SERVER_VERSION,
      fetcher: options.artistPopularityFetcher,
      fetchImpl: options.popularityFetch,
      timeoutMs: options.popularityTimeoutMs,
      deezerMinIntervalMs: options.popularityMinIntervalMs,
      listenBrainzMinIntervalMs: options.popularityMinIntervalMs,
      maxRetries: options.popularityMaxRetries,
      sleep: options.popularitySleep,
    });
  const cleanReleaseFinder =
    options.cleanReleaseFinder ??
    createCleanReleaseFinder({
      serverVersion: SERVER_VERSION,
      fetchImpl: options.cleanReleaseFetch,
      timeoutMs: options.cleanReleaseTimeoutMs,
      minIntervalMs: options.cleanReleaseMinIntervalMs,
      sleep: options.cleanReleaseSleep,
    });
  const autoWatch = options.autoWatch ?? false;
  const watcherManager = createWatcherManager({
    db,
    indexer,
    onScanComplete: (_rootId, scanRun) => {
      if (scanRun.addedCount > 0) {
        try {
          db.eq.estimateMissingAudioFeatures();
          db.vibes.autoTagLibrary({ onlyUntagged: true });
        } catch (err) {
          console.error(
            `[hum vibes] Auto-tag after scan failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        if (autoWatch) {
          void transcodePrewarmRunner.prewarmNewlyAdded();
        }
      }
    },
  });

  const app = new Hono();
  app.onError((err, c) => handleApiError(err, c));

  // Public health & auth endpoints
  app.route("/api", createAuthRoutes({ db, auth, serverVersion: SERVER_VERSION }));

  // Protected API router
  const protectedApi = new Hono();
  protectedApi.use("*", auth.requireAuthMiddleware());
  protectedApi.route("/", createAdminAccountRoutes({ db, auth }));
  protectedApi.route("/", createAdminTranscodeCacheRoutes({ transcodePrewarmRunner }));
  protectedApi.route("/", createProfileRoutes({ db, auth, profileSession }));
  protectedApi.route(
    "/",
    createLibraryRoutes({
      db,
      indexer,
      watcherManager,
      autoWatch,
      maxUploadBytes: options.maxUploadBytes,
    }),
  );
  protectedApi.route("/", createArtworkRoutes({ db, indexer, mediaStreamer }));
  protectedApi.route("/", createBrowseRoutes({ db, artistTopTracksService }));
  protectedApi.route("/", createArtistMediaRoutes({ artistMediaService }));
  protectedApi.route("/", createEqRoutes({ db, audioAnalysisRunner }));
  protectedApi.route("/", createFamilyModeRoutes({ db, mediaStreamer, cleanReleaseFinder }));
  protectedApi.route("/", createFeedbackNotesRoutes({ db }));
  protectedApi.route("/", createHomeRoutes({ db, playlistEngine }));
  protectedApi.route("/", createMetadataCleanupRoutes({ db }));
  protectedApi.route("/", createMetadataRoutes({ metadataEnricher }));
  protectedApi.route("/", createStatsRoutes({ db }));
  protectedApi.route(
    "/",
    createTrackRoutes({
      db,
      mediaStreamer,
      lyricsResolver,
      prewarmRateLimit: options.prewarmRateLimit,
    }),
  );
  protectedApi.route("/", createTagRoutes({ db }));
  protectedApi.route("/", createPlaylistRoutes({ db, artworkCache }));
  protectedApi.route("/", createQueueRoutes({ playlistEngine }));
  protectedApi.route("/", createDjRoutes({ db, playlistEngine }));
  protectedApi.route("/", createRadioRoutes({ db, playlistEngine }));
  protectedApi.route("/", createSearchRoutes({ db }));
  protectedApi.route("/", createSettingsRoutes({ db }));
  protectedApi.route("/", createSmartPlaylistRoutes({ db, playlistEngine }));
  protectedApi.route("/", createVibesRoutes({ db }));

  app.route("/api", protectedApi);

  // Unknown /api/* routes always return JSON 404 (never SPA HTML fallback).
  app.all("/api/*", (c) => {
    return c.json(
      {
        error: {
          code: "NOT_FOUND",
          message: `API route not found: ${c.req.method} ${c.req.path}`,
        },
      },
      404,
    );
  });

  // Production static PWA asset serving
  if (options.staticAssetsDir) {
    app.use("*", createStaticAssetsMiddleware(options.staticAssetsDir));
  }

  return {
    app,
    db,
    auth,
    profileSession,
    indexer,
    playlistEngine,
    mediaStreamer,
    transcodePrewarmRunner,
    audioAnalysisRunner,
    lyricsResolver,
    metadataEnricher,
    artistMediaService,
    artistTopTracksService,
    cleanReleaseFinder,
    watcherManager,
  };
}
