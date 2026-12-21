// biome-ignore lint/correctness/noNodejsModules: Vite build config executes in Node.js to read built dist/index.html.
import { readFileSync } from "node:fs";
// biome-ignore lint/correctness/noNodejsModules: Vite build config executes in Node.js to resolve dist/index.html.
import path from "node:path";
import { defineConfig } from "vite";

function readBuiltShellAssets(): readonly string[] {
  const indexHtmlPath = path.resolve(import.meta.dirname, "dist", "index.html");
  let html: string;
  try {
    html = readFileSync(indexHtmlPath, "utf8");
  } catch {
    return [];
  }
  const seen = new Set<string>();
  const addPath = (raw: string): void => {
    const trimmed = raw.trim();
    if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.startsWith("/api/")) {
      seen.add(trimmed);
    }
  };
  for (const match of html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
    if (match[1]) {
      addPath(match[1]);
    }
  }
  for (const match of html.matchAll(/<link\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
    if (match[1]) {
      addPath(match[1]);
    }
  }
  return Array.from(seen);
}

/**
 * Dedicated Vite build for the TypeScript Service Worker (`src/sw.ts` -> `dist/sw.js`).
 * Bundled as a standalone IIFE with zero external chunk imports so classic SW registration
 * works reliably across iOS Safari and desktop browsers without hand-copying JS into `public/`.
 * Also injects eager app-shell assets discovered from `dist/index.html` so first-load offline
 * reloads never miss hashed JS/CSS chunks.
 */
export default defineConfig({
  publicDir: false,
  define: {
    __HUM_BUILD_SHELL_ASSETS__: JSON.stringify(readBuiltShellAssets()),
  },
  build: {
    outDir: "dist",
    emptyOutDir: false,
    sourcemap: true,
    lib: {
      entry: "src/sw.ts",
      name: "HumServiceWorker",
      formats: ["iife"],
      fileName: () => "sw.js",
    },
  },
});
