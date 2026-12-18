import { defineConfig } from "vite";

/**
 * Dedicated Vite build for the TypeScript Service Worker (`src/sw.ts` -> `dist/sw.js`).
 * Bundled as a standalone IIFE with zero external chunk imports so classic SW registration
 * works reliably across iOS Safari and desktop browsers without hand-copying JS into `public/`.
 */
export default defineConfig({
  publicDir: false,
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
