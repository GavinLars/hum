import {
  type GenreSummary,
  type RuleCondition,
  type RuleGroup,
  type SortOrder,
  TagNameSchema,
} from "@hum/domain";
import { DECADE_PRESETS, type DecadeId, type DecadePreset } from "./presets.js";

export type PreferenceFilterMode = "all" | "liked";

export interface SimplePlaylistFilters {
  readonly preferenceMode: PreferenceFilterMode;
  readonly decades: readonly DecadeId[];
  readonly genres: readonly string[];
  readonly artists: readonly string[];
  readonly tags: readonly string[];
}

export const EMPTY_SIMPLE_FILTERS: SimplePlaylistFilters = {
  preferenceMode: "all",
  decades: [],
  genres: [],
  artists: [],
  tags: [],
};

export interface SimpleSortOption {
  readonly id: string;
  readonly label: string;
  readonly sortOrder: SortOrder;
}

export const SIMPLE_SORT_OPTIONS: readonly SimpleSortOption[] = [
  { id: "random", label: "Shuffle", sortOrder: { field: "random", direction: "desc" } },
  { id: "playCount", label: "Most Played", sortOrder: { field: "playCount", direction: "desc" } },
  { id: "addedAt", label: "Recently Added", sortOrder: { field: "addedAt", direction: "desc" } },
  { id: "artist", label: "Artist", sortOrder: { field: "artist", direction: "asc" } },
  { id: "title", label: "Title", sortOrder: { field: "title", direction: "asc" } },
];

export interface SimpleLimitPreset {
  readonly label: string;
  readonly limitText: string;
}

export const SIMPLE_LIMIT_PRESETS: readonly SimpleLimitPreset[] = [
  { label: "All", limitText: "" },
  { label: "25", limitText: "25" },
  { label: "50", limitText: "50" },
  { label: "100", limitText: "100" },
  { label: "200", limitText: "200" },
];

export type SimpleFilterExtractionResult =
  | { readonly ok: true; readonly filters: SimplePlaylistFilters }
  | { readonly ok: false; readonly reason: string };

const GENERIC_GENRE_KEY = "music";

function findDecadePresetById(id: DecadeId): DecadePreset | undefined {
  return DECADE_PRESETS.find((preset) => preset.id === id);
}

function matchDecadeFromYearConditions(conditions: readonly RuleCondition[]): DecadeId | null {
  if (conditions.length !== 2) {
    return null;
  }
  const first = conditions[0];
  const second = conditions[1];
  if (!first || !second || first.field !== "year" || second.field !== "year") {
    return null;
  }
  const gteCond = first.operator === "gte" ? first : second.operator === "gte" ? second : null;
  const lteCond = first.operator === "lte" ? first : second.operator === "lte" ? second : null;
  if (!gteCond || !lteCond) {
    return null;
  }
  const matched = DECADE_PRESETS.find(
    (preset) => preset.startYear === gteCond.value && preset.endYear === lteCond.value,
  );
  return matched ? matched.id : null;
}

function matchSingleDecadeGroup(group: RuleGroup): DecadeId | null {
  if (group.combinator !== "and" || group.groups.length > 0) {
    return null;
  }
  return matchDecadeFromYearConditions(group.conditions);
}

function normalizeUniqueStrings(values: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    const key = trimmed.toLowerCase();
    if (trimmed.length > 0 && !seen.has(key)) {
      seen.add(key);
      result.push(trimmed);
    }
  }
  return result;
}

function normalizeUniqueTags(values: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const normalized = raw.trim().toLowerCase();
    const parsed = TagNameSchema.safeParse(normalized);
    if (parsed.success && !seen.has(parsed.data)) {
      seen.add(parsed.data);
      result.push(parsed.data);
    }
  }
  return result;
}

function normalizeOrderedDecades(decades: readonly DecadeId[]): readonly DecadeId[] {
  const selected = new Set<DecadeId>(decades);
  const ordered: DecadeId[] = [];
  for (const preset of DECADE_PRESETS) {
    if (selected.has(preset.id)) {
      ordered.push(preset.id);
    }
  }
  return ordered;
}

/**
 * Compiles Simple Mode pill selections into a canonical `@hum/domain` `RuleGroup` AST.
 * Multi-select decades, genres, artists, and tags compile into nested `OR` groups combined
 * at the root with `AND`.
 */
