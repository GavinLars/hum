import { type RuleGroup, RuleGroupSchema } from "@hum/domain";
import { describe, expect, it } from "vitest";
import {
  EMPTY_SIMPLE_FILTERS,
  type SimplePlaylistFilters,
  compileSimpleFiltersToRuleGroup,
  extractSimpleFiltersFromRuleGroup,
  filterVisibleLibraryGenres,
  toggleDecadeInList,
  toggleValueInList,
} from "./simple-filters.js";

describe("Simple Mode SmartPlaylist pill filters <-> canonical RuleGroup AST", () => {
  it("round-trips empty filters as an empty AND RuleGroup (all non-disliked tracks)", () => {
    const ruleGroup = compileSimpleFiltersToRuleGroup(EMPTY_SIMPLE_FILTERS);
    expect(RuleGroupSchema.safeParse(ruleGroup).success).toBe(true);
    expect(ruleGroup).toEqual({
      combinator: "and",
      conditions: [],
      groups: [],
    });
    expect(extractSimpleFiltersFromRuleGroup(ruleGroup)).toEqual({
      ok: true,
      filters: EMPTY_SIMPLE_FILTERS,
    });
  });

  it("round-trips Liked Only preference toggle", () => {
    const filters: SimplePlaylistFilters = {
      ...EMPTY_SIMPLE_FILTERS,
      preferenceMode: "liked",
    };
    const ruleGroup = compileSimpleFiltersToRuleGroup(filters);
    expect(RuleGroupSchema.safeParse(ruleGroup).success).toBe(true);
    expect(ruleGroup).toEqual({
      combinator: "and",
      conditions: [{ field: "preference", operator: "equals", value: "liked" }],
      groups: [],
    });
    expect(extractSimpleFiltersFromRuleGroup(ruleGroup)).toEqual({
      ok: true,
      filters,
    });
  });

  it("compiles a single decade flat on root AND and round-trips cleanly", () => {
    const filters: SimplePlaylistFilters = {
      ...EMPTY_SIMPLE_FILTERS,
      decades: ["90s"],
    };
    const ruleGroup = compileSimpleFiltersToRuleGroup(filters);
    expect(RuleGroupSchema.safeParse(ruleGroup).success).toBe(true);
    expect(ruleGroup).toEqual({
      combinator: "and",
      conditions: [
        { field: "year", operator: "gte", value: 1990 },
        { field: "year", operator: "lte", value: 1999 },
      ],
      groups: [],
    });
    expect(extractSimpleFiltersFromRuleGroup(ruleGroup)).toEqual({
      ok: true,
      filters,
    });
  });

  it("compiles multi-decade selections into a nested OR of decade AND groups and round-trips", () => {
    const filters: SimplePlaylistFilters = {
      ...EMPTY_SIMPLE_FILTERS,
      decades: ["2010s", "80s", "90s"],
    };
    const ruleGroup = compileSimpleFiltersToRuleGroup(filters);
    expect(RuleGroupSchema.safeParse(ruleGroup).success).toBe(true);
    expect(ruleGroup).toEqual({
      combinator: "and",
      conditions: [],
      groups: [
        {
          combinator: "or",
          conditions: [],
          groups: [
            {
              combinator: "and",
              conditions: [
                { field: "year", operator: "gte", value: 1980 },
                { field: "year", operator: "lte", value: 1989 },
              ],
              groups: [],
            },
            {
              combinator: "and",
              conditions: [
                { field: "year", operator: "gte", value: 1990 },
                { field: "year", operator: "lte", value: 1999 },
              ],
              groups: [],
            },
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
      ],
    });
    expect(extractSimpleFiltersFromRuleGroup(ruleGroup)).toEqual({
      ok: true,
      filters: {
        ...EMPTY_SIMPLE_FILTERS,
        decades: ["80s", "90s", "2010s"],
      },
    });
  });

  it("compiles multi-artist, multi-genre, and multi-tag selections into nested OR groups and round-trips", () => {
    const filters: SimplePlaylistFilters = {
      preferenceMode: "liked",
      decades: ["90s", "2000s"],
      genres: ["Hip-Hop", "R&B"],
      artists: ["Kendrick Lamar", "Baby Keem"],
      tags: ["late-night", "gym"],
    };
    const ruleGroup = compileSimpleFiltersToRuleGroup(filters);
    expect(RuleGroupSchema.safeParse(ruleGroup).success).toBe(true);
    expect(ruleGroup.combinator).toBe("and");
    expect(ruleGroup.conditions).toEqual([
      { field: "preference", operator: "equals", value: "liked" },
    ]);
    expect(ruleGroup.groups).toHaveLength(4);
    expect(ruleGroup.groups[2]).toEqual({
      combinator: "or",
      conditions: [
        { field: "artist", operator: "contains", value: "Kendrick Lamar" },
        { field: "artist", operator: "contains", value: "Baby Keem" },
      ],
      groups: [],
    });

    expect(extractSimpleFiltersFromRuleGroup(ruleGroup)).toEqual({
      ok: true,
      filters,
    });
  });

  it("extracts legacy single-condition playlists using equals/contains operators cleanly", () => {
    const legacyGroup: RuleGroup = {
      combinator: "and",
      conditions: [
        { field: "genre", operator: "contains", value: "Ambient" },
        { field: "artist", operator: "equals", value: "Brian Eno" },
        { field: "tag", operator: "equals", value: "focus" },
      ],
      groups: [],
    };
    expect(extractSimpleFiltersFromRuleGroup(legacyGroup)).toEqual({
      ok: true,
      filters: {
        preferenceMode: "all",
        decades: [],
        genres: ["Ambient"],
        artists: ["Brian Eno"],
        tags: ["focus"],
      },
    });
  });

  it("extracts top-level OR groups of artists or decades cleanly", () => {
    const topLevelArtistOr: RuleGroup = {
      combinator: "or",
      conditions: [
        { field: "artist", operator: "contains", value: "Daft Punk" },
        { field: "artist", operator: "contains", value: "Justice" },
      ],
      groups: [],
    };
    expect(extractSimpleFiltersFromRuleGroup(topLevelArtistOr)).toEqual({
      ok: true,
      filters: {
        ...EMPTY_SIMPLE_FILTERS,
        artists: ["Daft Punk", "Justice"],
      },
    });
  });

  it("flags advanced predicates and non-representable trees so Advanced Rules stays active", () => {
    const playCountRule: RuleGroup = {
      combinator: "and",
      conditions: [{ field: "playCount", operator: "gte", value: 5 }],
      groups: [],
    };
    expect(extractSimpleFiltersFromRuleGroup(playCountRule).ok).toBe(false);

    const dislikedRule: RuleGroup = {
      combinator: "and",
      conditions: [{ field: "preference", operator: "equals", value: "disliked" }],
      groups: [],
    };
    expect(extractSimpleFiltersFromRuleGroup(dislikedRule).ok).toBe(false);

    const customYearRule: RuleGroup = {
      combinator: "and",
      conditions: [{ field: "year", operator: "gte", value: 2015 }],
      groups: [],
    };
    expect(extractSimpleFiltersFromRuleGroup(customYearRule).ok).toBe(false);

    const andMultipleGenres: RuleGroup = {
      combinator: "and",
      conditions: [
        { field: "genre", operator: "includes", value: "Rock" },
        { field: "genre", operator: "includes", value: "Jazz" },
      ],
      groups: [],
    };
    expect(extractSimpleFiltersFromRuleGroup(andMultipleGenres).ok).toBe(false);
  });

  it("hides generic 'Music' genre when real genres exist, but keeps it when alone or selected", () => {
    expect(
      filterVisibleLibraryGenres([
        { genre: "Music", trackCount: 50 },
        { genre: "Hip-Hop", trackCount: 30 },
        { genre: "Pop", trackCount: 20 },
      ]),
    ).toEqual([
      { genre: "Hip-Hop", trackCount: 30 },
      { genre: "Pop", trackCount: 20 },
    ]);

    expect(filterVisibleLibraryGenres([{ genre: "Music", trackCount: 50 }])).toEqual([
      { genre: "Music", trackCount: 50 },
    ]);

    expect(
      filterVisibleLibraryGenres(
        [
          { genre: "Music", trackCount: 50 },
          { genre: "Jazz", trackCount: 10 },
        ],
        ["Music"],
      ),
    ).toEqual([
      { genre: "Music", trackCount: 50 },
      { genre: "Jazz", trackCount: 10 },
    ]);
  });

  it("toggles decade and string filter values idempotently", () => {
    expect(toggleDecadeInList(["90s"], "80s")).toEqual(["80s", "90s"]);
    expect(toggleDecadeInList(["80s", "90s"], "80s")).toEqual(["90s"]);

    expect(toggleValueInList(["Rock"], "Indie")).toEqual(["Rock", "Indie"]);
    expect(toggleValueInList(["Rock", "Indie"], "rock")).toEqual(["Indie"]);
  });
});
