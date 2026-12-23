import { afterEach, describe, expect, it } from "vitest";
import { type HumDatabase, openHumDatabase } from "./index.js";

const openDbs: HumDatabase[] = [];

function createTestDb(): { readonly db: HumDatabase; readonly rootId: string } {
  const db = openHumDatabase({ path: ":memory:" });
  openDbs.push(db);
  const root = db.libraryRoots.create({
    name: "Music",
    path: "/music",
    kind: "watched",
  });
  return { db, rootId: root.id };
}

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
});

describe("VibeAutoTagRepository & manual override protection", () => {
  it("auto-tags tracks across Vibes, exposes autoVibeIds, and supports dryRun without mutating SQLite", () => {
    const { db, rootId } = createTestDb();

    const gymTrack = db.tracks.upsertTrack({
      libraryRootId: rootId,
      relativePath: "gym.opus",
      contentHash: "hash-gym",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 185,
      sizeBytes: 3_000_000,
      mtimeMs: 1000,
      metadata: {
        title: "Heavy Lift",
        artist: "Pulse",
        album: "Sets",
        albumArtist: "Pulse",
        trackNumber: 1,
        year: 2025,
        genres: ["Trap", "EDM"],
      },
    });

    const focusTrack = db.tracks.upsertTrack({
      libraryRootId: rootId,
      relativePath: "focus.opus",
      contentHash: "hash-focus",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 340,
      sizeBytes: 5_000_000,
      mtimeMs: 1001,
      metadata: {
        title: "Drift Prelude",
        artist: "Quiet Mind",
        album: "Score",
        albumArtist: "Quiet Mind",
        trackNumber: 1,
        year: 2025,
        genres: ["Ambient", "Soundtrack"],
      },
    });

    // Dry run previews changes without writing tags
    const dryRun = db.vibes.autoTagLibrary({ dryRun: true });
    expect(dryRun.dryRun).toBe(true);
    expect(dryRun.evaluatedTrackCount).toBe(2);
    expect(dryRun.updatedTrackCount).toBe(2);
    expect(dryRun.addedAssignmentCount).toBeGreaterThanOrEqual(4);
    expect(dryRun.samples.length).toBe(2);
    expect(dryRun.status.taggedTrackCount).toBe(0);
    expect(db.tracks.getById(gymTrack.id)?.tags).toEqual([]);

    // Real run persists auto tags
    const applied = db.vibes.autoTagLibrary();
    expect(applied.dryRun).toBe(false);
    expect(applied.updatedTrackCount).toBe(2);
    expect(applied.status.totalTracks).toBe(2);
    expect(applied.status.taggedTrackCount).toBe(2);
    expect(applied.status.untaggedTrackCount).toBe(0);
    expect(applied.status.autoTaggedTrackCount).toBe(2);
    expect(applied.status.manualTaggedTrackCount).toBe(0);

    const hydratedGym = db.tracks.getById(gymTrack.id);
    expect(hydratedGym?.tags).toContain("gym");
    expect(hydratedGym?.tags).toContain("hype");
    expect(hydratedGym?.autoVibeIds).toContain("gym");
    expect(hydratedGym?.autoVibeIds).toContain("hype");

    const hydratedFocus = db.tracks.getById(focusTrack.id);
    expect(hydratedFocus?.tags).toContain("focus");
    expect(hydratedFocus?.tags).toContain("flight");
    expect(hydratedFocus?.autoVibeIds).toContain("focus");
    expect(hydratedFocus?.autoVibeIds).toContain("flight");

    // Re-running with identical data is idempotent
    const secondRun = db.vibes.autoTagLibrary();
    expect(secondRun.updatedTrackCount).toBe(0);
    expect(secondRun.addedAssignmentCount).toBe(0);
    expect(secondRun.removedAssignmentCount).toBe(0);
  });

  it("permanently suppresses manually removed Vibes and pins manually added Vibes across repeated auto-tag runs", () => {
    const { db, rootId } = createTestDb();

    const track = db.tracks.upsertTrack({
      libraryRootId: rootId,
      relativePath: "banger.opus",
      contentHash: "hash-banger",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 195,
      sizeBytes: 3_000_000,
      mtimeMs: 1000,
      metadata: {
        title: "Peak Energy",
        artist: "DJ Volt",
        album: "Max Out",
        albumArtist: "DJ Volt",
        trackNumber: 1,
        year: 2025,
        genres: ["Trap", "EDM"],
      },
    });

    // Initial auto-tag assigns gym + hype
    const initial = db.vibes.autoTagLibrary();
    expect(initial.updatedTrackCount).toBe(1);
    expect(db.tracks.getById(track.id)?.autoVibeIds).toContain("gym");

    // User manually removes 'gym' -> permanently suppressed
    const afterDetach = db.tracks.detachTag(track.id, "gym");
    expect(afterDetach?.tags).not.toContain("gym");
    expect(afterDetach?.autoVibeIds ?? []).not.toContain("gym");

    // User manually adds 'chill' (classifier would NOT pick chill for Trap/EDM) -> permanently pinned
    const afterAttach = db.tracks.attachTag(track.id, "chill");
    expect(afterAttach?.tags).toContain("chill");
    expect(afterAttach?.autoVibeIds ?? []).not.toContain("chill");

    // Re-run auto-tag multiple times -> never re-adds 'gym', never removes 'chill'
    const rerun1 = db.vibes.autoTagLibrary();
    expect(rerun1.skippedSuppressedCount).toBeGreaterThanOrEqual(1);
    expect(rerun1.skippedPinnedCount).toBeGreaterThanOrEqual(1);
    expect(rerun1.status.pinnedOverrideCount).toBe(1);
    expect(rerun1.status.suppressedOverrideCount).toBe(1);

    const rerun2 = db.vibes.autoTagLibrary();
    expect(rerun2.updatedTrackCount).toBe(0);

    const afterReruns = db.tracks.getById(track.id);
    expect(afterReruns?.tags).not.toContain("gym");
    expect(afterReruns?.tags).toContain("chill");
    expect(afterReruns?.tags).toContain("hype");
    expect(afterReruns?.autoVibeIds).toContain("hype");
    expect(afterReruns?.autoVibeIds ?? []).not.toContain("chill");

    // If user later manually re-adds 'gym', it flips from suppressed to pinned (manual)
    const rePinned = db.tracks.attachTag(track.id, "gym");
    expect(rePinned?.tags).toContain("gym");
    expect(rePinned?.autoVibeIds ?? []).not.toContain("gym");
    const statusAfterRePin = db.vibes.getAutoTagStatus();
    expect(statusAfterRePin.pinnedOverrideCount).toBe(2);
    expect(statusAfterRePin.suppressedOverrideCount).toBe(0);
  });

  it("refreshes only 'auto' tags when python_dsp AudioFeatures upgrade a track's acoustic profile", () => {
    const { db, rootId } = createTestDb();

    const track = db.tracks.upsertTrack({
      libraryRootId: rootId,
      relativePath: "ambiguous.opus",
      contentHash: "hash-ambiguous",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 210,
      sizeBytes: 3_000_000,
      mtimeMs: 1000,
      metadata: {
        title: "Mystery Track",
        artist: "Unknown",
        album: "Demo",
        albumArtist: "Unknown",
        trackNumber: 1,
        year: 2025,
        genres: [],
      },
    });

    // Pin 'car' manually
    db.tracks.attachTag(track.id, "car");

    // Seed low-energy heuristic features -> auto-tags 'chill' / 'late-night'
    db.eq.upsertTrackAudioFeatures(track.id, {
      bpm: 78,
      musicalKey: "5A",
      energy: 0.25,
      valence: 0.35,
      introSilenceMs: null,
      outroSilenceMs: null,
      featuresSource: "heuristic",
    });

    db.vibes.autoTagLibrary();
    expect(db.tracks.getById(track.id)?.tags).toContain("chill");
    expect(db.tracks.getById(track.id)?.autoVibeIds).toContain("chill");

    // Now Python DSP reveals it's actually a 148 BPM, 0.92 energy banger!
    db.eq.upsertTrackAudioFeatures(track.id, {
      bpm: 148,
      musicalKey: "8A",
      energy: 0.92,
      valence: 0.72,
      introSilenceMs: 100,
      outroSilenceMs: 200,
      featuresSource: "python_dsp",
    });

    const refreshed = db.vibes.autoTagLibrary();
    expect(refreshed.updatedTrackCount).toBe(1);
    expect(refreshed.removedAssignmentCount).toBeGreaterThanOrEqual(1);
    expect(refreshed.addedAssignmentCount).toBeGreaterThanOrEqual(1);

    const updated = db.tracks.getById(track.id);
    // Old auto 'chill' was cleanly removed, new auto 'gym'/'hype' added, pinned 'car' untouched!
    expect(updated?.tags).not.toContain("chill");
    expect(updated?.tags).toContain("gym");
    expect(updated?.tags).toContain("car");
    expect(updated?.autoVibeIds ?? []).not.toContain("car");
    expect(updated?.autoVibeIds).toContain("gym");
  });

  it("supports onlyUntagged mode and autoTagTrackIds for newly indexed tracks", () => {
    const { db, rootId } = createTestDb();

    const first = db.tracks.upsertTrack({
      libraryRootId: rootId,
      relativePath: "first.opus",
      contentHash: "hash-first",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 185,
      sizeBytes: 3_000_000,
      mtimeMs: 1000,
      metadata: {
        title: "First Track",
        artist: "A",
        album: "Album",
        albumArtist: "A",
        trackNumber: 1,
        year: 2025,
        genres: ["Metal"],
      },
    });
    // Manually tag first track with 'car'
    db.tracks.attachTag(first.id, "car");

    const second = db.tracks.upsertTrack({
      libraryRootId: rootId,
      relativePath: "second.opus",
      contentHash: "hash-second",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 200,
      sizeBytes: 3_000_000,
      mtimeMs: 1001,
      metadata: {
        title: "Second Track",
        artist: "B",
        album: "Album",
        albumArtist: "B",
        trackNumber: 2,
        year: 2025,
        genres: ["Trap", "EDM"],
      },
    });

    const onlyUntaggedRes = db.vibes.autoTagTrackIds([first.id, second.id], { onlyUntagged: true });
    expect(onlyUntaggedRes.evaluatedTrackCount).toBe(1);
    expect(onlyUntaggedRes.updatedTrackCount).toBe(1);
    expect(db.tracks.getById(first.id)?.tags).toEqual(["car"]);
    expect(db.tracks.getById(second.id)?.tags).toContain("gym");
  });

  it("handles blank artist metadata safely and clears pinned overrides (preserving suppressed) when a Vibe tag is deleted", () => {
    const { db, rootId } = createTestDb();

    const blankArtistTrack = db.tracks.upsertTrack({
      libraryRootId: rootId,
      relativePath: "blank-artist.opus",
      contentHash: "hash-blank-artist",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 185,
      sizeBytes: 3_000_000,
      mtimeMs: 1002,
      metadata: {
        title: "Instrumental Cut",
        artist: null,
        album: "Demo",
        albumArtist: null,
        trackNumber: 1,
        year: 2025,
        genres: ["Trap", "EDM"],
      },
    });

    // Blank/whitespace artist must not throw Zod validation errors in AutoTagVibesResult.samples
    const res = db.vibes.autoTagLibrary();
    expect(res.updatedTrackCount).toBe(1);
    expect(res.samples[0]?.artist).toBeNull();

    // Pin 'chill' and suppress 'gym' on blankArtistTrack
    db.tracks.attachTag(blankArtistTrack.id, "chill");
    db.tracks.detachTag(blankArtistTrack.id, "gym");
    expect(db.vibes.getAutoTagStatus().pinnedOverrideCount).toBe(1);
    expect(db.vibes.getAutoTagStatus().suppressedOverrideCount).toBe(1);

    // Deleting the 'chill' tag clears its stale 'pinned' override while keeping 'gym' suppressed
    const chillTag = db.tags.list().find((t) => t.name === "chill");
    expect(chillTag).toBeDefined();
    expect(db.tags.delete(chillTag?.id ?? "")).toBe(true);
    expect(db.vibes.getAutoTagStatus().pinnedOverrideCount).toBe(0);
    expect(db.vibes.getAutoTagStatus().suppressedOverrideCount).toBe(1);
  });
});
