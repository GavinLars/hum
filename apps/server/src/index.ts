import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type ServerType, serve } from "@hono/node-server";
import { type HumDatabase, openHumDatabase } from "@hum/db";
import { DEFAULT_MAX_TRANSCODE_CACHE_BYTES } from "@hum/media-streamer";
import { SESSION_COOKIE_NAME } from "./account-auth.js";
import {
  type CreateServerAppOptions,
  type HumServerApp,
  SERVER_VERSION,
  createServerApp,
} from "./app.js";

export {
  type AccountAuthConfig,
  type AccountAuthService,
  DEFAULT_LAST_USED_THROTTLE_MS,
  IMPERSONATE_COOKIE_MAX_AGE_SECONDS,
  IMPERSONATE_COOKIE_NAME,
  IMPERSONATE_HEADER_NAME,
  type RequestAuthContext,
  SESSION_COOKIE_MAX_AGE_SECONDS,
  SESSION_COOKIE_NAME,
  createAccountAuthService,
  getActorProfile,
  getAuthContext,
  getEffectiveProfileId,
  isSecureRequest,
  requireAdminMiddleware,
} from "./account-auth.js";
export {
  type GeneratedInviteCode,
  generateInviteCode,
  generateSessionToken,
  hashPassword,
  hashSecretToken,
  normalizeInviteCode,
  verifyPassword,
} from "./account-crypto.js";
export {
  type CreateServerAppOptions,
  type HumServerApp,
  SERVER_VERSION,
  createServerApp,
} from "./app.js";
export {
  type ArtistMediaFetchLike,
  type ArtistMediaFetcher,
  type ArtistMediaFetcherOptions,
  type ArtistMediaSleepFn,
  DEFAULT_ARTIST_MEDIA_MIN_INTERVAL_MS,
  DEFAULT_ARTIST_MEDIA_TIMEOUT_MS,
  DEFAULT_MEDIA_DEEZER_BASE_URL,
  DEFAULT_MEDIA_THEAUDIODB_BASE_URL,
  DEFAULT_MEDIA_WIKIPEDIA_BASE_URL,
  type DownloadedArtistImage,
  type FetchedArtistMediaPayload,
  createArtistMediaFetcher,
  isSafeRemoteImageUrl,
} from "./artist-media-fetcher.js";
export {
  type ArtistMediaService,
  type ArtistMediaServiceOptions,
  type ArtistMediaUploadedAssets,
  createArtistMediaService,
} from "./artist-media-service.js";
export {
  type ArtistPopularityFetcher,
  type ArtistPopularityFetcherOptions,
  DEFAULT_DEEZER_BASE_URL,
  DEFAULT_DEEZER_MIN_INTERVAL_MS,
  DEFAULT_LISTENBRAINZ_BASE_URL,
  DEFAULT_LISTENBRAINZ_MIN_INTERVAL_MS,
  DEFAULT_POPULARITY_TIMEOUT_MS,
  type PopularityFetchLike,
  type PopularityFetchResult,
  type PopularitySleepFn,
  createArtistPopularityFetcher,
} from "./artist-popularity-fetcher.js";
export {
  type ArtistTopTracksService,
  type ArtistTopTracksServiceOptions,
  type GetArtistTopTracksOptions,
  createArtistTopTracksService,
} from "./artist-top-tracks-service.js";
export {
  type AnalyzeTrackOptions,
  type AudioAnalysisRunner,
  type AudioAnalysisRunnerOptions,
  DEFAULT_AUDIO_ANALYSIS_BATCH_CONCURRENCY,
  createAudioAnalysisRunner,
} from "./audio-analysis-runner.js";
export {
  type CleanReleaseFetchLike,
  type CleanReleaseFinder,
  type CleanReleaseFinderOptions,
  type CleanReleaseSleepFn,
  DEFAULT_CLEAN_RELEASE_BASE_BACKOFF_MS,
  DEFAULT_CLEAN_RELEASE_MAX_RETRIES,
  DEFAULT_CLEAN_RELEASE_MIN_INTERVAL_MS,
  DEFAULT_CLEAN_RELEASE_TIMEOUT_MS,
  DEFAULT_ITUNES_SEARCH_BASE_URL,
  DEFAULT_MUSICBRAINZ_CLEAN_BASE_URL,
  createCleanReleaseFinder,
} from "./clean-release-finder.js";
export { ApiError, type ApiErrorBody, type ApiErrorCode } from "./errors.js";
export {
  DEFAULT_LRCLIB_BASE_URL,
  DEFAULT_LRCLIB_TIMEOUT_MS,
  MAX_SIDECAR_LRC_BYTES,
  type LyricsFetchLike,
  type LyricsResolver,
  type LyricsResolverOptions,
  createLyricsResolver,
} from "./lyrics-resolver.js";
export {
  DEFAULT_MUSICBRAINZ_BASE_BACKOFF_MS,
  DEFAULT_MUSICBRAINZ_BASE_URL,
  DEFAULT_MUSICBRAINZ_MAX_BACKOFF_MS,
  DEFAULT_MUSICBRAINZ_MAX_RETRIES,
  DEFAULT_MUSICBRAINZ_MIN_INTERVAL_MS,
  DEFAULT_MUSICBRAINZ_TIMEOUT_MS,
  MUSICBRAINZ_USER_AGENT_PRODUCT,
  type MetadataEnricher,
  type MetadataEnricherFetchLike,
  type MetadataEnricherOptions,
  type MetadataEnricherSleepFn,
  type StartMetadataEnrichmentOptions,
  createMetadataEnricher,
} from "./metadata-enricher.js";
export {
  PROFILE_COOKIE_NAME,
  type ProfileSessionConfig,
  type ProfileSessionService,
  createProfileSessionService,
  hashProfilePin,
  verifyProfilePin,
} from "./profile-session.js";
export {
  DEFAULT_TRANSCODE_PREWARM_CONCURRENCY,
  type StartTranscodePrewarmOptions,
  type TranscodePrewarmRunner,
  type TranscodePrewarmRunnerOptions,
  createTranscodePrewarmRunner,
} from "./transcode-prewarm-runner.js";
export {
  type WatcherManager,
  type WatcherManagerOptions,
  createWatcherManager,
} from "./watcher-manager.js";

