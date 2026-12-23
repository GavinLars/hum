import { describe, expect, it } from "vitest";
import {
  HIDE_LIVE_RECORDINGS_SETTING_KEY,
  LibrarySettingsSchema,
  LibrarySettingsStatusSchema,
  UpdateLibrarySettingsInputSchema,
  isLiveRecordingTrack,
  shouldHideLiveRecordingTrack,
} from "./live-recording.js";

describe("isLiveRecordingTrack", () => {
  const truePositives: readonly {
    readonly label: string;
    readonly title: string;
    readonly album?: string | null;
  }[] = [
    { label: "parenthetical (Live)", title: "Step Up (Live)" },
    { label: "bracketed [Live at Red Rocks]", title: "Demons [Live at Red Rocks]" },
    { label: "dash Live suffix", title: "Everlong - Live" },
    { label: "dash Live Version", title: "Creep - Live Version" },
    { label: "dash Live Acoustic", title: "Plush — Live Acoustic" },
    { label: "MTV Unplugged album", title: "About a Girl", album: "MTV Unplugged in New York" },
    { label: "Tiny Desk Concert", title: "Tiny Desk Concert: Free Room" },
    { label: "BBC Live Lounge", title: "Time Like These (BBC Live Lounge)" },
    { label: "BBC Live standalone", title: "Song - BBC Live" },
    { label: "Live Session", title: "Acoustic Medley - Live Session" },
    {
      label: "Live from venue",
      title: "Olivia Rodrigo - cigarette smoke (live from The Unraveled Tour)",
    },
    { label: "Live from album", title: "Track 1", album: "Live from Madison Square Garden" },
    { label: "Live in city", title: "Papercut (Live In Nottingham 2003)" },
    { label: "Live on show", title: "Sabotage - Live on SNL" },
    { label: "Recorded Live in parens", title: "Hysteria (Recorded Live at Earl's Court 2004)" },
    { label: "Live tour name in parens", title: "Wish (Live Projekt Revolution 2004)" },
    { label: "Live London Sessions", title: "Demons (Live London Sessions / 2013)" },
    { label: "Acoustic Live in parens", title: "Black (Acoustic Live)" },
  ];

  for (const sample of truePositives) {
    it(`detects live recording: ${sample.label}`, () => {
      expect(isLiveRecordingTrack({ title: sample.title, album: sample.album ?? null })).toBe(true);
    });
  }

  const falsePositives: readonly {
    readonly label: string;
    readonly title: string;
    readonly album?: string | null;
  }[] = [
    { label: "Alive", title: "Alive", album: "Ten" },
    { label: "Live Forever", title: "Live Forever", album: "Definitely Maybe" },
    { label: "Stayin' Alive", title: "Stayin' Alive", album: "Saturday Night Fever" },
    { label: "Livin' on a Prayer", title: "Livin' on a Prayer", album: "Slippery When Wet" },
    { label: "Delivery", title: "Special Delivery", album: "Delivery" },
    { label: "Live Wire", title: "Live Wire", album: "High Voltage" },
    { label: "Live and Let Die", title: "Live And Let Die", album: "Use Your Illusion I" },
    { label: "Wanted Dead Or Alive", title: "Wanted Dead Or Alive", album: "Slippery When Wet" },
    {
      label: "To Live Is to Die",
      title: "To Live Is to Die (Remastered)",
      album: "...And Justice for All",
    },
    { label: "The Sharpest Lives", title: "The Sharpest Lives", album: "The Black Parade" },
    { label: "The Day I Tried To Live", title: "The Day I Tried To Live", album: "Superunknown" },
    { label: "Scared To Live", title: "Scared To Live", album: "After Hours" },
    { label: "Live in the Moment", title: "Live in the Moment", album: "Woodstock" },
    { label: "Live on the Edge", title: "Live on the Edge", album: "Studio Album" },
    {
      label: "Producer name Amp Live in parens",
      title: "Plc.4 Mie Hæd (Amp Live Reanimation) (feat. Zion)",
      album: "Hybrid Theory",
    },
    { label: "Olive", title: "Olive Branch", album: "Oliver" },
  ];

  for (const sample of falsePositives) {
    it(`does not false-positive on studio track: ${sample.label}`, () => {
      expect(isLiveRecordingTrack({ title: sample.title, album: sample.album ?? null })).toBe(
        false,
      );
    });
  }
});

describe("shouldHideLiveRecordingTrack", () => {
  it("hides neutral and disliked live tracks only when hideLiveRecordings is true", () => {
    expect(
      shouldHideLiveRecordingTrack(
        { title: "Basket Case (Live at Woodstock 1994)", album: "Dookie", preference: "neutral" },
        true,
      ),
    ).toBe(true);
    expect(
      shouldHideLiveRecordingTrack(
        { title: "Basket Case (Live at Woodstock 1994)", album: "Dookie", preference: "disliked" },
        true,
      ),
    ).toBe(true);
    expect(
      shouldHideLiveRecordingTrack(
        { title: "Basket Case (Live at Woodstock 1994)", album: "Dookie", preference: "neutral" },
        false,
      ),
    ).toBe(false);
  });

  it("always keeps liked live tracks visible even when hideLiveRecordings is true", () => {
    expect(
      shouldHideLiveRecordingTrack(
        {
          title: "Olivia Rodrigo - cigarette smoke (live from The Unraveled Tour)",
          album: null,
          preference: "liked",
        },
        true,
      ),
    ).toBe(false);
  });

  it("never hides studio tracks regardless of preference", () => {
    expect(
      shouldHideLiveRecordingTrack(
        { title: "Live Forever", album: "Definitely Maybe", preference: "neutral" },
        true,
      ),
    ).toBe(false);
  });
});

describe("LibrarySettings schemas", () => {
  it("validates settings payloads and rejects empty patches", () => {
    expect(HIDE_LIVE_RECORDINGS_SETTING_KEY).toBe("library.hideLiveRecordings");
    expect(LibrarySettingsSchema.parse({ hideLiveRecordings: true })).toEqual({
      hideLiveRecordings: true,
      familyMode: false,
    });
    expect(
      LibrarySettingsStatusSchema.parse({
        hideLiveRecordings: true,
        hiddenLiveTrackCount: 142,
        likedLiveTrackCount: 3,
      }),
    ).toEqual({
      hideLiveRecordings: true,
      hiddenLiveTrackCount: 142,
      likedLiveTrackCount: 3,
      familyMode: false,
      explicitTrackCount: 0,
      cleanedTrackCount: 0,
      uncleanedExplicitTrackCount: 0,
      crossfadeSeconds: 0,
      smartCrossfade: true,
    });
    expect(UpdateLibrarySettingsInputSchema.safeParse({}).success).toBe(false);
    expect(UpdateLibrarySettingsInputSchema.safeParse({ hideLiveRecordings: false }).success).toBe(
      true,
    );
    expect(UpdateLibrarySettingsInputSchema.safeParse({ familyMode: true }).success).toBe(true);
    expect(
      UpdateLibrarySettingsInputSchema.safeParse({ crossfadeSeconds: 6, smartCrossfade: false })
        .success,
    ).toBe(true);
    expect(UpdateLibrarySettingsInputSchema.safeParse({ crossfadeSeconds: -1 }).success).toBe(
      false,
    );
    expect(UpdateLibrarySettingsInputSchema.safeParse({ crossfadeSeconds: 11 }).success).toBe(
      false,
    );
    expect(UpdateLibrarySettingsInputSchema.safeParse({ crossfadeSeconds: 2.5 }).success).toBe(
      false,
    );
  });
});
