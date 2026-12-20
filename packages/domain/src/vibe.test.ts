import { describe, expect, it } from "vitest";
import {
  BUILT_IN_VIBES,
  RuleGroupSchema,
  SortOrderSchema,
  TagNameSchema,
  VibeIdSchema,
  VibeSchema,
  getBuiltInVibeById,
  getTrackVibeIds,
  isVibeTagName,
  ruleGroupTargetsDisliked,
} from "./index.js";

describe("BUILT_IN_VIBES", () => {
  it("defines the exact 7 canonical Vibes in display order", () => {
    expect(BUILT_IN_VIBES).toHaveLength(7);
    expect(BUILT_IN_VIBES.map((vibe) => vibe.id)).toEqual([
      "car",
      "flight",
      "focus",
      "gym",
      "late-night",
      "chill",
      "hype",
    ]);
    expect(BUILT_IN_VIBES.map((vibe) => vibe.label)).toEqual([
      "Car",
      "Flight",
      "Focus",
      "Gym",
      "Late Night",
      "Chill",
      "Hype",
    ]);
  });

  it("validates every Vibe against VibeSchema, RuleGroupSchema, SortOrderSchema, and TagNameSchema", () => {
    for (const vibe of BUILT_IN_VIBES) {
      expect(() => VibeSchema.parse(vibe)).not.toThrow();
      expect(() => RuleGroupSchema.parse(vibe.ruleGroup)).not.toThrow();
      expect(() => SortOrderSchema.parse(vibe.sortOrder)).not.toThrow();
      expect(TagNameSchema.safeParse(vibe.tagName).success).toBe(true);
      expect(vibe.tagName).toBe(vibe.id);
    }
  });

  it("explicitly excludes disliked tracks and never targets disliked", () => {
    for (const vibe of BUILT_IN_VIBES) {
      expect(ruleGroupTargetsDisliked(vibe.ruleGroup)).toBe(false);
      expect(vibe.ruleGroup.combinator).toBe("and");
      expect(vibe.ruleGroup.conditions).toContainEqual({
        field: "preference",
        operator: "not_equals",
        value: "disliked",
      });
    }
  });

  it("includes each Vibe's canonical tag inside its OR matching group alongside smart fallbacks", () => {
    for (const vibe of BUILT_IN_VIBES) {
      const orGroup = vibe.ruleGroup.groups.find((group) => group.combinator === "or");
      expect(orGroup).toBeDefined();
      expect(orGroup?.conditions).toContainEqual({
        field: "tag",
        operator: "includes",
        value: vibe.tagName,
      });
      // Every Vibe also has fallback conditions so it works on day 1 before manual tagging.
      expect((orGroup?.conditions.length ?? 0) > 1).toBe(true);
    }
  });

  it("looks up every Vibe by VibeId and extracts multi-vibe tags in canonical order", () => {
    for (const id of VibeIdSchema.options) {
      expect(getBuiltInVibeById(id).id).toBe(id);
      expect(isVibeTagName(id)).toBe(true);
    }

    expect(isVibeTagName("custom-tag")).toBe(false);
    expect(isVibeTagName("Car")).toBe(false);

    expect(getTrackVibeIds(["hype", "custom-tag", "car", "gym"])).toEqual(["car", "gym", "hype"]);
    expect(getTrackVibeIds(["roadtrip", "study"])).toEqual([]);
  });

  it("rejects malformed Vibe payloads where tagName does not match id", () => {
    const carVibe = getBuiltInVibeById("car");
    const invalid = VibeSchema.safeParse({
      ...carVibe,
      tagName: "hype",
    });
    expect(invalid.success).toBe(false);
  });
});
