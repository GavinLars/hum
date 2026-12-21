import { describe, expect, it } from "vitest";
import type { Track } from "./entities.js";
import {
  CleanVariantInputSchema,
  CleanVariantSchema,
  ContentRatingSchema,
  ContentRatingSourceSchema,
  StreamAudioVariantSchema,
  detectExplicitLyrics,
  findOwnedCleanVariantCandidates,
  hasCleanVersionMarker,
  hasExplicitVersionMarker,
  isTrackCleanSwappedInFamilyMode,
  isTrackHiddenInFamilyMode,
  normalizeTrackTitleForCleanPair,
  resolveTrackAudioVariant,
} from "./family-mode.js";

function makeTrack(
  overrides: Partial<Track> & {
    id: string;
    title?: string;
    artist?: string | null;
    album?: string | null;
  },
): Track {
  return {
    id: overrides.id,
    libraryRootId: overrides.libraryRootId ?? "root-1",
    relativePath: overrides.relativePath ?? `${overrides.id}.opus`,
    contentHash: overrides.contentHash ?? `hash-${overrides.id}`,
    artworkHash: overrides.artworkHash ?? null,
    codec: overrides.codec ?? "opus",
    bitrateKbps: overrides.bitrateKbps ?? 160,
    durationSeconds: overrides.durationSeconds ?? 210,
    sizeBytes: overrides.sizeBytes ?? 1_000_000,
    mtimeMs: overrides.mtimeMs ?? 1_700_000_000_000,
    metadata: overrides.metadata ?? {
      title: overrides.title ?? "Sample Track",
      artist: overrides.artist === undefined ? "Sample Artist" : overrides.artist,
      album: overrides.album === undefined ? "Sample Album" : overrides.album,
      albumArtist: overrides.artist === undefined ? "Sample Artist" : overrides.artist,
      trackNumber: 1,
      year: 2024,
      genres: ["Pop"],
    },
    preference: overrides.preference ?? "neutral",
    tags: overrides.tags ?? [],
    playCount: overrides.playCount ?? 0,
    addedAt: overrides.addedAt ?? "2026-01-01T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-01-01T00:00:00.000Z",
    missing: overrides.missing ?? false,
    contentRating: overrides.contentRating ?? "unknown",
    contentRatingSource: overrides.contentRatingSource ?? "unknown",
    cleanVariantKind: overrides.cleanVariantKind ?? null,
  };
}

describe("FamilyMode domain schemas", () => {
  it("validates ContentRating, ContentRatingSource, StreamAudioVariant, and discriminated CleanVariant schemas", () => {
    expect(ContentRatingSchema.options).toEqual(["explicit", "clean", "unknown"]);
    expect(ContentRatingSourceSchema.options).toEqual(["tag", "lyrics", "manual", "unknown"]);
    expect(StreamAudioVariantSchema.options).toEqual(["original", "clean"]);

    const linked = CleanVariantSchema.parse({
      trackId: "trk-1",
      kind: "linked_track",
      linkedTrackId: "trk-2",
      createdAt: "2026-12-21T00:00:00.000Z",
      updatedAt: "2026-12-21T00:00:00.000Z",
    });
    expect(linked.kind).toBe("linked_track");

    const generated = CleanVariantSchema.parse({
      trackId: "trk-1",
      kind: "generated_audio",
      generatedAudioPath: "trk-1.opus",
      createdAt: "2026-12-21T00:00:00.000Z",
      updatedAt: "2026-12-21T00:00:00.000Z",
    });
    expect(generated.kind).toBe("generated_audio");

    expect(
      CleanVariantInputSchema.safeParse({
        kind: "generated_audio",
        generatedAudioPath: "../escape.opus",
      }).success,
    ).toBe(false);
    expect(
      CleanVariantInputSchema.safeParse({
        kind: "linked_track",
        linkedTrackId: "trk-clean",
        generatedAudioPath: "should-reject-extra.opus",
      }).success,
    ).toBe(false);
  });

  it("evaluates FamilyMode visibility and clean-variant swap predicates accurately", () => {
    const uncleanedExplicit = makeTrack({
      id: "t1",
      contentRating: "explicit",
      cleanVariantKind: null,
    });
    const cleanedExplicit = makeTrack({
      id: "t2",
      contentRating: "explicit",
      cleanVariantKind: "linked_track",
    });
    const cleanTrack = makeTrack({ id: "t3", contentRating: "clean", cleanVariantKind: null });

    expect(isTrackHiddenInFamilyMode(uncleanedExplicit, true)).toBe(true);
    expect(isTrackHiddenInFamilyMode(uncleanedExplicit, false)).toBe(false);
    expect(isTrackHiddenInFamilyMode(cleanedExplicit, true)).toBe(false);
    expect(isTrackHiddenInFamilyMode(cleanTrack, true)).toBe(false);

    expect(isTrackCleanSwappedInFamilyMode(cleanedExplicit, true)).toBe(true);
    expect(isTrackCleanSwappedInFamilyMode(cleanedExplicit, false)).toBe(false);
    expect(resolveTrackAudioVariant(cleanedExplicit, true)).toBe("clean");
    expect(resolveTrackAudioVariant(cleanedExplicit, false)).toBe("original");
    expect(resolveTrackAudioVariant(cleanTrack, true)).toBe("original");
  });
});