export function compileSimpleFiltersToRuleGroup(filters: SimplePlaylistFilters): RuleGroup {
  const conditions: RuleCondition[] = [];
  const groups: RuleGroup[] = [];

  if (filters.preferenceMode === "liked") {
    conditions.push({
      field: "preference",
      operator: "equals",
      value: "liked",
    });
  }

  const orderedDecades = normalizeOrderedDecades(filters.decades);
  if (orderedDecades.length === 1) {
    const singleId = orderedDecades[0];
    const preset = singleId ? findDecadePresetById(singleId) : undefined;
    if (preset) {
      conditions.push(
        { field: "year", operator: "gte", value: preset.startYear },
        { field: "year", operator: "lte", value: preset.endYear },
      );
    }
  } else if (orderedDecades.length > 1) {
    const decadeGroups: RuleGroup[] = [];
    for (const decadeId of orderedDecades) {
      const preset = findDecadePresetById(decadeId);
      if (preset) {
        decadeGroups.push({
          combinator: "and",
          conditions: [
            { field: "year", operator: "gte", value: preset.startYear },
            { field: "year", operator: "lte", value: preset.endYear },
          ],
          groups: [],
        });
      }
    }
    if (decadeGroups.length > 0) {
      groups.push({
        combinator: "or",
        conditions: [],
        groups: decadeGroups,
      });
    }
  }

  const genres = normalizeUniqueStrings(filters.genres);
  if (genres.length === 1 && genres[0]) {
    conditions.push({
      field: "genre",
      operator: "includes",
      value: genres[0],
    });
  } else if (genres.length > 1) {
    groups.push({
      combinator: "or",
      conditions: genres.map((genre) => ({
        field: "genre" as const,
        operator: "includes" as const,
        value: genre,
      })),
      groups: [],
    });
  }

  const artists = normalizeUniqueStrings(filters.artists);
  if (artists.length === 1 && artists[0]) {
    conditions.push({
      field: "artist",
      operator: "contains",
      value: artists[0],
    });
  } else if (artists.length > 1) {
    groups.push({
      combinator: "or",
      conditions: artists.map((artist) => ({
        field: "artist" as const,
        operator: "contains" as const,
        value: artist,
      })),
      groups: [],
    });
  }

  const tags = normalizeUniqueTags(filters.tags);
  if (tags.length === 1 && tags[0]) {
    conditions.push({
      field: "tag",
      operator: "includes",
      value: tags[0],
    });
  } else if (tags.length > 1) {
    groups.push({
      combinator: "or",
      conditions: tags.map((tag) => ({
        field: "tag" as const,
        operator: "includes" as const,
        value: tag,
      })),
      groups: [],
    });
  }

  return {
    combinator: "and",
    conditions,
    groups,
  };
}

function isSimpleGenreCondition(
  cond: RuleCondition,
): cond is Extract<RuleCondition, { readonly field: "genre" }> {
  return (
    cond.field === "genre" &&
    (cond.operator === "includes" || cond.operator === "equals" || cond.operator === "contains")
  );
}

function isSimpleArtistCondition(
  cond: RuleCondition,
): cond is Extract<RuleCondition, { readonly field: "artist" }> {
  return cond.field === "artist" && (cond.operator === "contains" || cond.operator === "equals");
}

function isSimpleTagCondition(
  cond: RuleCondition,
): cond is Extract<RuleCondition, { readonly field: "tag" }> {
  return cond.field === "tag" && (cond.operator === "includes" || cond.operator === "equals");
}

function extractFromOrGroup(
  group: RuleGroup,
):
  | { readonly kind: "decades"; readonly values: readonly DecadeId[] }
  | { readonly kind: "genres"; readonly values: readonly string[] }
  | { readonly kind: "artists"; readonly values: readonly string[] }
  | { readonly kind: "tags"; readonly values: readonly string[] }
  | null {
  if (group.combinator !== "or") {
    return null;
  }

  if (group.conditions.length === 0 && group.groups.length > 0) {
    const decades: DecadeId[] = [];
    for (const child of group.groups) {
      const matched = matchSingleDecadeGroup(child);
      if (!matched) {
        return null;
      }
      decades.push(matched);
    }
    return { kind: "decades", values: normalizeOrderedDecades(decades) };
  }

  if (group.groups.length === 0 && group.conditions.length > 0) {
    if (group.conditions.every(isSimpleGenreCondition)) {
      return {
        kind: "genres",
        values: normalizeUniqueStrings(group.conditions.map((c) => c.value)),
      };
    }
    if (group.conditions.every(isSimpleArtistCondition)) {
      return {
        kind: "artists",
        values: normalizeUniqueStrings(group.conditions.map((c) => c.value)),
      };
    }
    if (group.conditions.every(isSimpleTagCondition)) {
      return {
        kind: "tags",
        values: normalizeUniqueTags(group.conditions.map((c) => c.value)),
      };
    }
  }

  return null;
}

/**
 * Attempts to losslessly extract Simple Mode pill selections from a canonical `RuleGroup`.
 * Returns `{ ok: false, reason }` when the AST contains advanced predicates or combinators
 * that cannot be faithfully represented in Simple Mode without changing semantics.
 */
