import type { Track } from "@hum/domain";
import { describe, expect, it } from "vitest";
import { pruneQueueForFamilyMode, resolveStreamVariantForPlayer } from "./family-mode-queue";
import { createPlaybackQueueStateFromParts, getCurrentTrackId } from "./playback-queue";

function makeTrack(id: string, overrides: Partial<Track> = {}): Track {
  return {
    id,
    libraryRootId: "root-1",
    relativePath: `${id}.opus`,
    contentHash: `hash-${id}`,
    artworkHash: null,
    codec: "opus",
    bitrateKbps: 160,
    durationSeconds: 180,
    sizeBytes: 2_000_000,
    mtimeMs: 1_700_000_000_000,
    metadata: {
      title: `Track ${id}`,
      artist: "Artist",
      album: "Album",
      albumArtist: "Artist",
      discNumber: 1,
      trackNumber: 1,
      year: 2024,
      genres: ["Pop"],
    },
    preference: "neutral",
    tags: [],
    playCount: 0,
    addedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    missing: false,
    contentRating: "clean",
    contentRatingSource: "tag",
    cleanVariantKind: null,
    ...overrides,
  };
}

describe("FamilyMode queue pruning & stream variant resolution", () => {
  it("prunes un-cleaned explicit tracks across history, current, manual, and context queues while keeping cleaned explicit tracks", () => {
    const cleanHistory = makeTrack("t-clean-hist", { contentRating: "clean" });
    const cleanUpcoming = makeTrack("t-clean-next", { contentRating: "clean" });
    const explicitUncleaned = makeTrack("t-exp-raw", {
      contentRating: "explicit",
      cleanVariantKind: null,
    });
    const explicitCleaned = makeTrack("t-exp-clean", {
      contentRating: "explicit",
      cleanVariantKind: "generated_audio",
    });

    const tracksById = new Map<string, Track>([
      [cleanHistory.id, cleanHistory],
      [cleanUpcoming.id, cleanUpcoming],
      [explicitUncleaned.id, explicitUncleaned],
      [explicitCleaned.id, explicitCleaned],
    ]);

    const initial = createPlaybackQueueStateFromParts({
      historyTrackIds: [explicitUncleaned.id, cleanHistory.id],
      currentTrackId: explicitUncleaned.id,
      manualTrackIds: [explicitCleaned.id],
      contextTrackIds: [explicitUncleaned.id, cleanUpcoming.id],
      originalContextTrackIds: [explicitUncleaned.id, cleanUpcoming.id],
      shuffled: false,
      repeatMode: "off",
      contextSource: { kind: "library", label: "Library" },
    });

    const result = pruneQueueForFamilyMode(initial, tracksById);
    expect(result.changed).toBe(true);
    expect(result.currentWasHidden).toBe(true);
    expect(getCurrentTrackId(result.state.queue)).toBe(explicitCleaned.id);
    expect(result.state.historyTrackIds).toEqual([cleanHistory.id]);
    expect(result.state.manualTrackIds).toEqual([]);
    expect(result.state.contextTrackIds).toEqual([cleanUpcoming.id]);
  });

  it("passes explicit variant=original when FamilyMode is off for tracks that have a CleanVariant", () => {
    const clean = makeTrack("t-clean", { contentRating: "clean", cleanVariantKind: null });
    const explicitCleaned = makeTrack("t-exp-clean", {
      contentRating: "explicit",
      cleanVariantKind: "linked_track",
    });

    expect(resolveStreamVariantForPlayer(clean, false)).toEqual({
      variant: "original",
      streamOptions: undefined,
    });
    expect(resolveStreamVariantForPlayer(explicitCleaned, true)).toEqual({
      variant: "clean",
      streamOptions: { variant: "clean" },
    });
    expect(resolveStreamVariantForPlayer(explicitCleaned, false)).toEqual({
      variant: "original",
      streamOptions: { variant: "original" },
    });
  });
});
