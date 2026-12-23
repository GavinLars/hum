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
      expect(compiled.sql).toContain("COALESCE(ptp.preference, 'neutral') != ?");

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

  it("excludes holiday/Christmas genres from all Vibe fallbacks unless explicitly tagged, and keeps Gym vs Hype distinct", () => {
    const { db, root, engine } = setupDb();
    const now = "2026-06-01T12:00:00.000Z";

    // Untagged Christmas Pop track — must NOT leak into any non-holiday Vibe fallback.
    const christmasPop = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "christmas-pop.opus",
      contentHash: "hash-xmas-pop",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 210,
      sizeBytes: 3_000_000,
      mtimeMs: 1_700_000_000_100,
      metadata: {
        title: "Jingle Bell Pop",
        artist: "Winter Band",
        album: "Holiday Classics",
        albumArtist: "Winter Band",
        trackNumber: 1,
        year: 2020,
        genres: ["Christmas Pop", "Pop", "Rock"],
      },
      preference: "liked",
      tags: [],
      playCount: 12,
      addedAt: now,
      updatedAt: now,
      missing: false,
    });

    // Explicitly tagged Holiday track — explicit Vibe Tag MUST take priority!
    const taggedHolidayTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "tagged-holiday.opus",
      contentHash: "hash-tagged-holiday",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 195,
      sizeBytes: 3_000_000,
      mtimeMs: 1_700_000_000_101,
      metadata: {
        title: "Sleigh Ride Metal",
        artist: "North Pole Riff",
        album: "Winter Shred",
        albumArtist: "North Pole Riff",
        trackNumber: 2,
        year: 2024,
        genres: ["Holiday", "Metal"],
      },
      preference: "neutral",
      tags: ["gym"],
      playCount: 0,
      addedAt: now,
      updatedAt: now,
      missing: false,
    });

    // Gym-specific Metal track vs Hype-specific Dance/EDM track.
    const metalTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "gym-metal.opus",
      contentHash: "hash-gym-metal",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 215,
      sizeBytes: 3_000_000,
      mtimeMs: 1_700_000_000_102,
      metadata: {
        title: "Iron PR",
        artist: "Heavy Lift",
        album: "PR Set",
        albumArtist: "Heavy Lift",
        trackNumber: 1,
        year: 2023,
        genres: ["Metal"],
      },
      preference: "neutral",
      tags: [],
      playCount: 1,
      addedAt: now,
      updatedAt: now,
      missing: false,
    });

    const danceTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "hype-dance.opus",
      contentHash: "hash-hype-dance",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 190,
      sizeBytes: 3_000_000,
      mtimeMs: 1_700_000_000_103,
      metadata: {
        title: "Club Ignition",
        artist: "Neon DJ",
        album: "Afterparty",
        albumArtist: "Neon DJ",
        trackNumber: 1,
        year: 2025,
        genres: ["EDM", "Dance"],
      },
      preference: "neutral",
      tags: [],
      playCount: 1,
      addedAt: now,
      updatedAt: now,
      missing: false,
    });

    // Untagged Christmas Pop must be excluded from ALL 7 Vibes.
    for (const vibe of BUILT_IN_VIBES) {
      const matches = engine.evaluate({
        ruleGroup: vibe.ruleGroup,
        sortOrder: vibe.sortOrder,
        limit: vibe.limit,
      });
      expect(matches.map((t) => t.id)).not.toContain(christmasPop.id);
    }

    // Explicitly tagged Holiday track appears in Gym (tagged) and NOT in Hype (untagged).
    const gymVibe = getBuiltInVibeById("gym");
    const gymIds = engine
      .evaluate({
        ruleGroup: gymVibe.ruleGroup,
        sortOrder: gymVibe.sortOrder,
        limit: gymVibe.limit,
      })
      .map((t) => t.id);
    expect(gymIds).toContain(taggedHolidayTrack.id);
    expect(gymIds).toContain(metalTrack.id);
    expect(gymIds).not.toContain(danceTrack.id);

    const hypeVibe = getBuiltInVibeById("hype");
    const hypeIds = engine
      .evaluate({
        ruleGroup: hypeVibe.ruleGroup,
        sortOrder: hypeVibe.sortOrder,
        limit: hypeVibe.limit,
      })
      .map((t) => t.id);
    expect(hypeIds).toContain(danceTrack.id);
    expect(hypeIds).not.toContain(metalTrack.id);
    expect(hypeIds).not.toContain(taggedHolidayTrack.id);
  });

  it("honors permanently suppressed track_vibe_overrides even when genre/playCount fallback rules match", () => {
    const { db, root, engine } = setupDb();
    const now = "2026-06-01T12:00:00.000Z";

    const metalTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "suppressed-metal.opus",
      contentHash: "hash-suppressed-metal",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 210,
      sizeBytes: 3_000_000,
      mtimeMs: 1_700_000_000_200,
      metadata: {
        title: "Heavy Riff",
        artist: "Steel",
        album: "Forge",
        albumArtist: "Steel",
        trackNumber: 1,
        year: 2025,
        genres: ["Metal", "Hard Rock"],
      },
      preference: "liked",
      tags: ["gym"],
      playCount: 15,
      addedAt: now,
      updatedAt: now,
      missing: false,
    });

    const gymVibe = getBuiltInVibeById("gym");
    const beforeSuppress = engine.evaluate(
      {
        ruleGroup: gymVibe.ruleGroup,
        sortOrder: gymVibe.sortOrder,
        limit: gymVibe.limit,
      },
      { vibeId: gymVibe.id },
    );
    expect(beforeSuppress.map((t) => t.id)).toContain(metalTrack.id);

    // Manually removing 'gym' records a 'suppressed' override in track_vibe_overrides
    db.tracks.detachTag(metalTrack.id, "gym");

    // Evaluating Gym with vibeId MUST exclude the suppressed track even though Metal genre fallback matches!
    const afterSuppress = engine.evaluate(
      {
        ruleGroup: gymVibe.ruleGroup,
        sortOrder: gymVibe.sortOrder,
        limit: gymVibe.limit,
      },
      { vibeId: gymVibe.id },
    );
    expect(afterSuppress.map((t) => t.id)).not.toContain(metalTrack.id);
  });
});
