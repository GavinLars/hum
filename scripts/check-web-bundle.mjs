import { readdir, stat } from "node:fs/promises";
import path from "node:path";

const DIST_DIR = path.resolve(import.meta.dirname, "..", "apps", "web", "dist");
const ASSETS_DIR = path.join(DIST_DIR, "assets");
const SW_PATH = path.join(DIST_DIR, "sw.js");

/**
 * Hard per-chunk JavaScript ceiling matching Vite's 500 kB budget.
 * Keeps initial mobile PWA download and parse times fast and turns
 * Vite's soft chunk-size warning into a deterministic CI gate.
 */
const MAX_JS_CHUNK_BYTES = 500 * 1000;

async function main() {
  const errors = [];

  try {
    const swStat = await stat(SW_PATH);
    if (!swStat.isFile() || swStat.size === 0) {
      errors.push("apps/web/dist/sw.js is missing or empty (expected bundled Service Worker).");
    }
  } catch {
    errors.push(
      "apps/web/dist/sw.js was not found. Run `pnpm build:web` before `pnpm bundle:check`.",
    );
  }

  let assetEntries;
  try {
    assetEntries = await readdir(ASSETS_DIR, { withFileTypes: true });
  } catch {
    errors.push(
      "apps/web/dist/assets directory was not found. Run `pnpm build:web` before `pnpm bundle:check`.",
    );
    assetEntries = [];
  }

  const jsChunks = [];
  for (const entry of assetEntries) {
    if (!entry.isFile() || !entry.name.endsWith(".js")) {
      continue;
    }
    const fullPath = path.join(ASSETS_DIR, entry.name);
    const info = await stat(fullPath);
    jsChunks.push({ name: entry.name, bytes: info.size });
    if (info.size > MAX_JS_CHUNK_BYTES) {
      const kb = (info.size / 1000).toFixed(2);
      errors.push(
        `apps/web/dist/assets/${entry.name} is ${kb} kB (exceeds ${MAX_JS_CHUNK_BYTES / 1000} kB chunk budget; split vendor chunks or lazy-load secondary views).`,
      );
    }
  }

  if (jsChunks.length === 0) {
    errors.push("No built JS chunks found under apps/web/dist/assets/.");
  }

  if (errors.length > 0) {
    console.error("Web bundle budget violations detected:");
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exitCode = 1;
    return;
  }

  const largest = jsChunks.reduce((max, item) => (item.bytes > max.bytes ? item : max), {
    name: "",
    bytes: 0,
  });
  console.log(
    `bundle:check passed (${jsChunks.length} JS chunks, largest ${largest.name} = ${(largest.bytes / 1000).toFixed(2)} kB <= ${MAX_JS_CHUNK_BYTES / 1000} kB; sw.js present).`,
  );
}

await main();
