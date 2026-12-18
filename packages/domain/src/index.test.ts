import { describe, expect, it } from "vitest";
import { isDisliked } from "./index.js";

describe("@hum/domain smoke boundary", () => {
  it("identifies disliked preference state", () => {
    expect(isDisliked("disliked")).toBe(true);
    expect(isDisliked("liked")).toBe(false);
    expect(isDisliked("neutral")).toBe(false);
  });
});
