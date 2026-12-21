import { describe, expect, it } from "vitest";
import { computeActiveRowScrollTop } from "./queue-auto-scroll";

describe("computeActiveRowScrollTop", () => {
  it("returns null when the active row is already visible within padding", () => {
    const result = computeActiveRowScrollTop({
      containerScrollTop: 100,
      containerTop: 50,
      containerHeight: 400,
      rowTop: 120,
      rowHeight: 56,
      paddingPx: 16,
    });
    expect(result).toBeNull();
  });

  it("scrolls down when the active row falls below the visible viewport", () => {
    const result = computeActiveRowScrollTop({
      containerScrollTop: 100,
      containerTop: 50,
      containerHeight: 400,
      rowTop: 480,
      rowHeight: 56,
      paddingPx: 16,
    });
    // relativeTop = 430, target = 100 + 430 - 16 = 514
    expect(result).toBe(514);
  });

  it("scrolls up and clamps to 0 when the active row is above the visible viewport", () => {
    const scrolledUp = computeActiveRowScrollTop({
      containerScrollTop: 220,
      containerTop: 100,
      containerHeight: 400,
      rowTop: 60,
      rowHeight: 56,
      paddingPx: 16,
    });
    // relativeTop = -40, target = 220 - 40 - 16 = 164
    expect(scrolledUp).toBe(164);

    const clamped = computeActiveRowScrollTop({
      containerScrollTop: 10,
      containerTop: 100,
      containerHeight: 400,
      rowTop: 40,
      rowHeight: 56,
      paddingPx: 16,
    });
    expect(clamped).toBe(0);
  });
});
