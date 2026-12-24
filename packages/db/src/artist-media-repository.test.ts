import { describe, expect, it } from "vitest";
import { openHumDatabase } from "./database.js";

function seedOwnedTrack(
  db: ReturnType<typeof openHumDatabase>,
  rootId: string,
  params: {
    readonly id: string;
    readonly artist: string;
    readonly title: string;
    readonly genres: readonly string[];
    readonly missing?: boolean;
    readonly artworkHash?: string | null;
  },
): void {
  db.tracks.upsertTrack({
    id: params.id,
    libraryRootId: rootId,
    relativePath: `${params.id}.opus`,
    contentHash: `hash-${params.id}`,
    artworkHash: params.artworkHash ?? null,
    codec: "opus",
    bitrateKbps: 160,
    durationSeconds: 185,
    sizeBytes: 2048,
    mtimeMs: 1_700_000_000_000,
    metadata: {
      title: params.title,
      artist: params.artist,
      album: `${params.artist} Album`,
      albumArtist: params.artist,
      trackNumber: 1,
      year: 2024,
      genres: params.genres,
    },
    missing: params.missing ?? false,
  });
}

describe("ArtistMediaRepository", () => {
  it("normalizes artist keys, protects manual_override = 1 on enrichment upserts, and applies partial overrides", () => {
    const db = openHumDatabase({ path: ":memory:" });
    try {
      const initial = db.artistMedia.upsertEnriched({
        artistKey: "blink-182",
        displayName: "blink-182",
        bio: "Auto-fetched bio",
        portraitPath: "aaaaaaaaaaaaaaaaaaaaaaaa/portrait-1111111111111111.jpg",
        accentHex: "#4f46e5",
        source: "mixed",
      });
      expect(initial.skippedManual).toBe(false);
      expect(initial.record.artistKey).toBe("blink 182");

      // Case/punctuation variations resolve to the same canonical artist_key.
      expect(db.artistMedia.getByArtistKey("BLINK 182")?.bio).toBe("Auto-fetched bio");

      // Manual override locks the record with manual_override = 1.
      const overridden = db.artistMedia.applyManualOverride({
        artistKey: "blink-182",
        displayName: "blink-182",
        bio: "Curated custom bio",
        heroVideoPath: "aaaaaaaaaaaaaaaaaaaaaaaa/hero_video-2222222222222222.mp4",
      });
      expect(overridden.manualOverride).toBe(true);
      expect(overridden.source).toBe("manual");
      expect(overridden.bio).toBe("Curated custom bio");
      // Unspecified portraitPath is preserved from the existing row.
      expect(overridden.portraitPath).toBe(
        "aaaaaaaaaaaaaaaaaaaaaaaa/portrait-1111111111111111.jpg",
      );
      expect(overridden.heroVideoPath).toBe(
        "aaaaaaaaaaaaaaaaaaaaaaaa/hero_video-2222222222222222.mp4",
      );

      // Subsequent automatic enrichment MUST NOT overwrite manual_override = 1.
      const blocked = db.artistMedia.upsertEnriched({
        artistKey: "blink-182",
        displayName: "blink-182",
        bio: "Overwrite attempt",
        portraitPath: "aaaaaaaaaaaaaaaaaaaaaaaa/portrait-9999999999999999.jpg",
        heroVideoPath: null,
        source: "deezer",
      });
      expect(blocked.skippedManual).toBe(true);
      expect(blocked.record.bio).toBe("Curated custom bio");
      expect(blocked.record.portraitPath).toBe(
        "aaaaaaaaaaaaaaaaaaaaaaaa/portrait-1111111111111111.jpg",
      );
      expect(blocked.record.heroVideoPath).toBe(
        "aaaaaaaaaaaaaaaaaaaaaaaa/hero_video-2222222222222222.mp4",
      );
    } finally {
      db.close();
    }
  });

  it("strictly filters SimilarArtists to owned non-missing artists in SQLite", () => {
    const db = openHumDatabase({ path: ":memory:" });
    try {
      const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });
      const sumArtwork = "a".repeat(64);
      db.artwork.upsert({ hash: sumArtwork, mimeType: "image/jpeg", sizeBytes: 512 });

      seedOwnedTrack(db, root.id, {
        id: "trk-blink",
        artist: "blink-182",
        title: "All The Small Things",
        genres: ["Pop Punk", "Rock"],
      });
      seedOwnedTrack(db, root.id, {
        id: "trk-sum",
        artist: "Sum 41",
        title: "Fat Lip",
        genres: ["Pop Punk"],
        artworkHash: sumArtwork,
      });
      seedOwnedTrack(db, root.id, {
        id: "trk-missing",
        artist: "Missing Band",
        title: "Gone",
        genres: ["Pop Punk"],
        missing: true,
      });

      db.artistMedia.upsert({
        artistKey: "Sum 41",
        displayName: "Sum 41",
        portraitPath: "bbbbbbbbbbbbbbbbbbbbbbbb/portrait-abcdef1234567890.jpg",
        source: "deezer",
      });

      db.artistMedia.replaceSimilarArtists({
        artistKey: "blink-182",
        items: [
          { similarArtistKey: "Sum 41", score: 0.91, source: "hybrid" },
          { similarArtistKey: "Missing Band", score: 0.85, source: "deezer" },
          { similarArtistKey: "Unowned Artist", score: 0.99, source: "deezer" },
          { similarArtistKey: "blink-182", score: 1.0, source: "deezer" },
        ],
      });

      // Only owned non-missing artist "Sum 41" is returned.
      const similar = db.artistMedia.listOwnedSimilarArtists("blink-182");
      expect(similar).toEqual([
        {
          artistKey: "sum 41",
          displayName: "Sum 41",
          score: 0.91,
          source: "hybrid",
          portraitPath: "bbbbbbbbbbbbbbbbbbbbbbbb/portrait-abcdef1234567890.jpg",
          fallbackArtworkHash: sumArtwork,
        },
      ]);

      // Marking Sum 41's track missing immediately hides Sum 41 from owned SimilarArtists.
      seedOwnedTrack(db, root.id, {
        id: "trk-sum",
        artist: "Sum 41",
        title: "Fat Lip",
        genres: ["Pop Punk"],
        missing: true,
      });
      expect(db.artistMedia.listOwnedSimilarArtists("blink-182")).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("aggregates owned artist profiles with genres and AudioFeatures for local similarity", () => {
    const db = openHumDatabase({ path: ":memory:" });
    try {
      const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });
      seedOwnedTrack(db, root.id, {
        id: "trk-1",
        artist: "Daft Punk",
        title: "One More Time",
        genres: ["Electronic", "French House"],
      });
      db.eq.upsertTrackAudioAnalysis("trk-1", {
        integratedLufs: -11,
        recommendedPreampDb: 0,
        autoEqBands: { hz60: 0, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
        audioFeatures: {
          bpm: 123,
          musicalKey: "10B",
          energy: 0.86,
          valence: 0.78,
          introSilenceMs: 100,
          outroSilenceMs: 400,
          featuresSource: "python_dsp",
        },
      });

      const profiles = db.artistMedia.listOwnedArtistProfiles();
      expect(profiles).toHaveLength(1);
      expect(profiles[0]).toMatchObject({
        artistKey: "daft punk",
        displayName: "Daft Punk",
        trackCount: 1,
        genreCounts: { electronic: 1, "french house": 1 },
        avgBpm: 123,
        avgEnergy: 0.86,
        avgValence: 0.78,
      });
    } finally {
      db.close();
    }
  });
});
