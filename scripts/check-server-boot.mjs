import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

async function findFreePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("Failed to allocate free port")));
        return;
      }
      const { port } = addr;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHealth(url, timeoutMs, getLogs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // Server still booting
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${url}\nLogs:\n${getLogs()}`);
}

async function main() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "hum-boot-check-"));
  const port = await findFreePort();
  const dbPath = path.join(tempDir, "hum.sqlite");
  const tsxCli = path.resolve("apps/server/node_modules/tsx/dist/cli.mjs");
  const entryFile = path.resolve("apps/server/src/main.ts");

  let logs = "";
  const child = spawn(process.execPath, [tsxCli, entryFile], {
    cwd: path.resolve("apps/server"),
    shell: false,
    env: {
      ...process.env,
      NODE_ENV: "production",
      HUM_HOST: "127.0.0.1",
      HUM_PORT: String(port),
      HUM_DB_PATH: dbPath,
      HUM_PASSPHRASE: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  child.stdout.on("data", (chunk) => {
    logs += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    logs += chunk.toString();
  });

  const exitedEarly = new Promise((_, reject) => {
    child.once("exit", (code, signal) => {
      reject(
        new Error(
          `Server exited before becoming healthy (code=${String(code)}, signal=${String(signal)})\nLogs:\n${logs}`,
        ),
      );
    });
  });

  try {
    const health = await Promise.race([
      waitForHealth(`http://127.0.0.1:${port}/api/health`, 10_000, () => logs),
      exitedEarly,
    ]);
    const indexRes = await fetch(`http://127.0.0.1:${port}/`);
    if (!indexRes.ok) {
      throw new Error(`Expected built PWA index at / to return 200, got ${indexRes.status}`);
    }
    console.log(`Server boot check passed on port ${port}:`, JSON.stringify(health));
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 3_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    await rm(tempDir, { recursive: true, force: true });
  }
}

await main();
