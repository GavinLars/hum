import { RuleConditionFieldSchema } from "@hum/domain";
import { describe, expect, it } from "vitest";
import {
  ADVANCED_RULE_FIELDS,
  DECADE_PRESETS,
  PRIMARY_RULE_FIELDS,
  STARTER_TEMPLATES,
  applyDecadePresetToGroup,
  createDraftFromTemplate,
  detectActiveDecadeInGroup,
  mergeGenreOptions,
} from "./presets.js";
import {
  compileDraftRuleGroup,
  compileDraftSmartPlaylist,
  createDefaultDraftCondition,
} from "./rule-tree.js";

describe("SmartPlaylist presets, decade pills, and starter templates", () => {
  it("partitions all canonical RuleConditionFields cleanly into primary and advanced groups", () => {
    const combined = [...PRIMARY_RULE_FIELDS, ...ADVANCED_RULE_FIELDS];
    expect(new Set(combined).size).toBe(combined.length);
    expect([...combined].sort()).toEqual([...RuleConditionFieldSchema.options].sort());
  });

  it("merges library genres ahead of deduplicated standard genres (case-insensitive)", () => {
    const merged = mergeGenreOptions(
      [
        { genre: "Hip-Hop", trackCount: 25 },
        { genre: "synthwave", trackCount: 8 },
        { genre: "ambient", trackCount: 4 },
      ],
      ["Pop", "hip-hop", "Ambient", "Jazz"],
    );

    expect(merged.library).toEqual([
      { genre: "Hip-Hop", trackCount: 25 },
      { genre: "synthwave", trackCount: 8 },
      { genre: "ambient", trackCount: 4 },
    ]);
    expect(merged.standard).toEqual(["Pop", "Jazz"]);
  });

  it("applies decade presets as year >= start AND year <= end and switches cleanly without duplicating", () => {
    const yearCond = createDefaultDraftCondition("year", "c-year");
    const root = {
      id: "grp-root",
      combinator: "and" as const,
      conditions: [yearCond],
      groups: [],
    };

    const eighties = DECADE_PRESETS.find((d) => d.id === "80s");
    const nineties = DECADE_PRESETS.find((d) => d.id === "90s");
    if (!eighties || !nineties) {
      throw new Error("Missing decade presets");
    }

    const with80s = applyDecadePresetToGroup(root, "grp-root", "c-year", eighties);
    expect(detectActiveDecadeInGroup(with80s)).toBe("80s");
    const compiled80s = compileDraftRuleGroup(with80s);
    expect(compiled80s).toEqual({
      ok: true,
      ruleGroup: {
        combinator: "and",
        conditions: [
          { field: "year", operator: "gte", value: 1980 },
          { field: "year", operator: "lte", value: 1989 },
        ],
        groups: [],
      },
    });

    // Switching to 90s replaces the 80s pair cleanly rather than accumulating year rows.
    const with90s = applyDecadePresetToGroup(with80s, "grp-root", "c-year", nineties);
    expect(with90s.conditions).toHaveLength(2);
    expect(detectActiveDecadeInGroup(with90s)).toBe("90s");
    const compiled90s = compileDraftRuleGroup(with90s);
    expect(compiled90s).toEqual({
      ok: true,
      ruleGroup: {
        combinator: "and",
        conditions: [
          { field: "year", operator: "gte", value: 1990 },
          { field: "year", operator: "lte", value: 1999 },
        ],
        groups: [],
      },
    });
  });

  it("nests a decade AND group when applied inside an OR group", () => {
    const yearCond = createDefaultDraftCondition("year", "c-or-year");
    const orGroup = {
      id: "grp-or",
      combinator: "or" as const,
      conditions: [yearCond],
      groups: [],
    };
    const preset2010s = DECADE_PRESETS.find((d) => d.id === "2010s");
    if (!preset2010s) {
      throw new Error("Missing 2010s preset");
    }

    const updated = applyDecadePresetToGroup(orGroup, "grp-or", "c-or-year", preset2010s);
    expect(updated.conditions).toHaveLength(0);
    expect(updated.groups).toHaveLength(1);
    const compiled = compileDraftRuleGroup(updated);
    expect(compiled).toEqual({
      ok: true,
      ruleGroup: {
        combinator: "or",
        conditions: [],
        groups: [
          {
            combinator: "and",
            conditions: [
              { field: "year", operator: "gte", value: 2010 },
              { field: "year", operator: "lte", value: 2019 },
            ],
            groups: [],
          },
        ],
      },
    });
  });

  it("compiles every starter template into a valid SmartPlaylist payload", () => {
    expect(STARTER_TEMPLATES).toHaveLength(9);
    for (const template of STARTER_TEMPLATES) {
      const draft = createDraftFromTemplate(template.id, { topArtist: "Baby Keem" });
      const compiled = compileDraftSmartPlaylist(draft);
      expect(compiled.ok, `expected template ${template.id} to compile`).toBe(true);
    }
  });
});