export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  readonly dbPath: string;
  readonly passphrase?: string | undefined;
  readonly sessionSecret?: string | undefined;
  readonly secureCookies: boolean;
  readonly artworkCacheDir?: string | undefined;
  readonly artistMediaDir?: string | undefined;
  readonly transcodeCacheDir?: string | undefined;
  readonly cleanVariantsDir?: string | undefined;
  readonly transcodeCacheMaxBytes: number;
  readonly ffmpegPath?: string | undefined;
  readonly staticAssetsDir?: string | undefined;
}

export interface RunningHumServer {
  readonly server: ServerType;
  readonly humApp: HumServerApp;
  readonly config: ServerConfig;
  close(): Promise<void>;
}

const DEFAULT_PORT = 4173;
const DEFAULT_HOST = "127.0.0.1";

function resolveDefaultWebDistDir(): string | undefined {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidate = path.resolve(currentDir, "../../web/dist");
  return existsSync(candidate) ? candidate : undefined;
}

function resolveDefaultTranscodeCacheDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, "../../../data/transcode-cache");
}

function resolveDefaultCleanVariantsDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, "../../../data/clean-variants");
}

function resolveDefaultArtistMediaDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, "../../../data/artist-media");
}

export function loadServerConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ServerConfig {
  const rawPort = env.HUM_PORT ?? env.PORT;
  const parsedPort = rawPort ? Number.parseInt(rawPort, 10) : DEFAULT_PORT;
  const port =
    Number.isInteger(parsedPort) && parsedPort >= 0 && parsedPort <= 65535
      ? parsedPort
      : DEFAULT_PORT;

  const host = env.HUM_HOST?.trim() || DEFAULT_HOST;
  const dbPath = env.HUM_DB_PATH?.trim() || path.resolve(process.cwd(), "hum.sqlite");
  const passphrase = env.HUM_PASSPHRASE?.trim() || undefined;
  const sessionSecret = env.HUM_SESSION_SECRET?.trim() || undefined;
  const secureCookies = env.HUM_SECURE_COOKIES === "true";
  const artworkCacheDir =
    env.HUM_ARTWORK_CACHE_DIR?.trim() ||
    (dbPath !== ":memory:"
      ? path.resolve(path.dirname(dbPath), ".hum-cache", "artwork")
      : undefined);
  const transcodeCacheDir =
    env.HUM_TRANSCODE_CACHE_DIR?.trim() ||
    (dbPath !== ":memory:" ? resolveDefaultTranscodeCacheDir() : undefined);
  const cleanVariantsDir =
    env.HUM_CLEAN_VARIANTS_DIR?.trim() ||
    (dbPath !== ":memory:" ? resolveDefaultCleanVariantsDir() : undefined);
  const artistMediaDir =
    env.HUM_ARTIST_MEDIA_DIR?.trim() ||
    (dbPath !== ":memory:" ? resolveDefaultArtistMediaDir() : undefined);
  const rawMaxCacheBytes = env.HUM_TRANSCODE_CACHE_MAX_BYTES?.trim();
  const parsedMaxCacheBytes =
    rawMaxCacheBytes && /^\d+$/.test(rawMaxCacheBytes)
      ? Number.parseInt(rawMaxCacheBytes, 10)
      : Number.NaN;
  const transcodeCacheMaxBytes =
    Number.isSafeInteger(parsedMaxCacheBytes) && parsedMaxCacheBytes > 0
      ? parsedMaxCacheBytes
      : DEFAULT_MAX_TRANSCODE_CACHE_BYTES;
  const ffmpegPath = env.HUM_FFMPEG_PATH?.trim() || undefined;

  const explicitStaticDir = env.HUM_STATIC_DIR?.trim() || undefined;
  const staticAssetsDir =
    explicitStaticDir ?? (env.NODE_ENV === "production" ? resolveDefaultWebDistDir() : undefined);

  return {
    host,
    port,
    dbPath,
    passphrase,
    sessionSecret,
    secureCookies,
    artworkCacheDir,
    artistMediaDir,
    transcodeCacheDir,
    cleanVariantsDir,
    transcodeCacheMaxBytes,
    ffmpegPath,
    staticAssetsDir,
  };
}

