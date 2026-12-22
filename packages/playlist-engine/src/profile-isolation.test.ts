import { type HumDatabase, openHumDatabase } from "@hum/db";
import { DEFAULT_PROFILE_ID } from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { compileSmartPlaylistQuery, createPlaylistEngine } from "./index.js";

const openDbs: HumDatabase[] = [];

function createTestDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDbs.push(db);
  return db;
}

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
});

describe("@hum/playlist-engine multi-profile isolation", () => {
  it("scopes SmartPlaylist preference, playCount, hideLiveRecordings, and Radio strictly by profileId", () => {
    const db = createTestDb();
    const brother = db.profiles.create({ name: "Brother", avatarColor: "emerald" });
    const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });

    const track1 = db.tracks.upsertTrack({
      id: "trk-synth-1",
      libraryRootId: root.id,
      relativePath: "synth/one.opus",
      contentHash: "h1",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 210,
      sizeBytes: 3000,
      mtimeMs: 1000,
      metadata: {
        title: "Neon Pulse",
        artist: "Synthwave Co",
        album: "Night City",
        albumArtist: "Synthwave Co",
        trackNumber: 1,
        year: 2024,
        genres: ["Synth-Pop"],
      },
      tags: ["late-night"],
    });

    const track2 = db.tracks.upsertTrack({
      id: "trk-synth-2",
      libraryRootId: root.id,
      relativePath: "synth/two.opus",
      contentHash: "h2",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 3000,
      mtimeMs: 1001,
      metadata: {
        title: "Midnight Glow",
        artist: "Chrome Echo",
        album: "Night City",
        albumArtist: "Chrome Echo",
        trackNumber: 2,
        year: 2024,
        genres: ["Synth-Pop"],
      },
      tags: ["late-night"],
    });

    const liveTrack = db.tracks.upsertTrack({
      id: "trk-live-1",
      libraryRootId: root.id,
      relativePath: "synth/live.opus",
      contentHash: "h3",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 250,
      sizeBytes: 3500,
      mtimeMs: 1002,
      metadata: {
        title: "Neon Pulse (Live at Red Rocks)",
        artist: "Synthwave Co",
        album: "Live Tour",
        albumArtist: "Synthwave Co",
        trackNumber: 1,
        year: 2025,
        genres: ["Synth-Pop"],
      },
      tags: ["late-night"],
    });

    // Gavin likes track1 & liveTrack, dislikes track2, and plays track1 twice.
    db.tracks.setPreference(track1.id, "liked", DEFAULT_PROFILE_ID);
    db.tracks.setPreference(liveTrack.id, "liked", DEFAULT_PROFILE_ID);
    db.tracks.setPreference(track2.id, "disliked", DEFAULT_PROFILE_ID);
    db.stats.recordPlayEvent(
      track1.id,
      { listenedSeconds: 180, completed: true, playedAt: "2026-06-15T10:00:00.000Z" },
      DEFAULT_PROFILE_ID,
    );
    db.stats.recordPlayEvent(
      track1.id,
      { listenedSeconds: 180, completed: true, playedAt: "2026-06-15T11:00:00.000Z" },
      DEFAULT_PROFILE_ID,
    );

    // Brother likes track2, dislikes track1, and has 0 plays on track1 (1 play on track2).
    db.tracks.setPreference(track2.id, "liked", brother.id);
    db.tracks.setPreference(track1.id, "disliked", brother.id);
    db.stats.recordPlayEvent(
      track2.id,
      { listenedSeconds: 150, completed: true, playedAt: "2026-06-15T12:00:00.000Z" },
      brother.id,
    );

    const engine = createPlaylistEngine({ sqlite: db.queryClient });

    // 1. Default disliked exclusion + Liked rule isolation
    const likedSpec = {
      ruleGroup: {
        combinator: "and" as const,
        conditions: [
          { field: "preference" as const, operator: "equals" as const, value: "liked" as const },
        ],
        groups: [],
      },
      sortOrder: { field: "title" as const, direction: "asc" as const },
      limit: null,
    };

    const gavinLiked = engine.evaluate(likedSpec, { profileId: DEFAULT_PROFILE_ID });
    const brotherLiked = engine.evaluate(likedSpec, { profileId: brother.id });
    expect(gavinLiked.map((t) => t.id)).toEqual([track1.id, liveTrack.id]);
    expect(brotherLiked.map((t) => t.id)).toEqual([track2.id]);

    // 2. Unheard Gems (playCount = 0) isolation
    const unheardSpec = {
      ruleGroup: {
        combinator: "and" as const,
        conditions: [{ field: "playCount" as const, operator: "equals" as const, value: 0 }],
        groups: [],
      },
      sortOrder: { field: "title" as const, direction: "asc" as const },
      limit: null,
    };
    const gavinUnheard = engine.evaluate(unheardSpec, { profileId: DEFAULT_PROFILE_ID });
    const brotherUnheard = engine.evaluate(unheardSpec, { profileId: brother.id });
    // Gavin played track1 (2x) and disliked track2 -> only liveTrack is unheard & non-disliked.
    expect(gavinUnheard.map((t) => t.id)).toEqual([liveTrack.id]);
    // Brother played track2 (1x) and disliked track1 -> only liveTrack is unheard & non-disliked.
    expect(brotherUnheard.map((t) => t.id)).toEqual([liveTrack.id]);

    // 3. Most Played (playCount >= 1) isolation
    const mostPlayedSpec = {
      ruleGroup: {
        combinator: "and" as const,
        conditions: [{ field: "playCount" as const, operator: "gte" as const, value: 1 }],
        groups: [],
      },
      sortOrder: { field: "playCount" as const, direction: "desc" as const },
      limit: 50,
    };
    expect(
      engine
        .evaluate(mostPlayedSpec, { profileId: DEFAULT_PROFILE_ID })
        .map((t) => [t.id, t.playCount]),
    ).toEqual([[track1.id, 2]]);
    expect(
      engine.evaluate(mostPlayedSpec, { profileId: brother.id }).map((t) => [t.id, t.playCount]),
    ).toEqual([[track2.id, 1]]);

    // 4. hideLiveRecordings honors per-profile liked override
    const allSpec = {
      ruleGroup: { combinator: "and" as const, conditions: [], groups: [] },
      sortOrder: { field: "title" as const, direction: "asc" as const },
      limit: null,
    };
    expect(
      engine
        .evaluate(allSpec, { hideLiveRecordings: true, profileId: DEFAULT_PROFILE_ID })
        .map((t) => t.id),
    ).toContain(liveTrack.id);
    expect(
      engine
        .evaluate(allSpec, { hideLiveRecordings: true, profileId: brother.id })
        .map((t) => t.id),
    ).not.toContain(liveTrack.id);

    // 5. Owned-library Radio honors per-profile dislikes & likes
    const gavinRadio = engine.generateRadio(
      { seed: { kind: "track", trackId: track1.id }, limit: 10 },
      { profileId: DEFAULT_PROFILE_ID },
    );
    // track2 is disliked by Gavin -> excluded from Gavin's Radio.
    expect(gavinRadio.tracks.map((t) => t.id)).not.toContain(track2.id);

    const brotherRadio = engine.generateRadio(
      { seed: { kind: "track", trackId: track2.id }, limit: 10 },
      { profileId: brother.id },
    );
    // track1 is disliked by Brother -> excluded from Brother's Radio.
    expect(brotherRadio.tracks.map((t) => t.id)).not.toContain(track1.id);
    expect(brotherRadio.tracks.map((t) => t.id)).toContain(liveTrack.id);

    // 6. SQL parameterization & placeholder parity under adversarial profileId input
    const maliciousProfileId = "' OR 1=1; DROP TABLE tracks; --";
    const compiled = compileSmartPlaylistQuery(mostPlayedSpec, {
      profileId: maliciousProfileId,
      hideLiveRecordings: true,
      familyMode: true,
    });
    const placeholderCount = (compiled.sql.match(/\?/g) ?? []).length;
    expect(placeholderCount).toBe(compiled.params.length);
    expect(compiled.sql).not.toContain("DROP TABLE");
    expect(compiled.sql).not.toContain(maliciousProfileId);
    expect(compiled.params).toContain(maliciousProfileId);
  });
});