describe("detectExplicitLyrics", () => {
  it("detects explicit profanity across plain lyrics and enhanced synced LRC", () => {
    const synced = [
      "[ar:Artist]",
      "[ti:Track]",
      "[00:12.30]<00:12.30>We <00:12.50>don't <00:12.80>give <00:13.00>a <00:13.20>fuck",
      "[00:16.00]Bullshit on the radio",
    ].join("\n");

    const res = detectExplicitLyrics(synced);
    expect(res.isExplicit).toBe(true);
    expect(res.matchedTerms).toContain("fuck");
    expect(res.matchedTerms).toContain("shit");
  });

  it("avoids false positives on Scunthorpe / benign words", () => {
    const benign = [
      "[00:01.00]Classic bass line on the grass in Scunthorpe",
      "[00:05.00]The assassin ordered a cocktail under a peacock feather",
      "[00:09.00]Charles Dickens closed the shutter, put on a clean shirt, and took a shift",
      "[00:14.00]Pass the butter and assess the title of the document",
      "[00:18.00]The therapist found a shell on the Cumberland shore",
    ].join("\n");

    const res = detectExplicitLyrics(benign);
    expect(res.isExplicit).toBe(false);
    expect(res.matchedTerms).toEqual([]);
  });

  it("ignores empty or null lyrics", () => {
    expect(detectExplicitLyrics(null).isExplicit).toBe(false);
    expect(detectExplicitLyrics("   \n  ").isExplicit).toBe(false);
  });
});

describe("findOwnedCleanVariantCandidates", () => {
  it("detects clean/radio-edit markers and pairs owned clean counterparts by artist and base title", () => {
    expect(hasCleanVersionMarker("Good 4 U (Clean)")).toBe(true);
    expect(hasCleanVersionMarker("Track", "Album (Edited)")).toBe(true);
    expect(hasCleanVersionMarker("Track - Radio Edit")).toBe(true);
    expect(hasExplicitVersionMarker("Track (Explicit)")).toBe(true);
    expect(normalizeTrackTitleForCleanPair("Good 4 U (Clean Version)")).toBe(
      normalizeTrackTitleForCleanPair("Good 4 U (Explicit)"),
    );

    const explicitTrack = makeTrack({
      id: "exp-1",
      title: "Vampire",
      artist: "Olivia Rodrigo",
      album: "GUTS",
      contentRating: "explicit",
      durationSeconds: 219,
    });
    const cleanRadioEdit = makeTrack({
      id: "cln-1",
      title: "Vampire (Clean)",
      artist: "Olivia Rodrigo",
      album: "GUTS (Clean)",
      contentRating: "clean",
      durationSeconds: 219,
    });
    const otherArtist = makeTrack({
      id: "cln-other",
      title: "Vampire (Clean)",
      artist: "Different Artist",
      album: "Other",
      contentRating: "clean",
      durationSeconds: 219,
    });
    const unknownDuplicate = makeTrack({
      id: "dup-unknown",
      title: "Vampire",
      artist: "Olivia Rodrigo",
      album: "GUTS Deluxe",
      contentRating: "unknown",
      durationSeconds: 219,
    });

    const matches = findOwnedCleanVariantCandidates(explicitTrack, [
      explicitTrack,
      cleanRadioEdit,
      otherArtist,
      unknownDuplicate,
    ]);
    expect(matches.map((m) => m.track.id)).toEqual(["cln-1"]);
    expect(matches[0]?.hasExplicitCleanMarker).toBe(true);
  });
});
