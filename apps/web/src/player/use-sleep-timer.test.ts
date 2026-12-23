import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SLEEP_TIMER_FADE_DURATION_MS,
  type SleepTimerAudioTarget,
  createSleepTimerEngine,
  formatSleepTimerLabel,
} from "./use-sleep-timer";

function createFakeAudio(initialVolume = 0.8): SleepTimerAudioTarget & {
  volumeWrites: number[];
  pauseCount: number;
} {
  let volume = initialVolume;
  let paused = false;
  const volumeWrites: number[] = [];
  let pauseCount = 0;

  return {
    get volume() {
      return volume;
    },
    set volume(next: number) {
      volume = next;
      volumeWrites.push(next);
    },
    get paused() {
      return paused;
    },
    get pauseCount() {
      return pauseCount;
    },
    volumeWrites,
    pause() {
      paused = true;
      pauseCount += 1;
    },
  };
}

describe("useSleepTimer (createSleepTimerEngine)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-22T22:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("formats timer labels cleanly for off, countdown, and end_of_track modes", () => {
    expect(formatSleepTimerLabel("off", null)).toBeNull();
    expect(formatSleepTimerLabel("end_of_track", null)).toBe("End");
    expect(formatSleepTimerLabel("countdown", 900)).toBe("15m");
    expect(formatSleepTimerLabel("countdown", 61)).toBe("2m");
    expect(formatSleepTimerLabel("countdown", 45)).toBe("45s");
  });

  it("fades volume over the final 5 seconds on Desktop, pauses, and restores user volume", () => {
    const audio = createFakeAudio(0.8);
    const onExpired = vi.fn();
    const engine = createSleepTimerEngine({
      getAudio: () => audio,
      getUserVolume: () => 0.8,
      onExpired,
      isIos: false,
    });

    engine.setPreset(15);
    expect(engine.getState().mode).toBe("countdown");
    expect(engine.getState().label).toBe("15m");

    // Advance to 2.5 seconds before expiry (halfway through the 5s fade).
    vi.advanceTimersByTime(15 * 60 * 1000 - SLEEP_TIMER_FADE_DURATION_MS / 2);
    expect(engine.getState().isFadingOut).toBe(true);
    expect(audio.volume).toBeCloseTo(0.4, 1);
    expect(audio.paused).toBe(false);

    // Advance past expiry.
    vi.advanceTimersByTime(SLEEP_TIMER_FADE_DURATION_MS / 2 + 400);
    expect(audio.paused).toBe(true);
    expect(audio.pauseCount).toBe(1);
    expect(audio.volume).toBeCloseTo(0.8, 3);
    expect(engine.getState().mode).toBe("off");
    expect(onExpired).toHaveBeenCalledWith("Sleep timer paused playback");

    engine.dispose();
  });

  it("pauses cleanly on iOS WebKit without ever writing <audio>.volume", () => {
    const audio = createFakeAudio(0.9);
    const onExpired = vi.fn();
    const engine = createSleepTimerEngine({
      getAudio: () => audio,
      getUserVolume: () => 0.9,
      onExpired,
      isIos: true,
    });

    engine.setPreset(15);

    // Advance into the final 5 seconds: iOS must NOT fade or touch audio.volume.
    vi.advanceTimersByTime(15 * 60 * 1000 - 2000);
    expect(engine.getState().isFadingOut).toBe(false);
    expect(audio.volumeWrites).toHaveLength(0);

    // Advance past expiry: pauses cleanly, still zero volume writes.
    vi.advanceTimersByTime(2500);
    expect(audio.paused).toBe(true);
    expect(audio.pauseCount).toBe(1);
    expect(audio.volumeWrites).toHaveLength(0);
    expect(engine.getState().mode).toBe("off");
    expect(onExpired).toHaveBeenCalledWith("Sleep timer paused playback");

    engine.dispose();
  });

  it("restores user volume when cancelled mid-fade on Desktop", () => {
    const audio = createFakeAudio(0.75);
    const engine = createSleepTimerEngine({
      getAudio: () => audio,
      getUserVolume: () => 0.75,
      isIos: false,
    });

    engine.setPreset(15);
    vi.advanceTimersByTime(15 * 60 * 1000 - 2000);
    expect(audio.volume).toBeLessThan(0.5);

    engine.cancel();
    expect(audio.volume).toBeCloseTo(0.75, 3);
    expect(engine.getState().mode).toBe("off");
    expect(audio.paused).toBe(false);

    engine.dispose();
  });

  it("supports end_of_track mode and consumes expiry once when track ends", () => {
    const audio = createFakeAudio(0.9);
    const onExpired = vi.fn();
    const engine = createSleepTimerEngine({
      getAudio: () => audio,
      getUserVolume: () => 0.9,
      onExpired,
      isIos: true,
    });

    engine.setPreset("end_of_track");
    expect(engine.getState().mode).toBe("end_of_track");
    expect(engine.getState().label).toBe("End");

    expect(engine.consumeEndOfTrackExpiry()).toBe(true);
    expect(engine.getState().mode).toBe("off");
    expect(onExpired).toHaveBeenCalledWith("Sleep timer paused at end of track");

    // Second call returns false since timer was already consumed.
    expect(engine.consumeEndOfTrackExpiry()).toBe(false);
    expect(audio.volumeWrites).toHaveLength(0);

    engine.dispose();
  });

  it("catches an expired iOS countdown synchronously on track ended when background setInterval was throttled", () => {
    let clockMs = Date.parse("2026-12-22T22:00:00.000Z");
    const audio = createFakeAudio(0.9);
    const onExpired = vi.fn();
    const onBeforeFadeOrExpire = vi.fn();
    const engine = createSleepTimerEngine({
      getAudio: () => audio,
      getUserVolume: () => 0.9,
      onExpired,
      onBeforeFadeOrExpire,
      isIos: true,
      now: () => clockMs,
    });

    engine.setPreset(15);
    expect(engine.getState().mode).toBe("countdown");

    // Simulate iOS background suspension where wall clock jumps past 15m without setInterval firing
    clockMs += 16 * 60 * 1000;

    // `<audio>` fires `ended`: consumeEndOfTrackExpiry must catch expiry synchronously with zero volume writes
    expect(engine.consumeEndOfTrackExpiry()).toBe(true);
    expect(engine.getState().mode).toBe("off");
    expect(onBeforeFadeOrExpire).toHaveBeenCalledTimes(1);
    expect(onExpired).toHaveBeenCalledWith("Sleep timer paused playback");
    expect(audio.volumeWrites).toHaveLength(0);

    // Selecting end_of_track immediately cancels any active crossfade via onBeforeFadeOrExpire
    engine.setPreset("end_of_track");
    expect(onBeforeFadeOrExpire).toHaveBeenCalledTimes(2);

    // syncNow() immediately reconciles an expired countdown on foreground visibility wake
    engine.setPreset(15);
    clockMs += 15 * 60 * 1000 + 1000;
    engine.syncNow();
    expect(audio.paused).toBe(true);
    expect(engine.getState().mode).toBe("off");
    expect(audio.volumeWrites).toHaveLength(0);

    engine.dispose();
  });
});
