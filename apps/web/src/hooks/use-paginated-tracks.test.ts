import type { Track } from "@hum/domain";
import { describe, expect, it } from "vitest";
import {
  INITIAL_PAGINATED_TRACKS_SNAPSHOT,
  paginatedTracksReducer,
} from "./use-paginated-tracks.js";

function makeTrack(overrides: Partial<Track> & { readonly id: string }): Track {
  return {
    libraryRootId: "root-1",
    relativePath: `${overrides.id}.flac`,
    contentHash: `hash-${overrides.id}`,
    artworkHash: null,
    codec: "flac",
    bitrateKbps: 900,
    durationSeconds: 210,
    sizeBytes: 20_000_000,
    mtimeMs: 1_700_000_000_000,
    metadata: {
      title: `Track ${overrides.id}`,
      artist: "Artist",
      album: "Album",
      albumArtist: "Artist",
      trackNumber: 1,
      year: 2025,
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

describe("paginatedTracksReducer", () => {
  it("atomically removes a track and decrements totalCount when preference no longer matches filter", () => {
    const t1 = makeTrack({ id: "t1", preference: "liked" });
    const t2 = makeTrack({ id: "t2", preference: "liked" });

    const loaded = paginatedTracksReducer(INITIAL_PAGINATED_TRACKS_SNAPSHOT, {
      type: "initialLoadSuccess",
      items: [t1, t2],
      totalCount: 5,
      nextCursor: "cur-2",
    });

    const afterUnliked = paginatedTracksReducer(loaded, {
      type: "replaceTrack",
      track: { ...t1, preference: "neutral" },
      preference: "liked",
      tag: undefined,
    });

    expect(afterUnliked.tracks.map((t) => t.id)).toEqual(["t2"]);
    expect(afterUnliked.totalCount).toBe(4);
  });

  it("atomically removes a track and decrements totalCount when a required tag is detached", () => {
    const t1 = makeTrack({ id: "t1", tags: ["late-night"] });
    const loaded = paginatedTracksReducer(INITIAL_PAGINATED_TRACKS_SNAPSHOT, {
      type: "initialLoadSuccess",
      items: [t1],
      totalCount: 1,
      nextCursor: null,
    });

    const afterDetach = paginatedTracksReducer(loaded, {
      type: "replaceTrack",
      track: { ...t1, tags: [] },
      preference: undefined,
      tag: "late-night",
    });

    expect(afterDetach.tracks).toEqual([]);
    expect(afterDetach.totalCount).toBe(0);
  });

  it("updates a track in-place without changing totalCount when it still matches active filters", () => {
    const t1 = makeTrack({ id: "t1", preference: "liked", playCount: 1 });
    const loaded = paginatedTracksReducer(INITIAL_PAGINATED_TRACKS_SNAPSHOT, {
      type: "initialLoadSuccess",
      items: [t1],
      totalCount: 1,
      nextCursor: null,
    });

    const updated = paginatedTracksReducer(loaded, {
      type: "replaceTrack",
      track: { ...t1, playCount: 2 },
      preference: "liked",
      tag: undefined,
    });

    expect(updated.tracks[0]?.playCount).toBe(2);
    expect(updated.totalCount).toBe(1);
  });

  it("deduplicates tracks appended via loadMoreSuccess", () => {
    const t1 = makeTrack({ id: "t1" });
    const t2 = makeTrack({ id: "t2" });
    const t3 = makeTrack({ id: "t3" });

    const loaded = paginatedTracksReducer(INITIAL_PAGINATED_TRACKS_SNAPSHOT, {
      type: "initialLoadSuccess",
      items: [t1, t2],
      totalCount: 3,
      nextCursor: "cur-2",
    });

    const afterMore = paginatedTracksReducer(loaded, {
      type: "loadMoreSuccess",
      items: [t2, t3],
      totalCount: 3,
      nextCursor: null,
    });

    expect(afterMore.tracks.map((t) => t.id)).toEqual(["t1", "t2", "t3"]);
    expect(afterMore.nextCursor).toBeNull();
  });

  it("prepends matching tracks and skips non-matching or search-filtered views", () => {
    const existing = makeTrack({ id: "t1" });
    const created = makeTrack({ id: "t2", preference: "neutral" });

    const loaded = paginatedTracksReducer(INITIAL_PAGINATED_TRACKS_SNAPSHOT, {
      type: "initialLoadSuccess",
      items: [existing],
      totalCount: 1,
      nextCursor: null,
    });

    const skippedInSearch = paginatedTracksReducer(loaded, {
      type: "prependTrack",
      track: created,
      preference: undefined,
      tag: undefined,
      searchQuery: "ambient",
    });
    expect(skippedInSearch.tracks.map((t) => t.id)).toEqual(["t1"]);
    expect(skippedInSearch.totalCount).toBe(1);

    const prepended = paginatedTracksReducer(loaded, {
      type: "prependTrack",
      track: created,
      preference: undefined,
      tag: undefined,
      searchQuery: "",
    });
    expect(prepended.tracks.map((t) => t.id)).toEqual(["t2", "t1"]);
    expect(prepended.totalCount).toBe(2);

    const reset = paginatedTracksReducer(prepended, { type: "reset" });
    expect(reset).toEqual(INITIAL_PAGINATED_TRACKS_SNAPSHOT);
  });
});
