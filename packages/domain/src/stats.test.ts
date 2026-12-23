import { describe, expect, it } from "vitest";
import {
  DeleteRecapHistoryInputSchema,
  DeleteRecapHistoryResultSchema,
  ListeningRecapSchema,
  MAX_PLAY_EVENT_SECONDS,
  PlayEventSchema,
  RecapHistoryDaySummarySchema,
  RecapHistoryEventSchema,
  RecapRangeSchema,
  RecordPlayEventInputSchema,
  clampPlayEventListenedSeconds,
  computeRecapDailyAverage,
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

  it("computes unambiguous period daily average vs active-day average across all RecapRange options", () => {
    const dailyActivity = [
      { date: "2026-06-12", listenedSeconds: 3600, listenedMinutes: 60, playCount: 15 },
      { date: "2026-06-15", listenedSeconds: 3600, listenedMinutes: 60, playCount: 15 },
    ];

    const avg7d = computeRecapDailyAverage({
      range: "7d",
      from: "2026-06-08T15:30:00.000Z",
      to: "2026-06-15T15:30:00.000Z",
      totalListenedSeconds: 7200,
      dailyActivity,
    });
    expect(avg7d.periodDays).toBe(7);
    expect(avg7d.activeDays).toBe(2);
    expect(avg7d.periodAverageSeconds).toBeCloseTo(7200 / 7, 4);
    expect(avg7d.activeDayAverageSeconds).toBe(3600);

    const avg30d = computeRecapDailyAverage({
      range: "30d",
      from: "2026-05-16T15:30:00.000Z",
      to: "2026-06-15T15:30:00.000Z",
      totalListenedSeconds: 7200,
      dailyActivity,
    });
    expect(avg30d.periodDays).toBe(30);
    expect(avg30d.activeDays).toBe(2);
    expect(avg30d.periodAverageSeconds).toBe(240);
    expect(avg30d.activeDayAverageSeconds).toBe(3600);

    // 2026-01-01 through 2026-01-10 inclusive = 10 days.
    const avgYear = computeRecapDailyAverage({
      range: "year",
      from: "2026-01-01T00:00:00.000Z",
      to: "2026-01-10T12:00:00.000Z",
      totalListenedSeconds: 6000,
      dailyActivity: [
        { date: "2026-01-05", listenedSeconds: 6000, listenedMinutes: 100, playCount: 20 },
      ],
    });
    expect(avgYear.periodDays).toBe(10);
    expect(avgYear.periodAverageSeconds).toBe(600);
    expect(avgYear.activeDayAverageSeconds).toBe(6000);

    // All time: span from earliest active day (June 12) through June 15 inclusive = 4 days.
    const avgAll = computeRecapDailyAverage({
      range: "all",
      from: null,
      to: "2026-06-15T15:30:00.000Z",
      totalListenedSeconds: 7200,
      dailyActivity,
    });
    expect(avgAll.periodDays).toBe(4);
    expect(avgAll.periodAverageSeconds).toBe(1800);
    expect(avgAll.activeDayAverageSeconds).toBe(3600);
  });

  it("clamps single-play listenedSeconds to track duration plus repeat bounds", () => {
    expect(clampPlayEventListenedSeconds(180, 200)).toBe(180);
    expect(clampPlayEventListenedSeconds(3600, 200)).toBe(400); // 200 * 2
    expect(clampPlayEventListenedSeconds(500, 20)).toBe(50); // max(20 * 2, 20 + 30) = 50
    expect(clampPlayEventListenedSeconds(90_000, 0)).toBe(MAX_PLAY_EVENT_SECONDS);
    expect(clampPlayEventListenedSeconds(-10, 200)).toBe(0);
  });

  it("validates Recap History summary, event, and discriminated-union deletion schemas", () => {
    const daySummary = RecapHistoryDaySummarySchema.parse({
      day: "2026-12-20",
      playCount: 42,
      totalSeconds: 7200,
      topArtist: "Boards of Canada",
      maxHourlyMinutes: 106.5,
      hasConcurrentOverlap: true,
    });
    expect(daySummary.hasConcurrentOverlap).toBe(true);

    const historyEvent = RecapHistoryEventSchema.parse({
      id: "pe-1",
      trackId: "trk-1",
      title: "Dayvan Cowboy",
      artist: "Boards of Canada",
      album: "The Campfire Headphase",
      playedAt: "2026-12-20T14:22:00.000Z",
      listenedSeconds: 215.5,
      completed: true,
    });
    expect(historyEvent.artist).toBe("Boards of Canada");

    expect(
      DeleteRecapHistoryInputSchema.parse({
        mode: "events",
        eventIds: ["pe-1", "pe-2"],
      }),
    ).toEqual({ mode: "events", eventIds: ["pe-1", "pe-2"] });

    expect(
      DeleteRecapHistoryInputSchema.parse({
        mode: "day",
        day: "2026-12-20",
        artist: "Boards of Canada",
      }),
    ).toEqual({ mode: "day", day: "2026-12-20", artist: "Boards of Canada" });

    expect(
      DeleteRecapHistoryResultSchema.parse({
        deletedCount: 2,
        affectedTrackIds: ["trk-1"],
      }),
    ).toEqual({ deletedCount: 2, affectedTrackIds: ["trk-1"] });

    // Reject invalid calendar dates, empty event lists, and unknown modes/fields
    expect(
      DeleteRecapHistoryInputSchema.safeParse({
        mode: "events",
        eventIds: [],
      }).success,
    ).toBe(false);
    expect(
      DeleteRecapHistoryInputSchema.safeParse({
        mode: "day",
        day: "2026-02-30",
      }).success,
    ).toBe(false);
    expect(
      DeleteRecapHistoryInputSchema.safeParse({
        mode: "day",
        day: "2026-12-20",
        eventIds: ["pe-1"],
      }).success,
    ).toBe(false);
  });
});