export function startServer(
  config: ServerConfig,
  overrides: Partial<Omit<CreateServerAppOptions, "db">> = {},
): RunningHumServer {
  const db: HumDatabase = openHumDatabase({ path: config.dbPath });
  const humApp = createServerApp({
    db,
    auth: overrides.auth ?? {
      sessionSecret: config.sessionSecret,
      secureCookies: config.secureCookies,
    },
    indexer: overrides.indexer,
    playlistEngine: overrides.playlistEngine,
    mediaStreamer: overrides.mediaStreamer,
    lyricsResolver: overrides.lyricsResolver,
    lrclibFetch: overrides.lrclibFetch,
    lrclibTimeoutMs: overrides.lrclibTimeoutMs,
    metadataEnricher: overrides.metadataEnricher,
    musicBrainzFetch: overrides.musicBrainzFetch,
    musicBrainzMinIntervalMs: overrides.musicBrainzMinIntervalMs,
    musicBrainzTimeoutMs: overrides.musicBrainzTimeoutMs,
    musicBrainzSleep: overrides.musicBrainzSleep,
    artistTopTracksService: overrides.artistTopTracksService,
    artistPopularityFetcher: overrides.artistPopularityFetcher,
    artistMediaService: overrides.artistMediaService,
    artistMediaFetcher: overrides.artistMediaFetcher,
    artistMediaDir: overrides.artistMediaDir ?? config.artistMediaDir,
    maxArtistImageBytes: overrides.maxArtistImageBytes,
    maxArtistVideoBytes: overrides.maxArtistVideoBytes,
    artistMediaFetch: overrides.artistMediaFetch,
    artistMediaTimeoutMs: overrides.artistMediaTimeoutMs,
    artistMediaMinIntervalMs: overrides.artistMediaMinIntervalMs,
    artistMediaMaxRetries: overrides.artistMediaMaxRetries,
    artistMediaSleep: overrides.artistMediaSleep,
    popularityFetch: overrides.popularityFetch,
    popularityMinIntervalMs: overrides.popularityMinIntervalMs,
    popularityTimeoutMs: overrides.popularityTimeoutMs,
    popularityMaxRetries: overrides.popularityMaxRetries,
    popularitySleep: overrides.popularitySleep,
    readMetadata: overrides.readMetadata,
    maxUploadBytes: overrides.maxUploadBytes,
    artworkCacheDir: overrides.artworkCacheDir ?? config.artworkCacheDir,
    maxArtworkBytes: overrides.maxArtworkBytes,
    transcodeCacheDir: overrides.transcodeCacheDir ?? config.transcodeCacheDir,
    cleanVariantsDir: overrides.cleanVariantsDir ?? config.cleanVariantsDir,
    cleanReleaseFinder: overrides.cleanReleaseFinder,
    cleanReleaseFetch: overrides.cleanReleaseFetch,
    cleanReleaseTimeoutMs: overrides.cleanReleaseTimeoutMs,
    cleanReleaseMinIntervalMs: overrides.cleanReleaseMinIntervalMs,
    cleanReleaseSleep: overrides.cleanReleaseSleep,
    transcodeCacheMaxBytes: overrides.transcodeCacheMaxBytes ?? config.transcodeCacheMaxBytes,
    ffmpegPath: overrides.ffmpegPath ?? config.ffmpegPath,
    staticAssetsDir: overrides.staticAssetsDir ?? config.staticAssetsDir,
    autoWatch: overrides.autoWatch ?? true,
  });

  const autoWatch = overrides.autoWatch ?? true;
  if (autoWatch) {
    void humApp.watcherManager.startAll();
  }

  const server = serve({
    fetch: humApp.app.fetch,
    hostname: config.host,
    port: config.port,
  });

  return {
    server,
    humApp,
    config,
    async close(): Promise<void> {
      await humApp.watcherManager.close();
      await humApp.transcodePrewarmRunner.cancel();
      await humApp.transcodePrewarmRunner.waitForIdle();
      humApp.metadataEnricher.stop();
      await humApp.metadataEnricher.waitForIdle();
      await humApp.audioAnalysisRunner.waitForIdle();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      });
      db.close();
    },
  };
}

export const HUM_SERVER_METADATA = {
  version: SERVER_VERSION,
  sessionCookieName: SESSION_COOKIE_NAME,
} as const;
