import { describe, expect, it } from "vitest";
import {
  BUILT_IN_VIBES,
  EXCLUDED_SEASONAL_GENRE_TERMS,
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

  it("includes each Vibe's canonical tag inside its OR matching group alongside seasonal-filtered fallbacks", () => {
    for (const vibe of BUILT_IN_VIBES) {
      const orGroup = vibe.ruleGroup.groups.find((group) => group.combinator === "or");
      expect(orGroup).toBeDefined();
      expect(orGroup?.conditions).toContainEqual({
        field: "tag",
        operator: "includes",
        value: vibe.tagName,
      });

      // Fallback rules live inside an AND group that excludes holiday/seasonal genres
      // so explicit Vibe Tags still take priority over seasonal exclusions.
      const fallbackAndGroup = orGroup?.groups.find((group) => group.combinator === "and");
      expect(fallbackAndGroup).toBeDefined();
      for (const term of EXCLUDED_SEASONAL_GENRE_TERMS) {
        expect(fallbackAndGroup?.conditions).toContainEqual({
          field: "genre",
          operator: "not_contains",
          value: term,
        });
      }

      const fallbackOrGroup = fallbackAndGroup?.groups.find((group) => group.combinator === "or");
      expect(fallbackOrGroup).toBeDefined();
      expect((fallbackOrGroup?.conditions.length ?? 0) > 0).toBe(true);
    }
  });

  it("defines distinct fallback profiles across all 7 Vibes and separates Gym from Hype", () => {
    const extractFallbackGenres = (vibeId: (typeof VibeIdSchema.options)[number]): string[] => {
      const vibe = getBuiltInVibeById(vibeId);
      const orGroup = vibe.ruleGroup.groups[0];
      const fallbackAnd = orGroup?.groups[0];
      const fallbackOr = fallbackAnd?.groups[0];
      return (fallbackOr?.conditions ?? [])
        .filter((c) => c.field === "genre" && c.operator === "contains")
        .map((c) => String(c.value));
    };

    // All 7 Vibes must have unique serialized fallback rule profiles.
    const serializedFallbacks = new Set(
      BUILT_IN_VIBES.map((vibe) => JSON.stringify(vibe.ruleGroup.groups[0]?.groups[0])),
    );
    expect(serializedFallbacks.size).toBe(BUILT_IN_VIBES.length);

    // Gym and Hype must have zero genre overlap and distinct sort orders so they do not open identically.
    const gymGenres = new Set(extractFallbackGenres("gym"));
    const hypeGenres = extractFallbackGenres("hype");
    const sharedGymHypeGenres = hypeGenres.filter((genre) => gymGenres.has(genre));
    expect(sharedGymHypeGenres).toEqual([]);
    expect(getBuiltInVibeById("gym").sortOrder).not.toEqual(getBuiltInVibeById("hype").sortOrder);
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
