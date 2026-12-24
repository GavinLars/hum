import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_LOG_BYTES = 5 * 1024 * 1024; // 5 MiB
const DEFAULT_TRANSCODE_CACHE_MAX_BYTES = 25 * 1024 * 1024 * 1024; // 25 GiB

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../..");
const serverDir = path.join(repoRoot, "apps", "server");
const dataDir = path.join(repoRoot, "data");
const transcodeCacheDir = path.join(dataDir, "transcode-cache");
const artistMediaDir = path.join(dataDir, "artist-media");
const logFile = path.join(dataDir, "hum-server.log");
const prevLogFile = path.join(dataDir, "hum-server.prev.log");
const pidFile = path.join(dataDir, "hum-server.pid");
const tsxCli = path.join(serverDir, "node_modules", "tsx", "dist", "cli.mjs");
const entryFile = path.join(serverDir, "src", "main.ts");

async function rotateLogIfNeeded() {
  try {
    const info = await stat(logFile);
    if (info.size >= MAX_LOG_BYTES) {
      await rename(logFile, prevLogFile);
    }
  } catch {
    // Log file does not exist yet.
  }
}

async function main() {
  await mkdir(dataDir, { recursive: true });
  await rotateLogIfNeeded();

  const logStream = createWriteStream(logFile, { flags: "a" });
  logStream.write(`\n[${new Date().toISOString()}] Starting hum server in background...\n`);

  const child = spawn(process.execPath, [tsxCli, entryFile], {
    cwd: serverDir,
    shell: false,
    windowsHide: true,
    env: {
      ...process.env,
      NODE_ENV: "production",
      HUM_HOST: process.env.HUM_HOST ?? "127.0.0.1",
      HUM_PORT: process.env.HUM_PORT ?? "4173",
      HUM_SECURE_COOKIES: process.env.HUM_SECURE_COOKIES ?? "true",
      HUM_DB_PATH: process.env.HUM_DB_PATH ?? path.join(serverDir, "hum.sqlite"),
      HUM_TRANSCODE_CACHE_DIR: process.env.HUM_TRANSCODE_CACHE_DIR ?? transcodeCacheDir,
      HUM_ARTIST_MEDIA_DIR: process.env.HUM_ARTIST_MEDIA_DIR ?? artistMediaDir,
      HUM_TRANSCODE_CACHE_MAX_BYTES:
        process.env.HUM_TRANSCODE_CACHE_MAX_BYTES ?? String(DEFAULT_TRANSCODE_CACHE_MAX_BYTES),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  if (child.pid) {
    await writeFile(pidFile, String(child.pid), "utf8");
  }

  child.stdout.pipe(logStream);
  child.stderr.pipe(logStream);

  const forwardSignal = (signal) => {
    child.kill(signal);
  };
  process.on("SIGINT", () => forwardSignal("SIGINT"));
  process.on("SIGTERM", () => forwardSignal("SIGTERM"));

  child.once("exit", async (code, signal) => {
    logStream.write(
      `[${new Date().toISOString()}] hum server exited (code=${String(code)}, signal=${String(signal)})\n`,
    );
    logStream.end();
    try {
      await unlink(pidFile);
    } catch {
      // Already removed.
    }
    process.exit(code ?? 0);
  });
}

await main();
