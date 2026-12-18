import { describe, expect, it } from "vitest";
import { computeDragAutoScrollDelta } from "./drag-auto-scroll.js";

describe("computeDragAutoScrollDelta", () => {
  it("returns 0 when pointer is safely inside the middle of the scroll container", () => {
    expect(computeDragAutoScrollDelta(250, 100, 500)).toBe(0);
    expect(computeDragAutoScrollDelta(300, 100, 500)).toBe(0);
  });

  it("scrolls upward (negative delta) near or above the top edge and accelerates toward the edge", () => {
    const nearTop = computeDragAutoScrollDelta(155, 100, 500);
    const atTop = computeDragAutoScrollDelta(100, 100, 500);
    const aboveTop = computeDragAutoScrollDelta(60, 100, 500);

    expect(nearTop).toBeLessThan(0);
    expect(atTop).toBeLessThan(nearTop);
    expect(aboveTop).toBeCloseTo(atTop, 5);
  });

  it("scrolls downward (positive delta) near or below the bottom edge and scales by frame deltaMs", () => {
    const nearBottom = computeDragAutoScrollDelta(445, 100, 500, 16.67);
    const atBottom = computeDragAutoScrollDelta(500, 100, 500, 16.67);
    const atBottomHalfFrame = computeDragAutoScrollDelta(500, 100, 500, 8.335);

    expect(nearBottom).toBeGreaterThan(0);
    expect(atBottom).toBeGreaterThan(nearBottom);
    expect(atBottomHalfFrame).toBeCloseTo(atBottom / 2, 3);
  });

  it("returns 0 for degenerate container bounds", () => {
    expect(computeDragAutoScrollDelta(100, 200, 200)).toBe(0);
    expect(computeDragAutoScrollDelta(Number.NaN, 0, 500)).toBe(0);
  });
});
