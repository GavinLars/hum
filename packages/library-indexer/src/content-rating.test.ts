import { describe, expect, it } from "vitest";
import { extractContentRatingFromTags } from "./content-rating.js";

describe("extractContentRatingFromTags", () => {
  it("extracts ITUNESADVISORY / rtng / TXXX:ITUNESADVISORY / EXPLICIT tags across container formats", () => {
    expect(
      extractContentRatingFromTags({
        native: { vorbis: [{ id: "ITUNESADVISORY", value: "1" }] },
      }),
    ).toBe("explicit");

    expect(
      extractContentRatingFromTags({
        native: { iTunes: [{ id: "rtng", value: 4 }] },
      }),
    ).toBe("explicit");

    expect(
      extractContentRatingFromTags({
        native: { iTunes: [{ id: "rtng", value: 2 }] },
      }),
    ).toBe("clean");

    expect(
      extractContentRatingFromTags({
        native: {
          "ID3v2.4": [{ id: "TXXX", value: { description: "ITUNESADVISORY", text: "1" } }],
        },
      }),
    ).toBe("explicit");

    expect(
      extractContentRatingFromTags({
        native: { vorbis: [{ id: "EXPLICIT", value: "yes" }] },
      }),
    ).toBe("explicit");

    expect(
      extractContentRatingFromTags({
        native: { vorbis: [{ id: "EXPLICIT", value: "no" }] },
      }),
    ).toBe("clean");

    // Star ratings in numeric RATING tag should not trigger explicit false positives
    expect(
      extractContentRatingFromTags({
        native: { vorbis: [{ id: "RATING", value: 4 }] },
      }),
    ).toBe("unknown");

    // Textual advisory inside RATING tag still works
    expect(
      extractContentRatingFromTags({
        native: { vorbis: [{ id: "RATING", value: "Explicit" }] },
      }),
    ).toBe("explicit");
  });

  it("falls back to explicit or clean title/album markers when native advisory tags are absent", () => {
    expect(extractContentRatingFromTags({ title: "Track (Explicit)" })).toBe("explicit");
    expect(extractContentRatingFromTags({ title: "Track (Clean Version)" })).toBe("clean");
    expect(extractContentRatingFromTags({ title: "Track", album: "Album (Radio Edit)" })).toBe(
      "clean",
    );
    expect(extractContentRatingFromTags({ title: "Normal Studio Track" })).toBe("unknown");
  });
});
