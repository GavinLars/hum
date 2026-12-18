import { describe, expect, it } from "vitest";
import {
  ListeningRecapSchema,
  MAX_PLAY_EVENT_SECONDS,
  PlayEventSchema,
  RecapRangeSchema,
  RecordPlayEventInputSchema,
  computeRecapRangeBounds,
  shouldCountAsTrackPlay,
} from "./index.js";

describe("@hum/domain PlayEvent & ListeningRecap", () => {
  it("validates PlayEvent and RecordPlayEventInput schemas", () => {
    const validEvent = PlayEventSchema.parse({
      id: "pe-1",
      trackId: "track-1",
      playedAt: "2026-06-15T12:00:00.000Z",
      listenedSeconds: 142.5,
      completed: true,
    });
    expect(validEvent.listenedSeconds).toBe(142.5);

    expect(
      PlayEventSchema.safeParse({
        id: "pe-1",
        trackId: "track-1",
        playedAt: "2026-06-15T12:00:00.000Z",
        listenedSeconds: 0,
        completed: false,
      }).success,
    ).toBe(false);

    expect(
      RecordPlayEventInputSchema.safeParse({
        listenedSeconds: MAX_PLAY_EVENT_SECONDS + 1,
      }).success,
    ).toBe(false);

    expect(
      RecordPlayEventInputSchema.safeParse({
        listenedSeconds: 45,
        completed: false,
        extraField: "nope",
      }).success,
    ).toBe(false);
  });

  it("applies canonical play-count threshold rules", () => {
    expect(shouldCountAsTrackPlay(0, 180, false)).toBe(false);
    expect(shouldCountAsTrackPlay(-5, 180, true)).toBe(false);
    expect(shouldCountAsTrackPlay(29.9, 180, false)).toBe(false);
    expect(shouldCountAsTrackPlay(30, 180, false)).toBe(true);
    // Short 20s track: 10s is 50% -> counts as a play.
    expect(shouldCountAsTrackPlay(9.9, 20, false)).toBe(false);
    expect(shouldCountAsTrackPlay(10, 20, false)).toBe(true);
    // Completed always counts when > 0 seconds listened.
    expect(shouldCountAsTrackPlay(3, 180, true)).toBe(true);
  });

  it("computes deterministic UTC bounds for every RecapRange option", () => {
    const now = new Date("2026-06-15T15:30:00.000Z");

    for (const range of RecapRangeSchema.options) {
      const bounds = computeRecapRangeBounds(range, now);
      expect(bounds.to).toBe("2026-06-15T15:30:00.000Z");
      if (range === "all") {
        expect(bounds.from).toBeNull();
      } else {
        expect(bounds.from).not.toBeNull();
      }
    }

    expect(computeRecapRangeBounds("7d", now).from).toBe("2026-06-08T15:30:00.000Z");
    expect(computeRecapRangeBounds("30d", now).from).toBe("2026-05-16T15:30:00.000Z");
    expect(computeRecapRangeBounds("year", now).from).toBe("2026-01-01T00:00:00.000Z");
  });

  it("validates a complete ListeningRecap payload", () => {
    const parsed = ListeningRecapSchema.parse({
      range: "30d",
      from: "2026-05-16T15:30:00.000Z",
      to: "2026-06-15T15:30:00.000Z",
      totalListenedSeconds: 3600,
      totalPlays: 18,
      uniqueTracksPlayed: 12,
      uniqueArtistsPlayed: 4,
      topArtists: [
        {
          artist: "Boards of Canada",
          totalListenedSeconds: 1800,
          playCount: 9,
          artworkHash: null,
        },
      ],
      topTracks: [],
      topAlbums: [
        {
          album: "Geogaddi",
          artist: "Boards of Canada",
          totalListenedSeconds: 1800,
          playCount: 9,
          artworkHash: null,
        },
      ],
      dailyActivity: [
        {
          date: "2026-06-15",
          listenedSeconds: 1200,
          listenedMinutes: 20,
          playCount: 6,
        },
      ],
    });
    expect(parsed.totalPlays).toBe(18);
  });
});
