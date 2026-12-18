import type { SmartPlaylist, Track } from "@hum/domain";
import { describe, expect, it } from "vitest";
import { computeSectionHeading, isLibraryTrackSection } from "../components/AppHeader.js";
import {
  createUploadBatch,
  markUploadItemDone,
  markUploadItemError,
  prependUploadBatch,
} from "./use-file-uploads.js";
import {
  EMPTY_SMART_PLAYLIST_TRACKS,
  syncTrackInPlaylistTracksState,
  upsertSmartPlaylistInList,
} from "./use-smart-playlists.js";

function makeTrack(overrides: Partial<Track> & { readonly id: string }): Track {
  return {
    libraryRootId: "root-1",
    relativePath: `${overrides.id}.mp3`,
    contentHash: `hash-${overrides.id}`,
    artworkHash: null,
    codec: "mp3",
    bitrateKbps: 320,
    durationSeconds: 180,
    sizeBytes: 5_000_000,
    mtimeMs: 1_700_000_000_000,
    metadata: {
      title: `Track ${overrides.id}`,
      artist: "Artist",
      album: "Album",
      albumArtist: "Artist",
      trackNumber: 1,
      year: 2026,
      genres: ["ambient"],
    },
    preference: "neutral",
    tags: [],
    playCount: 0,
    addedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    missing: false,
    ...overrides,
  };
}

function makePlaylist(id: string, name: string): SmartPlaylist {
  return {
    id,
    name,
    ruleGroup: {
      combinator: "and",
      conditions: [],
      groups: [],
    },
    sortOrder: {
      field: "addedAt",
      direction: "desc",
    },
    limit: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("useSmartPlaylists pure helpers", () => {
  it("upserts a saved SmartPlaylist to the top without duplicating existing ids", () => {
    const p1 = makePlaylist("p1", "Late Night");
    const p2 = makePlaylist("p2", "Gym");
    const p1Updated = makePlaylist("p1", "Late Night Renamed");

    expect(upsertSmartPlaylistInList([p1, p2], p1Updated).map((p) => p.name)).toEqual([
      "Late Night Renamed",
      "Gym",
    ]);

    const p3 = makePlaylist("p3", "Ambient");
    expect(upsertSmartPlaylistInList([p1, p2], p3).map((p) => p.id)).toEqual(["p3", "p1", "p2"]);
  });

  it("syncs an updated Track in-place and avoids state churn when track is absent", () => {
    const t1 = makeTrack({ id: "t1", preference: "neutral" });
    const t2 = makeTrack({ id: "t2", preference: "neutral" });
    const initial = {
      ...EMPTY_SMART_PLAYLIST_TRACKS,
      tracks: [t1, t2],
    };

    const unrelated = makeTrack({ id: "t99", preference: "liked" });
    expect(syncTrackInPlaylistTracksState(initial, unrelated)).toBe(initial);

    const updated = { ...t1, preference: "liked" as const };
    const synced = syncTrackInPlaylistTracksState(initial, updated);
    expect(synced.tracks.map((t) => t.preference)).toEqual(["liked", "neutral"]);
  });
});

describe("useFileUploads pure helpers", () => {
  it("caps retained upload items at 12 and updates individual item statuses", () => {
    const batchA = createUploadBatch(
      Array.from({ length: 10 }, (_, idx) => `a-${idx}.mp3`),
      1000,
    );
    const batchB = createUploadBatch(["b-0.mp3", "b-1.mp3", "b-2.mp3", "b-3.mp3"], 2000);

    const merged = prependUploadBatch(batchA, batchB);
    expect(merged).toHaveLength(12);
    expect(merged[0]?.filename).toBe("b-0.mp3");

    const targetId = merged[0]?.id ?? "";
    const afterDone = markUploadItemDone(merged, targetId);
    expect(afterDone[0]?.status).toBe("done");

    const secondId = merged[1]?.id ?? "";
    const afterError = markUploadItemError(afterDone, secondId, "Unsupported codec");
    expect(afterError[1]).toMatchObject({ status: "error", errorMessage: "Unsupported codec" });
  });
});

describe("AppHeader pure helpers", () => {
  it("classifies library track sections and computes section headings accurately", () => {
    expect(isLibraryTrackSection("library")).toBe(true);
    expect(isLibraryTrackSection("liked")).toBe(true);
    expect(isLibraryTrackSection("disliked")).toBe(true);
    expect(isLibraryTrackSection("tags")).toBe(true);
    expect(isLibraryTrackSection("smart-playlists")).toBe(false);
    expect(isLibraryTrackSection("offline")).toBe(false);
    expect(isLibraryTrackSection("queue")).toBe(false);

    const playlist = makePlaylist("p1", "Morning Focus");
    expect(
      computeSectionHeading({
        activeSection: "smart-playlists",
        selectedTag: null,
        selectedSmartPlaylist: playlist,
        smartPlaylistBuilderMode: "create",
      }),
    ).toBe("New Smart Playlist");

    expect(
      computeSectionHeading({
        activeSection: "smart-playlists",
        selectedTag: null,
        selectedSmartPlaylist: playlist,
        smartPlaylistBuilderMode: "closed",
      }),
    ).toBe("Morning Focus");

    expect(
      computeSectionHeading({
        activeSection: "tags",
        selectedTag: "ambient",
        selectedSmartPlaylist: null,
        smartPlaylistBuilderMode: "closed",
      }),
    ).toBe("#ambient");
  });
});
