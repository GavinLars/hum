import { openHumDatabase } from "@hum/db";
import { BUILT_IN_VIBES, getBuiltInVibeById } from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { compileSmartPlaylistQuery, createPlaylistEngine } from "./index.js";

describe("BUILT_IN_VIBES SQL compilation and evaluation", () => {
  const closeFns: Array<() => void> = [];

  afterEach(() => {
    while (closeFns.length > 0) {
      closeFns.pop()?.();
    }
  });

  function setupDb() {
    const db = openHumDatabase({ path: ":memory:" });
    closeFns.push(() => db.close());
    const root = db.libraryRoots.create({
      name: "Test Library",
      path: "/music",
      kind: "watched",
    });
    return { db, root, engine: createPlaylistEngine({ sqlite: db.queryClient }) };
  }

  it("compiles all 7 Vibes to valid parameterized SQL and matches multi-vibe tagged tracks while excluding disliked", () => {
    const { db, root, engine } = setupDb();
    const now = "2026-06-01T12:00:00.000Z";

    // Track with an obscure genre that does NOT match any fallback rule,
    // explicitly tagged with multiple Vibes: car + hype + late-night.
    const multiVibeTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "multi-vibe.opus",
      contentHash: "hash-multi-vibe",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 185,
      sizeBytes: 3_000_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Midnight Turbo",
        artist: "Neon Runner",
        album: "Night Drive",
        albumArtist: "Neon Runner",
        trackNumber: 1,
        year: 2024,
        genres: ["Experimental Polka"],
      },
      preference: "neutral",
      tags: ["car", "hype", "late-night"],
      playCount: 0,
      addedAt: now,
      updatedAt: now,
      missing: false,
    });

    // Untagged track that should match Focus and Chill via smart genre fallback.
    const ambientTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "ambient-flow.opus",
      contentHash: "hash-ambient",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 260,
      sizeBytes: 4_000_000,
      mtimeMs: 1_700_000_000_001,
      metadata: {
        title: "Still Waters",
        artist: "Calm Waves",
        album: "Deep Work",
        albumArtist: "Calm Waves",
        trackNumber: 2,
        year: 2023,
        genres: ["Ambient"],
      },
      preference: "neutral",
      tags: [],
      playCount: 0,
      addedAt: now,
      updatedAt: now,
      missing: false,
    });

    // Disliked track tagged with ALL 7 Vibes and popular genres — MUST be excluded from every Vibe.
    const dislikedTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "disliked.opus",
      contentHash: "hash-disliked",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 3_500_000,
      mtimeMs: 1_700_000_000_002,
      metadata: {
        title: "Skip Me",
        artist: "Nobody",
        album: "Skips",
        albumArtist: "Nobody",
        trackNumber: 3,
        year: 2022,
        genres: ["Pop", "Ambient", "Hip-Hop", "R&B"],
      },
      preference: "disliked",
      tags: BUILT_IN_VIBES.map((vibe) => vibe.tagName),
      playCount: 10,
      addedAt: now,
      updatedAt: now,
      missing: false,
    });

    // Verify every Vibe compiles and strictly excludes the disliked track.
    for (const vibe of BUILT_IN_VIBES) {
      const compiled = compileSmartPlaylistQuery({
        ruleGroup: vibe.ruleGroup,
        sortOrder: vibe.sortOrder,
        limit: vibe.limit,
      });
      expect(compiled.sql).toContain("t.preference != ?");

      const matches = engine.evaluate({
        ruleGroup: vibe.ruleGroup,
        sortOrder: vibe.sortOrder,
        limit: vibe.limit,
      });
      expect(matches.map((track) => track.id)).not.toContain(dislikedTrack.id);
    }

    // Verify multi-vibe track appears in all 3 tagged Vibes and NOT in untagged Focus.
    for (const vibeId of ["car", "hype", "late-night"] as const) {
      const vibe = getBuiltInVibeById(vibeId);
      const matches = engine.evaluate({
        ruleGroup: vibe.ruleGroup,
        sortOrder: vibe.sortOrder,
        limit: vibe.limit,
      });
      expect(matches.map((track) => track.id)).toContain(multiVibeTrack.id);
    }

    const focusVibe = getBuiltInVibeById("focus");
    const focusMatches = engine.evaluate({
      ruleGroup: focusVibe.ruleGroup,
      sortOrder: focusVibe.sortOrder,
      limit: focusVibe.limit,
    });
    expect(focusMatches.map((track) => track.id)).toContain(ambientTrack.id);
    expect(focusMatches.map((track) => track.id)).not.toContain(multiVibeTrack.id);
  });
});
