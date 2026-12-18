import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type ServerType, serve } from "@hono/node-server";
import { type HumDatabase, openHumDatabase } from "@hum/db";
import {
  type CreateServerAppOptions,
  type HumServerApp,
  SERVER_VERSION,
  createServerApp,
} from "./app.js";
import { SESSION_COOKIE_NAME } from "./auth.js";

export {
  type CreateServerAppOptions,
  type HumServerApp,
  SERVER_VERSION,
  createServerApp,
} from "./app.js";
export {
  type PassphraseAuthConfig,
  type PassphraseAuthService,
  SESSION_COOKIE_NAME,
  createPassphraseAuth,
} from "./auth.js";
export { ApiError, type ApiErrorBody, type ApiErrorCode } from "./errors.js";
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
  readonly transcodeCacheDir?: string | undefined;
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
  const transcodeCacheDir = env.HUM_TRANSCODE_CACHE_DIR?.trim() || undefined;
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
    transcodeCacheDir,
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
      passphrase: config.passphrase,
      sessionSecret: config.sessionSecret,
      secureCookies: config.secureCookies,
    },
    indexer: overrides.indexer,
    playlistEngine: overrides.playlistEngine,
    mediaStreamer: overrides.mediaStreamer,
    readMetadata: overrides.readMetadata,
    maxUploadBytes: overrides.maxUploadBytes,
    artworkCacheDir: overrides.artworkCacheDir ?? config.artworkCacheDir,
    maxArtworkBytes: overrides.maxArtworkBytes,
    transcodeCacheDir: overrides.transcodeCacheDir ?? config.transcodeCacheDir,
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
