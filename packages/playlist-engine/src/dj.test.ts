import { type HumDatabase, openHumDatabase } from "@hum/db";
import type { CamelotKey, DjChapterKind } from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { createPlaylistEngine } from "./engine.js";

const openDatabases: HumDatabase[] = [];

function createTestDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDatabases.push(db);
  return db;
}

afterEach(() => {
  while (openDatabases.length > 0) {
    openDatabases.pop()?.close();
  }
});

interface SeedTrackSpec {
  readonly id: string;
  readonly title: string;
  readonly artist: string;
  readonly album?: string;
  readonly genres?: readonly string[];
  readonly tags?: readonly string[];
  readonly addedAt?: string;
  readonly bpm?: number;
  readonly musicalKey?: CamelotKey;
  readonly energy?: number;
  readonly valence?: number;
  readonly contentRating?: "explicit" | "clean" | "unknown";
}

function seedLibrary(db: HumDatabase, specs: readonly SeedTrackSpec[]): void {
  const root = db.libraryRoots.create({
    id: "root-dj-test",
    name: "Music",
    path: "/music",
    kind: "watched",
  });
  db.tracks.insertTracksBatch(
    specs.map((spec, i) => ({
      id: spec.id,
      libraryRootId: root.id,
      relativePath: `${spec.id}.opus`,
      contentHash: `hash-${spec.id}`,
      codec: "opus",
      bitrateKbps: 192,
      durationSeconds: 210,
      sizeBytes: 5_000_000,
      mtimeMs: 1_700_000_000_000 + i * 1000,
      addedAt: spec.addedAt ?? `2026-12-${String((i % 20) + 1).padStart(2, "0")}T12:00:00.000Z`,
      metadata: {
        title: spec.title,
        artist: spec.artist,
        album: spec.album ?? `${spec.artist} Album`,
        albumArtist: spec.artist,
        trackNumber: i + 1,
        year: 2024,
        genres: [...(spec.genres ?? ["indie rock"])],
      },
      tags: spec.tags ? [...spec.tags] : [],
      contentRating: spec.contentRating ?? "unknown",
      contentRatingSource:
        spec.contentRating && spec.contentRating !== "unknown" ? "manual" : "unknown",
    })),
  );

  for (const spec of specs) {
    if (spec.bpm !== undefined || spec.energy !== undefined || spec.musicalKey !== undefined) {
      db.eq.upsertTrackAudioAnalysis(spec.id, {
        integratedLufs: -11,
        recommendedPreampDb: 0,
        autoEqBands: { hz60: 0, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
        audioFeatures: {
          bpm: spec.bpm ?? 110,
          musicalKey: spec.musicalKey ?? "8A",
          energy: spec.energy ?? 0.55,
          valence: spec.valence ?? 0.55,
          introSilenceMs: 250,
          outroSilenceMs: 400,
          featuresSource: "python_dsp",
        },
      });
    }
  }
}

function createDiverseCatalog(): readonly SeedTrackSpec[] {
  return [
    {
      id: "t-night-1",
      title: "Midnight Velvet",
      artist: "Luna Wave",
      genres: ["r&b", "neo-soul"],
      tags: ["late-night", "chill"],
      bpm: 84,
      musicalKey: "8A",
      energy: 0.3,
      valence: 0.4,
    },
    {
      id: "t-night-2",
      title: "Rain on Glass",
      artist: "Solstice",
      genres: ["downtempo", "ambient"],
      tags: ["late-night", "chill"],
      bpm: 86,
      musicalKey: "9A",
      energy: 0.34,
      valence: 0.38,
    },
    {
      id: "t-night-3",
      title: "Afterglow Drive",
      artist: "Nocturne",
      genres: ["synthwave", "downtempo"],
      tags: ["late-night"],
      bpm: 90,
      musicalKey: "8B",
      energy: 0.42,
      valence: 0.45,
    },
    {
      id: "t-night-4",
      title: "Quiet Harbor",
      artist: "Velvet Drift",
      genres: ["lo-fi", "jazz"],
      tags: ["late-night", "focus"],
      bpm: 80,
      musicalKey: "7A",
      energy: 0.25,
      valence: 0.41,
    },
    {
      id: "t-hype-1",
      title: "Neon Sprint",
      artist: "Pulse Runner",
      genres: ["electronic", "house"],
      tags: ["hype", "gym"],
      bpm: 126,
      musicalKey: "10A",
      energy: 0.88,
      valence: 0.78,
    },
    {
      id: "t-hype-2",
      title: "Turbo Ignition",
      artist: "Kinetic",
      genres: ["electronic", "edm"],
      tags: ["hype", "gym"],
      bpm: 128,
      musicalKey: "11A",
      energy: 0.92,
      valence: 0.82,
    },
    {
      id: "t-hype-3",
      title: "Overdrive Anthem",
      artist: "Apex Crew",
      genres: ["hip-hop", "electronic"],
      tags: ["hype", "car"],
      bpm: 124,
      musicalKey: "9A",
      energy: 0.84,
      valence: 0.75,
    },
    {
      id: "t-hype-4",
      title: "Peak Voltage",
      artist: "Volt Syndicate",
      genres: ["dance", "electronic"],
      tags: ["hype", "gym"],
      bpm: 130,
      musicalKey: "11B",
      energy: 0.95,
      valence: 0.8,
    },
    {
      id: "t-rock-1",
      title: "Highway Sparks",
      artist: "Desert Echo",
      genres: ["indie rock", "classic rock"],
      tags: ["car"],
      bpm: 112,
      musicalKey: "5A",
      energy: 0.68,
      valence: 0.65,
    },
    {
      id: "t-rock-2",
      title: "Copper Skyline",
      artist: "Desert Echo",
      genres: ["indie rock"],
      tags: ["car"],
      bpm: 115,
      musicalKey: "6A",
      energy: 0.72,
      valence: 0.62,
    },
    {
      id: "t-rock-3",
      title: "Canyon Echoes",
      artist: "Desert Echo",
      genres: ["indie rock"],
      tags: ["car", "chill"],
      bpm: 108,
      musicalKey: "5B",
      energy: 0.62,
      valence: 0.58,
    },
    {
      id: "t-rock-4",
      title: "Sunlit Boulevard",
      artist: "Golden Hour",
      genres: ["indie rock", "folk"],
      tags: ["chill", "car"],
      bpm: 104,
      musicalKey: "4A",
      energy: 0.54,
      valence: 0.7,
    },
  ];
}

describe("hum DJ adaptive chapter engine (generateNextDjSet)", () => {
  it("supports day-1 personalization from existing PlayEvents and Preferences while excluding disliked tracks and isolating Profiles", () => {
    const db = createTestDb();
    seedLibrary(db, createDiverseCatalog());
    const engine = createPlaylistEngine({ sqlite: db.queryClient });

    // Default profile has strong listening history & likes on Desert Echo / Rock tracks, dislikes t-hype-1
    db.tracks.setPreference("t-rock-1", "liked", "default");
    db.tracks.setPreference("t-rock-2", "liked", "default");
    db.tracks.setPreference("t-rock-3", "liked", "default");
    db.tracks.setPreference("t-rock-4", "liked", "default");
    db.tracks.setPreference("t-hype-1", "disliked", "default");

    for (let i = 0; i < 6; i += 1) {
      db.stats.recordPlayEvent(
        "t-rock-1",
        {
          listenedSeconds: 200,
          completed: true,
          playedAt: `2026-12-20T1${i}:00:00.000Z`,
        },
        "default",
      );
      db.stats.recordPlayEvent(
        "t-rock-2",
        {
          listenedSeconds: 195,
          completed: true,
          playedAt: `2026-12-21T1${i}:00:00.000Z`,
        },
        "default",
      );
    }

    // Brother profile starts completely fresh (cold start)
    const brother = db.profiles.create({ name: "Brother", avatarColor: "emerald" });

    const defaultRes = engine.generateNextDjSet(
      { localHour: 14 },
      { profileId: "default", now: () => new Date("2026-12-22T14:00:00.000Z") },
    );
    expect(defaultRes.tracks.length).toBeGreaterThanOrEqual(3);
    expect(defaultRes.tracks.length).toBeLessThanOrEqual(5);
    expect(defaultRes.set.trackIds).toEqual(defaultRes.tracks.map((t) => t.id));
    expect(defaultRes.set.trackIds).not.toContain("t-hype-1");
    expect([
      "heavy_rotation",
      "rediscover_liked",
      "artist_spotlight",
      "time_of_day_vibe",
    ]).toContain(defaultRes.set.kind);

    // Cold-start brother profile still gets a valid 3-5 track set and does NOT inherit default's heavy_rotation or dislike
    const brotherRes = engine.generateNextDjSet(
      { localHour: 23 },
      { profileId: brother.id, now: () => new Date("2026-12-22T23:00:00.000Z") },
    );
    expect(brotherRes.tracks.length).toBeGreaterThanOrEqual(3);
    expect(brotherRes.tracks.length).toBeLessThanOrEqual(5);
    expect(brotherRes.set.kind).toBe("time_of_day_vibe");
    expect(brotherRes.set.vibeSlug).toBe("late-night");
    expect(brotherRes.set.headline).toBe("Late-Night Chill Flow");
    // Late-night tracks should dominate brother's 23:00 cold-start set
    const lateNightMatches = brotherRes.tracks.filter((t) => t.tags.includes("late-night"));
    expect(lateNightMatches.length).toBeGreaterThanOrEqual(3);
  });

  it("adapts to dj_feedback by penalizing early-skipped and pivoted chapters and boosting completed chapters", () => {
    const db = createTestDb();
    seedLibrary(db, createDiverseCatalog());
    const engine = createPlaylistEngine({ sqlite: db.queryClient });

    // Baseline at 23:00 selects time_of_day_vibe (late-night)
    const before = engine.generateNextDjSet(
      { localHour: 23 },
      { profileId: "default", now: () => new Date("2026-12-22T23:00:00.000Z") },
    );
    expect(before.set.kind).toBe("time_of_day_vibe");

    // User repeatedly early-skips and pivots away from time_of_day_vibe / late-night,
    // while completing energy_lift / hype tracks
    for (let i = 0; i < 3; i += 1) {
      db.djFeedback.record({
        profileId: "default",
        chapterKind: "time_of_day_vibe",
        vibeSlug: "late-night",
        artist: "Luna Wave",
        trackId: "t-night-1",
        event: "pivot_set",
        createdAt: `2026-12-22T22:0${i}:00.000Z`,
      });
      db.djFeedback.record({
        profileId: "default",
        chapterKind: "energy_lift",
        vibeSlug: "hype",
        artist: "Pulse Runner",
        trackId: "t-hype-1",
        event: "completed",
        createdAt: `2026-12-22T22:1${i}:00.000Z`,
      });
    }

    const after = engine.generateNextDjSet(
      { localHour: 23 },
      { profileId: "default", now: () => new Date("2026-12-22T23:00:00.000Z") },
    );
    expect(after.set.kind).not.toBe("time_of_day_vibe");
    expect(after.set.kind).toBe("energy_lift");
  });

  it("sequences chapters with FlowOrder (including energy-up and anchorTrackId continuity) and avoids recent-track & back-to-back chapter repeats", () => {
    const db = createTestDb();
    seedLibrary(db, createDiverseCatalog());
    const engine = createPlaylistEngine({ sqlite: db.queryClient });

    // Force energy_lift with contrasting energies to verify FlowOrder energy-up ordering
    const recentKinds: DjChapterKind[] = [];
    const seenTrackIds: string[] = [];

    const first = engine.generateNextDjSet(
      { localHour: 23, recentTrackIds: seenTrackIds, recentChapterKinds: recentKinds },
      { profileId: "default", now: () => new Date("2026-12-22T23:00:00.000Z") },
    );
    expect(first.tracks.length).toBeGreaterThanOrEqual(3);
    recentKinds.push(first.set.kind);
    seenTrackIds.push(...first.set.trackIds);

    // Pivot away from late-night chill -> must choose a contrasting non-duplicate chapter with zero track overlap
    const second = engine.generateNextDjSet(
      {
        localHour: 23,
        recentTrackIds: seenTrackIds,
        recentChapterKinds: recentKinds,
        pivotRequested: true,
        previousChapterKind: first.set.kind,
        previousVibeSlug: first.set.vibeSlug,
        anchorTrackId: first.set.trackIds[first.set.trackIds.length - 1],
      },
      { profileId: "default", now: () => new Date("2026-12-22T23:05:00.000Z") },
    );
    expect(second.tracks.length).toBeGreaterThanOrEqual(3);
    expect(second.set.kind).not.toBe(first.set.kind);
    for (const id of second.set.trackIds) {
      expect(seenTrackIds).not.toContain(id);
    }

    // Verify energy_lift tracks ascend in energy via FlowOrder energy-up
    const energyLiftTracks = engine.generateNextDjSet(
      {
        localHour: 15,
        recentChapterKinds: [
          "time_of_day_vibe",
          "genre_deep_dive",
          "artist_spotlight",
          "fresh_additions",
        ],
        pivotRequested: true,
        previousChapterKind: "time_of_day_vibe",
        previousVibeSlug: "late-night",
      },
      { profileId: "default", now: () => new Date("2026-12-22T15:00:00.000Z") },
    );
    expect(energyLiftTracks.set.kind).toBe("energy_lift");
    const energies = energyLiftTracks.tracks.map((t) => {
      const analysis = db.eq.getTrackAudioAnalysis(t.id);
      return analysis?.audioFeatures?.energy ?? 0;
    });
    expect(energies[0]).toBeLessThanOrEqual(energies[energies.length - 1] ?? 1);
  });

  it("enforces fail-closed FamilyMode and Hide Live Recordings (with liked override)", () => {
    const db = createTestDb();
    seedLibrary(db, [
      {
        id: "exp-uncleaned",
        title: "Raw Uncleaned",
        artist: "Explicit Artist",
        genres: ["hip-hop"],
        tags: ["hype"],
        contentRating: "explicit",
      },
      {
        id: "exp-with-generated-clean",
        title: "Generated Cleanable",
        artist: "Cleanable Artist",
        genres: ["hip-hop"],
        tags: ["hype"],
        contentRating: "explicit",
      },
      {
        id: "exp-broken-linked",
        title: "Broken Link Explicit",
        artist: "Broken Artist",
        genres: ["hip-hop"],
        tags: ["hype"],
        contentRating: "explicit",
      },
      {
        id: "explicit-target",
        title: "Explicit Target",
        artist: "Broken Artist",
        genres: ["hip-hop"],
        contentRating: "clean",
      },
      {
        id: "live-unliked",
        title: "Anthem (Live at Red Rocks)",
        artist: "Live Band",
        genres: ["rock"],
        tags: ["car"],
        contentRating: "clean",
      },
      {
        id: "live-liked",
        title: "Encore (Live at Wembley)",
        artist: "Live Band",
        genres: ["rock"],
        tags: ["car"],
        contentRating: "clean",
      },
      {
        id: "clean-studio-1",
        title: "Studio One",
        artist: "Studio A",
        genres: ["rock"],
        tags: ["car"],
        contentRating: "clean",
      },
      {
        id: "clean-studio-2",
        title: "Studio Two",
        artist: "Studio B",
        genres: ["rock"],
        tags: ["car"],
        contentRating: "clean",
      },
    ]);

    db.cleanVariants.setVariant("exp-with-generated-clean", {
      kind: "generated_audio",
      generatedAudioPath: "exp-with-generated-clean/clean.opus",
    });
    // Link exp-broken-linked to explicit-target while clean, then later mark target explicit (must fail closed!)
    db.cleanVariants.setVariant("exp-broken-linked", {
      kind: "linked_track",
      linkedTrackId: "explicit-target",
    });
    db.tracks.setContentRating("explicit-target", "explicit", "manual");
    db.tracks.setPreference("live-liked", "liked", "default");

    const engine = createPlaylistEngine({ sqlite: db.queryClient });
    const res = engine.generateNextDjSet(
      { localHour: 14 },
      { profileId: "default", familyMode: true, hideLiveRecordings: true },
    );

    const ids = new Set(res.set.trackIds);
    expect(ids.has("exp-uncleaned")).toBe(false);
    expect(ids.has("exp-broken-linked")).toBe(false);
    expect(ids.has("explicit-target")).toBe(false);
    expect(ids.has("live-unliked")).toBe(false);
    expect(res.tracks.length).toBeGreaterThanOrEqual(3);

    // Every returned track must satisfy FamilyMode + Hide Live Recordings
    for (const track of res.tracks) {
      if (track.contentRating === "explicit") {
        expect(track.cleanVariantKind).toBe("generated_audio");
      }
      if (track.id === "live-liked") {
        expect(track.preference).toBe("liked");
      }
    }
  });
});
