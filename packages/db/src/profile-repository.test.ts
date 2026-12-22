import {
  BUILT_IN_LISTENING_PROFILES,
  BUILT_IN_STARTER_SMART_PLAYLISTS,
  DEFAULT_PROFILE_ID,
  DEFAULT_PROFILE_NAME,
} from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { type HumDatabase, HumDatabaseError, openHumDatabase } from "./index.js";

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

describe("@hum/db multi-user Profiles & isolation", () => {
  it("seeds default Gavin profile, creates Brother with built-in EQ & starter SmartPlaylists, and enforces deletion guards", () => {
    const db = createTestDb();

    const initialProfiles = db.profiles.list();
    expect(initialProfiles).toHaveLength(1);
    expect(initialProfiles[0]).toMatchObject({
      id: DEFAULT_PROFILE_ID,
      name: DEFAULT_PROFILE_NAME,
      avatarColor: "indigo",
      hasPin: false,
      isDefault: true,
    });
    expect(db.profiles.getDefault().id).toBe(DEFAULT_PROFILE_ID);

    // Deleting the last remaining profile must be rejected.
    expect(() => db.profiles.delete(DEFAULT_PROFILE_ID)).toThrow(HumDatabaseError);

    // Creating a second profile automatically seeds built-in ListeningProfiles, starter SmartPlaylists, and ProfileSettings.
    const brother = db.profiles.create({
      name: "Brother",
      avatarColor: "emerald",
      pinHash: "scrypt$test-salt$test-hash",
    });
    expect(brother.name).toBe("Brother");
    expect(brother.avatarColor).toBe("emerald");
    expect(brother.hasPin).toBe(true);
    expect(brother.isDefault).toBe(false);
    expect("pinHash" in brother).toBe(false);
    expect(db.profiles.getPinHashById(brother.id)).toBe("scrypt$test-salt$test-hash");

    // Case-insensitive duplicate profile names are rejected.
    expect(() => db.profiles.create({ name: "brother" })).toThrow(HumDatabaseError);

    // Built-in ListeningProfiles seeded in canonical order for Brother.
    const brotherEqProfiles = db.eq.listProfiles(brother.id);
    expect(brotherEqProfiles.map((p) => p.name)).toEqual(
      BUILT_IN_LISTENING_PROFILES.map((seed) => seed.name),
    );
    expect(brotherEqProfiles.every((p) => p.isBuiltIn)).toBe(true);

    // Starter SmartPlaylists seeded for Brother without colliding with Gavin.
    const brotherSmartPlaylists = db.smartPlaylists.list(brother.id);
    expect(brotherSmartPlaylists.map((sp) => sp.name).sort()).toEqual(
      BUILT_IN_STARTER_SMART_PLAYLISTS.map((seed) => seed.name).sort(),
    );
    expect(db.smartPlaylists.list(DEFAULT_PROFILE_ID)).toHaveLength(0);

    // Profile update supports renaming, recoloring, and clearing PIN.
    const updatedBrother = db.profiles.update(brother.id, {
      name: "Sam",
      avatarColor: "amber",
      pinHash: null,
    });
    expect(updatedBrother).toMatchObject({
      id: brother.id,
      name: "Sam",
      avatarColor: "amber",
      hasPin: false,
    });
    expect(db.profiles.getPinHashById(brother.id)).toBeNull();
  });

  it("isolates Preferences, Playlists, SmartPlaylists, PlayEvents/Recap, Home, Search, Browse, EQ, and FamilyMode between profiles while sharing tracks/artwork/clean variants", () => {
    const db = createTestDb();
    const brother = db.profiles.create({ name: "Brother", avatarColor: "sky" });

    const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });
    const artworkHash = "a".repeat(64);
    db.artwork.upsert({ hash: artworkHash, mimeType: "image/jpeg", sizeBytes: 4096 });

    const trackA = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "rock/anthem.opus",
      contentHash: "hash-a",
      artworkHash,
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 210,
      sizeBytes: 3000,
      mtimeMs: 1000,
      metadata: {
        title: "Midnight Anthem",
        artist: "Starlight",
        album: "Night Drive",
        albumArtist: "Starlight",
        trackNumber: 1,
        year: 2025,
        genres: ["rock"],
      },
    });

    const liveTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "live/encore.opus",
      contentHash: "hash-live",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 260,
      sizeBytes: 3500,
      mtimeMs: 1001,
      metadata: {
        title: "Encore (Live at Red Rocks)",
        artist: "Starlight",
        album: "Live at Red Rocks",
        albumArtist: "Starlight",
        trackNumber: 1,
        year: 2024,
        genres: ["rock"],
      },
    });

    const explicitTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "hiphop/raw.opus",
      contentHash: "hash-exp",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 190,
      sizeBytes: 2800,
      mtimeMs: 1002,
      metadata: {
        title: "Raw Energy",
        artist: "MC Loud",
        album: "Uncut",
        albumArtist: "MC Loud",
        trackNumber: 1,
        year: 2025,
        genres: ["hip-hop"],
      },
      contentRating: "explicit",
      contentRatingSource: "tag",
    });

    const cleanTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "hiphop/clean.opus",
      contentHash: "hash-clean",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 190,
      sizeBytes: 2800,
      mtimeMs: 1003,
      metadata: {
        title: "Raw Energy (Clean)",
        artist: "MC Loud",
        album: "Clean Cuts",
        albumArtist: "MC Loud",
        trackNumber: 1,
        year: 2025,
        genres: ["hip-hop"],
      },
      contentRating: "clean",
      contentRatingSource: "manual",
    });

    // Shared CleanVariant visible to both profiles.
    db.cleanVariants.setVariant(explicitTrack.id, {
      kind: "linked_track",
      linkedTrackId: cleanTrack.id,
    });
    expect(db.tracks.getById(explicitTrack.id, DEFAULT_PROFILE_ID)?.cleanVariantKind).toBe(
      "linked_track",
    );
    expect(db.tracks.getById(explicitTrack.id, brother.id)?.cleanVariantKind).toBe("linked_track");

    // 1. Preferences isolation
    db.tracks.setPreference(trackA.id, "liked", DEFAULT_PROFILE_ID);
    db.tracks.setPreference(trackA.id, "disliked", brother.id);
    db.tracks.setPreference(liveTrack.id, "liked", DEFAULT_PROFILE_ID);

    expect(db.tracks.getById(trackA.id, DEFAULT_PROFILE_ID)?.preference).toBe("liked");
    expect(db.tracks.getById(trackA.id, brother.id)?.preference).toBe("disliked");
    expect(db.tracks.list({ preference: "liked", profileId: DEFAULT_PROFILE_ID }).totalCount).toBe(
      2,
    );
    expect(db.tracks.list({ preference: "liked", profileId: brother.id }).totalCount).toBe(0);
    expect(db.tracks.list({ preference: "disliked", profileId: brother.id }).items[0]?.id).toBe(
      trackA.id,
    );

    // Live recording liked override is scoped per profile!
    expect(db.tracks.getLiveRecordingCounts(DEFAULT_PROFILE_ID)).toEqual({
      hiddenLiveTrackCount: 0,
      likedLiveTrackCount: 1,
    });
    expect(db.tracks.getLiveRecordingCounts(brother.id)).toEqual({
      hiddenLiveTrackCount: 1,
      likedLiveTrackCount: 0,
    });
    expect(
      db.browse
        .listAlbums({ hideLiveRecordings: true, profileId: DEFAULT_PROFILE_ID })
        .items.map((a) => a.album),
    ).toContain("Live at Red Rocks");
    expect(
      db.browse
        .listAlbums({ hideLiveRecordings: true, profileId: brother.id })
        .items.map((a) => a.album),
    ).not.toContain("Live at Red Rocks");

    // 2. Manual Playlists isolation (including cross-profile ID access protection)
    const gavinPlaylist = db.playlists.create(
      { name: "Gavin Mix", trackIds: [trackA.id] },
      DEFAULT_PROFILE_ID,
    );
    const brotherPlaylist = db.playlists.create(
      { name: "Brother Gym", trackIds: [explicitTrack.id] },
      brother.id,
    );
    expect(db.playlists.list(DEFAULT_PROFILE_ID).map((p) => p.name)).toEqual(["Gavin Mix"]);
    expect(db.playlists.list(brother.id).map((p) => p.name)).toEqual(["Brother Gym"]);
    expect(db.playlists.getById(gavinPlaylist.id, brother.id)).toBeNull();
    expect(db.playlists.getById(brotherPlaylist.id, DEFAULT_PROFILE_ID)).toBeNull();
    expect(db.playlists.delete(gavinPlaylist.id, brother.id)).toBe(false);

    // 3. SmartPlaylists isolation
    const gavinSmart = db.smartPlaylists.create(
      {
        name: "Gavin Favorites",
        ruleGroup: {
          combinator: "and",
          conditions: [{ field: "preference", operator: "equals", value: "liked" }],
          groups: [],
        },
        sortOrder: { field: "addedAt", direction: "desc" },
        limit: 50,
      },
      DEFAULT_PROFILE_ID,
    );
    expect(db.smartPlaylists.getById(gavinSmart.id, brother.id)).toBeNull();
    expect(db.smartPlaylists.delete(gavinSmart.id, brother.id)).toBe(false);

    // 4. Universal Search scopes playlists & smart playlists per profile
    const gavinSearch = db.search.search({ query: "Gavin", profileId: DEFAULT_PROFILE_ID });
    expect(gavinSearch.playlists.map((p) => p.id)).toEqual([gavinPlaylist.id]);
    expect(gavinSearch.smartPlaylists.map((sp) => sp.id)).toEqual([gavinSmart.id]);

    const brotherSearch = db.search.search({ query: "Gavin", profileId: brother.id });
    expect(brotherSearch.playlists).toHaveLength(0);
    expect(brotherSearch.smartPlaylists).toHaveLength(0);

    // 5. PlayEvents, Recap, Artist play stats, and Home shelves isolation
    const now = new Date("2026-06-20T12:00:00.000Z");
    const gavinPlay = db.stats.recordPlayEvent(
      trackA.id,
      { listenedSeconds: 200, completed: true, playedAt: "2026-06-19T10:00:00.000Z" },
      DEFAULT_PROFILE_ID,
    );
    expect(gavinPlay?.track.playCount).toBe(1);
    expect(db.tracks.getById(trackA.id, brother.id)?.playCount).toBe(0);

    const brotherPlay = db.stats.recordPlayEvent(
      explicitTrack.id,
      { listenedSeconds: 180, completed: true, playedAt: "2026-06-19T11:00:00.000Z" },
      brother.id,
    );
    expect(brotherPlay?.track.playCount).toBe(1);
    expect(db.tracks.getById(explicitTrack.id, DEFAULT_PROFILE_ID)?.playCount).toBe(0);

    const gavinRecap = db.stats.getRecap({ range: "7d", now, profileId: DEFAULT_PROFILE_ID });
    expect(gavinRecap.totalPlays).toBe(1);
    expect(gavinRecap.topTracks.map((t) => t.track.id)).toEqual([trackA.id]);

    const brotherRecap = db.stats.getRecap({ range: "7d", now, profileId: brother.id });
    expect(brotherRecap.totalPlays).toBe(1);
    expect(brotherRecap.topTracks.map((t) => t.track.id)).toEqual([explicitTrack.id]);

    expect(
      db.artistTopTracks.listArtistPlayStats("Starlight", DEFAULT_PROFILE_ID).get(trackA.id)
        ?.playEventsCount,
    ).toBe(1);
    expect(db.artistTopTracks.listArtistPlayStats("Starlight", brother.id).size).toBe(0);

    const gavinHome = db.home.getHomeShelves({ now, profileId: DEFAULT_PROFILE_ID });
    const brotherHome = db.home.getHomeShelves({ now, profileId: brother.id });
    expect(gavinHome.recentlyPlayed).toHaveLength(1);
    expect(gavinHome.recentlyPlayed[0]).toMatchObject({
      kind: "album",
      album: { album: "Night Drive" },
    });
    expect(brotherHome.recentlyPlayed).toHaveLength(1);
    expect(brotherHome.recentlyPlayed[0]).toMatchObject({
      kind: "album",
      album: { album: "Uncut" },
    });
    expect(gavinHome.unheardGems.map((t) => t.id)).toContain(explicitTrack.id);
    expect(brotherHome.unheardGems.map((t) => t.id)).not.toContain(explicitTrack.id);
    expect(brotherHome.unheardGems.map((t) => t.id)).not.toContain(trackA.id); // disliked by brother

    // 6. EQ ListeningProfiles & TrackEqOverrides isolation
    const gavinEq = db.eq.createProfile(
      {
        name: "Custom Studio",
        bands: { hz60: 3, hz230: 0, hz910: 0, hz3600: 1, hz14000: 2 },
        preampDb: -1,
      },
      DEFAULT_PROFILE_ID,
    );
    const brotherEq = db.eq.createProfile(
      {
        name: "Custom Studio",
        bands: { hz60: -2, hz230: 1, hz910: 0, hz3600: 0, hz14000: 1 },
        preampDb: 0,
      },
      brother.id,
    );
    expect(db.eq.getProfileById(gavinEq.id, brother.id)).toBeNull();
    expect(db.eq.getProfileById(brotherEq.id, DEFAULT_PROFILE_ID)).toBeNull();

    db.eq.upsertTrackOverride(
      trackA.id,
      { bands: { hz60: 4, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 }, preampDb: -2 },
      DEFAULT_PROFILE_ID,
    );
    db.eq.upsertTrackOverride(
      trackA.id,
      { bands: { hz60: -3, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 }, preampDb: 1 },
      brother.id,
    );
    expect(db.eq.getTrackOverride(trackA.id, DEFAULT_PROFILE_ID)?.bands.hz60).toBe(4);
    expect(db.eq.getTrackOverride(trackA.id, brother.id)?.bands.hz60).toBe(-3);

    // 7. ProfileSettings / FamilyMode isolation (both profileSettings & settings facade stay in sync)
    db.settings.setFamilyMode(true, brother.id);
    db.profileSettings.update({ crossfadeSeconds: 6, smartCrossfade: false }, brother.id);

    expect(db.settings.getFamilyMode(DEFAULT_PROFILE_ID)).toBe(false);
    expect(db.settings.getFamilyMode(brother.id)).toBe(true);
    expect(db.profileSettings.get(DEFAULT_PROFILE_ID)).toMatchObject({
      familyMode: false,
      crossfadeSeconds: 0,
      smartCrossfade: true,
    });
    expect(db.profileSettings.get(brother.id)).toMatchObject({
      familyMode: true,
      crossfadeSeconds: 6,
      smartCrossfade: false,
    });

    // 8. Deleting Brother cascades all personal rows cleanly without touching shared tracks or Gavin's data!
    expect(db.profiles.delete(brother.id)).toBe(true);
    expect(db.profiles.getById(brother.id)).toBeNull();

    // Shared library entities are untouched
    expect(db.tracks.list({ profileId: DEFAULT_PROFILE_ID }).totalCount).toBe(4);
    expect(db.artwork.getByHash(artworkHash)).not.toBeNull();
    expect(db.cleanVariants.getByTrackId(explicitTrack.id)?.kind).toBe("linked_track");

    // Gavin's personal data is untouched
    expect(db.tracks.getById(trackA.id, DEFAULT_PROFILE_ID)?.preference).toBe("liked");
    expect(db.playlists.list(DEFAULT_PROFILE_ID).map((p) => p.id)).toEqual([gavinPlaylist.id]);
    expect(db.eq.getTrackOverride(trackA.id, DEFAULT_PROFILE_ID)?.bands.hz60).toBe(4);
    expect(db.stats.getRecap({ range: "7d", now, profileId: DEFAULT_PROFILE_ID }).totalPlays).toBe(
      1,
    );

    // Brother's personal rows were cascaded away
    const leftoverCounts = db.queryClient
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM profile_track_preferences WHERE profile_id = ?) AS prefs,
           (SELECT COUNT(*) FROM profile_settings WHERE profile_id = ?) AS settings,
           (SELECT COUNT(*) FROM playlists WHERE profile_id = ?) AS playlists,
           (SELECT COUNT(*) FROM smart_playlists WHERE profile_id = ?) AS smart_playlists,
           (SELECT COUNT(*) FROM play_events WHERE profile_id = ?) AS play_events,
           (SELECT COUNT(*) FROM listening_profiles WHERE profile_id = ?) AS listening_profiles,
           (SELECT COUNT(*) FROM track_eq_overrides WHERE profile_id = ?) AS eq_overrides`,
      )
      .all(brother.id, brother.id, brother.id, brother.id, brother.id, brother.id, brother.id)[0];
    expect(leftoverCounts).toEqual({
      prefs: 0,
      settings: 0,
      playlists: 0,
      smart_playlists: 0,
      play_events: 0,
      listening_profiles: 0,
      eq_overrides: 0,
    });
  });

  it("promotes the next profile to default if the original default profile is deleted", () => {
    const db = createTestDb();
    const brother = db.profiles.create({ name: "Brother", avatarColor: "rose" });

    expect(db.profiles.delete(DEFAULT_PROFILE_ID)).toBe(true);
    const nextDefault = db.profiles.getDefault();
    expect(nextDefault.id).toBe(brother.id);
    expect(nextDefault.isDefault).toBe(true);

    // Now Brother is the last remaining profile and cannot be deleted.
    expect(() => db.profiles.delete(brother.id)).toThrow(HumDatabaseError);
  });
});
