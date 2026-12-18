import { describe, expect, it } from "vitest";
import { extractPrimaryArtist } from "./artist.js";

describe("extractPrimaryArtist", () => {
  it("prefers non-empty albumArtist unless it is Various Artists", () => {
    expect(extractPrimaryArtist("Baby Keem, Kendrick Lamar", "Baby Keem")).toBe("Baby Keem");
    expect(extractPrimaryArtist("Macklemore feat. Skylar Grey", "Macklemore")).toBe("Macklemore");
    expect(extractPrimaryArtist("Baby Keem, Kendrick Lamar", "Various Artists")).toBe("Baby Keem");
    expect(extractPrimaryArtist("Zach Bryan feat. Kacey Musgraves", "various artists")).toBe(
      "Zach Bryan",
    );
    expect(extractPrimaryArtist("Black Eyed Peas ft. Shakira", "Various")).toBe("Black Eyed Peas");
    expect(extractPrimaryArtist("Baby Keem, Kendrick Lamar", "   ")).toBe("Baby Keem");
    expect(extractPrimaryArtist(null, "Kendrick Lamar")).toBe("Kendrick Lamar");
  });

  it("collapses comma-separated and semicolon-separated collaborator lists", () => {
    expect(extractPrimaryArtist("Baby Keem, Kendrick Lamar")).toBe("Baby Keem");
    expect(extractPrimaryArtist("Baby Keem, Kendrick Lamar, Travis Scott")).toBe("Baby Keem");
    expect(extractPrimaryArtist("Metro Boomin, The Weeknd")).toBe("Metro Boomin");
    expect(extractPrimaryArtist("Daft Punk; Pharrell Williams")).toBe("Daft Punk");
    expect(extractPrimaryArtist("Baby Keem, Kendrick Lamar", "Baby Keem, Kendrick Lamar")).toBe(
      "Baby Keem",
    );
  });

  it("strips feat., ft., featuring, and with suffixes (bare or parenthesized)", () => {
    expect(extractPrimaryArtist("Zach Bryan feat. Kacey Musgraves")).toBe("Zach Bryan");
    expect(extractPrimaryArtist("Zach Bryan (feat. Kacey Musgraves)")).toBe("Zach Bryan");
    expect(extractPrimaryArtist("Black Eyed Peas ft. Shakira")).toBe("Black Eyed Peas");
    expect(extractPrimaryArtist("Black Eyed Peas [ft. Shakira]")).toBe("Black Eyed Peas");
    expect(extractPrimaryArtist("Macklemore featuring Skylar Grey")).toBe("Macklemore");
    expect(extractPrimaryArtist("Calvin Harris with Dua Lipa")).toBe("Calvin Harris");
    expect(extractPrimaryArtist("Within Temptation")).toBe("Within Temptation");
  });

  it("preserves comma-containing artist names such as Tyler, The Creator", () => {
    expect(extractPrimaryArtist("Tyler, The Creator")).toBe("Tyler, The Creator");
    expect(extractPrimaryArtist("Tyler, The Creator, Kali Uchis")).toBe("Tyler, The Creator");
    expect(extractPrimaryArtist("Tyler, The Creator feat. Frank Ocean")).toBe("Tyler, The Creator");
    expect(extractPrimaryArtist("Tyler, The Creator (feat. Lil Wayne)", "Tyler, The Creator")).toBe(
      "Tyler, The Creator",
    );
    expect(extractPrimaryArtist("Earth, Wind & Fire")).toBe("Earth, Wind & Fire");
    expect(extractPrimaryArtist("Earth, Wind & Fire, The Emotions")).toBe("Earth, Wind & Fire");
  });

  it("returns empty string for null, undefined, or whitespace-only inputs", () => {
    expect(extractPrimaryArtist(null)).toBe("");
    expect(extractPrimaryArtist(undefined)).toBe("");
    expect(extractPrimaryArtist("   ", "   ")).toBe("");
    expect(extractPrimaryArtist(null, "Various Artists")).toBe("");
  });
});
