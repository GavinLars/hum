import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { openHumDatabase } from "@hum/db";
import { createLibraryIndexer } from "@hum/library-indexer";
import { afterEach, describe, expect, it } from "vitest";
import { createWatcherManager } from "./watcher-manager.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("WatcherManager", () => {
  it("starts watching existing watched roots, scans initial files, and picks up newly added audio files", async () => {
    const rootDir = await mkdtemp(path.join(os.tmpdir(), "hum-watch-mgr-"));
    tempDirs.push(rootDir);
    await writeFile(path.join(rootDir, "initial.mp3"), Buffer.from("fake-mp3-initial"));

    const db = openHumDatabase({ path: ":memory:" });
    try {
      const root = db.libraryRoots.create({
        name: "Music",
        path: rootDir,
        kind: "watched",
      });

      const indexer = createLibraryIndexer({
        store: {
          tracks: db.tracks,
          libraryRoots: db.libraryRoots,
          scanRuns: db.scanRuns,
          artwork: db.artwork,
          settings: db.settings,
        },
        readMetadata: async (_filePath, { relativePath, extension }) => ({
          codec: extension.slice(1),
          bitrateKbps: 320,
          durationSeconds: 120,
          metadata: {
            title: path.basename(relativePath, extension),
            artist: "Test Artist",
            album: "Test Album",
            albumArtist: "Test Artist",
            trackNumber: 1,
            year: 2025,
            genres: ["ambient"],
          },
        }),
      });

      let scanCount = 0;
      const manager = createWatcherManager({
        db,
        indexer,
        debounceMs: 50,
        onScanComplete: () => {
          scanCount += 1;
        },
      });

      try {
        await manager.startAll();
        expect(manager.listWatchedRootIds()).toEqual([root.id]);
        expect(db.tracks.list({ limit: 10 }).items.map((t) => t.metadata.title)).toEqual([
          "initial",
        ]);
        expect(scanCount).toBe(1);

        await writeFile(path.join(rootDir, "added-later.mp3"), Buffer.from("fake-mp3-added"));

        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline && scanCount < 2) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }

        const titles = db.tracks
          .list({ limit: 10 })
          .items.map((t) => t.metadata.title)
          .sort();
        expect(titles).toEqual(["added-later", "initial"]);

        await manager.unwatchRoot(root.id);
        expect(manager.listWatchedRootIds()).toEqual([]);
      } finally {
        await manager.close();
      }
    } finally {
      db.close();
    }
  });
});