export function extractSimpleFiltersFromRuleGroup(
  ruleGroup: RuleGroup,
): SimpleFilterExtractionResult {
  if (ruleGroup.conditions.length === 0 && ruleGroup.groups.length === 0) {
    return { ok: true, filters: EMPTY_SIMPLE_FILTERS };
  }

  if (ruleGroup.combinator === "or") {
    const extracted = extractFromOrGroup(ruleGroup);
    if (!extracted) {
      return { ok: false, reason: "Uses custom OR rule logic." };
    }
    return {
      ok: true,
      filters: {
        preferenceMode: "all",
        decades: extracted.kind === "decades" ? extracted.values : [],
        genres: extracted.kind === "genres" ? extracted.values : [],
        artists: extracted.kind === "artists" ? extracted.values : [],
        tags: extracted.kind === "tags" ? extracted.values : [],
      },
    };
  }

  let preferenceMode: PreferenceFilterMode = "all";
  let sawPreference = false;
  let decades: readonly DecadeId[] = [];
  let genres: readonly string[] = [];
  let artists: readonly string[] = [];
  let tags: readonly string[] = [];

  const yearConditions: RuleCondition[] = [];

  for (const cond of ruleGroup.conditions) {
    if (cond.field === "preference") {
      if (sawPreference || cond.operator !== "equals" || cond.value !== "liked") {
        return { ok: false, reason: "Uses custom Preference rule." };
      }
      sawPreference = true;
      preferenceMode = "liked";
      continue;
    }

    if (cond.field === "year") {
      yearConditions.push(cond);
      continue;
    }

    if (isSimpleGenreCondition(cond)) {
      if (genres.length > 0) {
        return { ok: false, reason: "Combines multiple genres with AND." };
      }
      genres = normalizeUniqueStrings([cond.value]);
      continue;
    }

    if (isSimpleArtistCondition(cond)) {
      if (artists.length > 0) {
        return { ok: false, reason: "Combines multiple artists with AND." };
      }
      artists = normalizeUniqueStrings([cond.value]);
      continue;
    }

    if (isSimpleTagCondition(cond)) {
      if (tags.length > 0) {
        return { ok: false, reason: "Combines multiple tags with AND." };
      }
      tags = normalizeUniqueTags([cond.value]);
      continue;
    }

    return { ok: false, reason: `Uses advanced field "${cond.field}".` };
  }

  if (yearConditions.length > 0) {
    const matchedDecade = matchDecadeFromYearConditions(yearConditions);
    if (!matchedDecade) {
      return { ok: false, reason: "Uses custom year range rules." };
    }
    decades = [matchedDecade];
  }

  for (const childGroup of ruleGroup.groups) {
    const singleDecade = matchSingleDecadeGroup(childGroup);
    if (singleDecade) {
      if (decades.length > 0) {
        return { ok: false, reason: "Combines multiple decade groups with AND." };
      }
      decades = [singleDecade];
      continue;
    }

    const extracted = extractFromOrGroup(childGroup);
    if (!extracted) {
      return { ok: false, reason: "Uses custom nested rule groups." };
    }

    switch (extracted.kind) {
      case "decades":
        if (decades.length > 0) {
          return { ok: false, reason: "Has overlapping decade filters." };
        }
        decades = extracted.values;
        break;
      case "genres":
        if (genres.length > 0) {
          return { ok: false, reason: "Has overlapping genre filters." };
        }
        genres = extracted.values;
        break;
      case "artists":
        if (artists.length > 0) {
          return { ok: false, reason: "Has overlapping artist filters." };
        }
        artists = extracted.values;
        break;
      case "tags":
        if (tags.length > 0) {
          return { ok: false, reason: "Has overlapping tag filters." };
        }
        tags = extracted.values;
        break;
    }
  }

  return {
    ok: true,
    filters: {
      preferenceMode,
      decades: normalizeOrderedDecades(decades),
      genres,
      artists,
      tags,
    },
  };
}

/**
 * Filters library genres for the Simple Mode pill row:
 * hides the generic `"Music"` bucket whenever at least one real genre exists,
 * unless `"Music"` is currently selected so users can still deselect it.
 */
export function filterVisibleLibraryGenres(
  libraryGenres: readonly GenreSummary[],
  selectedGenres: readonly string[] = [],
): readonly GenreSummary[] {
  const seen = new Set<string>();
  const unique: GenreSummary[] = [];
  for (const entry of libraryGenres) {
    const trimmed = entry.genre.trim();
    const key = trimmed.toLowerCase();
    if (trimmed.length > 0 && !seen.has(key)) {
      seen.add(key);
      unique.push({ genre: trimmed, trackCount: entry.trackCount });
    }
  }

  const hasRealGenres = unique.some((entry) => entry.genre.toLowerCase() !== GENERIC_GENRE_KEY);
  if (!hasRealGenres) {
    return unique;
  }

  const selectedKeys = new Set(selectedGenres.map((item) => item.trim().toLowerCase()));
  return unique.filter(
    (entry) =>
      entry.genre.toLowerCase() !== GENERIC_GENRE_KEY || selectedKeys.has(GENERIC_GENRE_KEY),
  );
}

export function toggleDecadeInList(
  current: readonly DecadeId[],
  decadeId: DecadeId,
): readonly DecadeId[] {
  if (current.includes(decadeId)) {
    return current.filter((item) => item !== decadeId);
  }
  return normalizeOrderedDecades([...current, decadeId]);
}

export function toggleValueInList(current: readonly string[], value: string): readonly string[] {
  const key = value.trim().toLowerCase();
  if (key.length === 0) {
    return current;
  }
  const exists = current.some((item) => item.trim().toLowerCase() === key);
  if (exists) {
    return current.filter((item) => item.trim().toLowerCase() !== key);
  }
  return [...current, value.trim()];
}
