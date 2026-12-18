import {
  type GenreSummary,
  MAX_CONDITIONS_PER_GROUP,
  MAX_GROUPS_PER_GROUP,
  MAX_RULE_GROUP_DEPTH,
  type RuleConditionField,
} from "@hum/domain";
import {
  type DraftRuleCondition,
  type DraftRuleGroup,
  type DraftSmartPlaylist,
  createDraftNodeId,
} from "./rule-tree.js";

export const PRIMARY_RULE_FIELDS: readonly RuleConditionField[] = [
  "preference",
  "artist",
  "genre",
  "tag",
  "year",
  "playCount",
];

export const ADVANCED_RULE_FIELDS: readonly RuleConditionField[] = [
  "title",
  "album",
  "durationSeconds",
  "addedAt",
];

export const BUILDER_FIELD_LABELS: Readonly<Record<RuleConditionField, string>> = {
  preference: "Preference",
  artist: "Artist",
  genre: "Genre",
  tag: "Tag",
  year: "Year / Decade",
  playCount: "Play Count",
  title: "Title",
  album: "Album",
  durationSeconds: "Duration",
  addedAt: "Date Added",
};

export const STANDARD_GENRES: readonly string[] = [
  "Pop",
  "Hip-Hop",
  "R&B",
  "Rock",
  "Alternative",
  "Indie",
  "Electronic",
  "Dance",
  "House",
  "Ambient",
  "Jazz",
  "Soul",
  "Funk",
  "Classical",
  "Country",
  "Folk",
  "Metal",
  "Punk",
  "Reggae",
  "Latin",
  "Soundtrack",
  "Lo-Fi",
];

export interface MergedGenreOptions {
  readonly library: readonly GenreSummary[];
  readonly standard: readonly string[];
}

export function mergeGenreOptions(
  libraryGenres: readonly GenreSummary[],
  standardGenres: readonly string[] = STANDARD_GENRES,
): MergedGenreOptions {
  const seen = new Set<string>();
  const library: GenreSummary[] = [];
  for (const entry of libraryGenres) {
    const key = entry.genre.trim().toLowerCase();
    if (key.length > 0 && !seen.has(key)) {
      seen.add(key);
      library.push(entry);
    }
  }

  const standard: string[] = [];
  for (const genre of standardGenres) {
    const key = genre.trim().toLowerCase();
    if (key.length > 0 && !seen.has(key)) {
      seen.add(key);
      standard.push(genre);
    }
  }

  return { library, standard };
}

export type DecadeId = "70s" | "80s" | "90s" | "2000s" | "2010s" | "2020s";

export interface DecadePreset {
  readonly id: DecadeId;
  readonly label: string;
  readonly startYear: number;
  readonly endYear: number;
}

export const DECADE_PRESETS: readonly DecadePreset[] = [
  { id: "70s", label: "70s", startYear: 1970, endYear: 1979 },
  { id: "80s", label: "80s", startYear: 1980, endYear: 1989 },
  { id: "90s", label: "90s", startYear: 1990, endYear: 1999 },
  { id: "2000s", label: "2000s", startYear: 2000, endYear: 2009 },
  { id: "2010s", label: "2010s", startYear: 2010, endYear: 2019 },
  { id: "2020s", label: "2020s", startYear: 2020, endYear: 2029 },
];

export function detectActiveDecadeInGroup(group: DraftRuleGroup): DecadeId | null {
  if (group.combinator !== "and") {
    return null;
  }
  for (const preset of DECADE_PRESETS) {
    const hasStart = group.conditions.some(
      (cond) =>
        cond.field === "year" &&
        cond.operator === "gte" &&
        cond.value.trim() === String(preset.startYear),
    );
    const hasEnd = group.conditions.some(
      (cond) =>
        cond.field === "year" &&
        cond.operator === "lte" &&
        cond.value.trim() === String(preset.endYear),
    );
    if (hasStart && hasEnd) {
      return preset.id;
    }
  }
  return null;
}

function isDecadeBoundCondition(cond: DraftRuleCondition): boolean {
  if (cond.field !== "year") {
    return false;
  }
  const trimmed = cond.value.trim();
  return DECADE_PRESETS.some(
    (preset) =>
      (cond.operator === "gte" && trimmed === String(preset.startYear)) ||
      (cond.operator === "lte" && trimmed === String(preset.endYear)),
  );
}

function mapGroupWithDepth(
  group: DraftRuleGroup,
  targetGroupId: string,
  transform: (target: DraftRuleGroup, depth: number) => DraftRuleGroup,
  depth = 1,
): DraftRuleGroup {
  if (group.id === targetGroupId) {
    return transform(group, depth);
  }
  let changed = false;
  const nextGroups = group.groups.map((child) => {
    const updated = mapGroupWithDepth(child, targetGroupId, transform, depth + 1);
    if (updated !== child) {
      changed = true;
    }
    return updated;
  });
  return changed ? { ...group, groups: nextGroups } : group;
}

export function applyDecadePresetToGroup(
  root: DraftRuleGroup,
  groupId: string,
  conditionId: string,
  decade: DecadePreset,
): DraftRuleGroup {
  return mapGroupWithDepth(root, groupId, (group, depth) => {
    const startCond: DraftRuleCondition = {
      id: conditionId,
      field: "year",
      operator: "gte",
      value: String(decade.startYear),
    };
    const endCond: DraftRuleCondition = {
      id: createDraftNodeId("cond"),
      field: "year",
      operator: "lte",
      value: String(decade.endYear),
    };

    if (group.combinator === "or") {
      if (depth < MAX_RULE_GROUP_DEPTH && group.groups.length < MAX_GROUPS_PER_GROUP) {
        const remainingConditions = group.conditions.filter((cond) => cond.id !== conditionId);
        const nestedDecadeGroup: DraftRuleGroup = {
          id: createDraftNodeId("grp"),
          combinator: "and",
          conditions: [startCond, endCond],
          groups: [],
        };
        return {
          ...group,
          conditions: remainingConditions,
          groups: [...group.groups, nestedDecadeGroup],
        };
      }
      return {
        ...group,
        conditions: group.conditions.map((cond) => (cond.id === conditionId ? startCond : cond)),
      };
    }

    const activeDecade = detectActiveDecadeInGroup(group);
    const nextConditions: DraftRuleCondition[] = [];
    let inserted = false;

    for (const cond of group.conditions) {
      if (cond.id === conditionId) {
        nextConditions.push(startCond);
        if (nextConditions.length < MAX_CONDITIONS_PER_GROUP) {
          nextConditions.push(endCond);
        }
        inserted = true;
        continue;
      }
      if (activeDecade !== null && isDecadeBoundCondition(cond)) {
        continue;
      }
      nextConditions.push(cond);
    }

    if (!inserted) {
      if (nextConditions.length < MAX_CONDITIONS_PER_GROUP) {
        nextConditions.push(startCond);
      }
      if (nextConditions.length < MAX_CONDITIONS_PER_GROUP) {
        nextConditions.push(endCond);
      }
    }

    return {
      ...group,
      conditions: nextConditions.slice(0, MAX_CONDITIONS_PER_GROUP),
    };
  });
}

export type StarterTemplateId =
  | "liked-tracks"
  | "decade-80s"
  | "decade-90s"
  | "decade-2000s"
  | "decade-2010s"
  | "decade-2020s"
  | "most-played"
  | "unheard-gems"
  | "artist-mix";

export interface StarterTemplateDefinition {
  readonly id: StarterTemplateId;
  readonly label: string;
  readonly description: string;
}

export const STARTER_TEMPLATES: readonly StarterTemplateDefinition[] = [
  {
    id: "liked-tracks",
    label: "Liked Songs",
    description: "All tracks you've liked",
  },
  {
    id: "decade-80s",
    label: "80s",
    description: "Released 1980–1989",
  },
  {
    id: "decade-90s",
    label: "90s",
    description: "Released 1990–1999",
  },
  {
    id: "decade-2000s",
    label: "2000s",
    description: "Released 2000–2009",
  },
  {
    id: "decade-2010s",
    label: "2010s",
    description: "Released 2010–2019",
  },
  {
    id: "decade-2020s",
    label: "2020s",
    description: "Released 2020–2029",
  },
  {
    id: "most-played",
    label: "Most Played",
    description: "Top replayed tracks",
  },
  {
    id: "unheard-gems",
    label: "Unheard Gems",
    description: "Never played yet",
  },
  {
    id: "artist-mix",
    label: "Artist Mix",
    description: "Focused on one artist",
  },
];

export interface StarterTemplateContext {
  readonly topArtist?: string | undefined;
}

export function createDraftFromTemplate(
  templateId: StarterTemplateId,
  context: StarterTemplateContext = {},
): DraftSmartPlaylist {
  switch (templateId) {
    case "liked-tracks":
      return {
        name: "Liked Songs",
        ruleGroup: {
          id: createDraftNodeId("grp"),
          combinator: "and",
          conditions: [
            {
              id: createDraftNodeId("cond"),
              field: "preference",
              operator: "equals",
              value: "liked",
            },
          ],
          groups: [],
        },
        sortOrder: { field: "addedAt", direction: "desc" },
        limitText: "",
      };
    case "most-played":
      return {
        name: "Most Played",
        ruleGroup: {
          id: createDraftNodeId("grp"),
          combinator: "and",
          conditions: [
            {
              id: createDraftNodeId("cond"),
              field: "playCount",
              operator: "gte",
              value: "1",
            },
          ],
          groups: [],
        },
        sortOrder: { field: "playCount", direction: "desc" },
        limitText: "50",
      };
    case "decade-80s":
      return {
        name: "80s Mix",
        ruleGroup: {
          id: createDraftNodeId("grp"),
          combinator: "and",
          conditions: [
            {
              id: createDraftNodeId("cond"),
              field: "year",
              operator: "gte",
              value: "1980",
            },
            {
              id: createDraftNodeId("cond"),
              field: "year",
              operator: "lte",
              value: "1989",
            },
          ],
          groups: [],
        },
        sortOrder: { field: "random", direction: "desc" },
        limitText: "",
      };
    case "decade-90s":
      return {
        name: "90s Mix",
        ruleGroup: {
          id: createDraftNodeId("grp"),
          combinator: "and",
          conditions: [
            {
              id: createDraftNodeId("cond"),
              field: "year",
              operator: "gte",
              value: "1990",
            },
            {
              id: createDraftNodeId("cond"),
              field: "year",
              operator: "lte",
              value: "1999",
            },
          ],
          groups: [],
        },
        sortOrder: { field: "random", direction: "desc" },
        limitText: "",
      };
    case "decade-2000s":
      return {
        name: "2000s Mix",
        ruleGroup: {
          id: createDraftNodeId("grp"),
          combinator: "and",
          conditions: [
            {
              id: createDraftNodeId("cond"),
              field: "year",
              operator: "gte",
              value: "2000",
            },
            {
              id: createDraftNodeId("cond"),
              field: "year",
              operator: "lte",
              value: "2009",
            },
          ],
          groups: [],
        },
        sortOrder: { field: "random", direction: "desc" },
        limitText: "",
      };
    case "decade-2010s":
      return {
        name: "2010s Mix",
        ruleGroup: {
          id: createDraftNodeId("grp"),
          combinator: "and",
          conditions: [
            {
              id: createDraftNodeId("cond"),
              field: "year",
              operator: "gte",
              value: "2010",
            },
            {
              id: createDraftNodeId("cond"),
              field: "year",
              operator: "lte",
              value: "2019",
            },
          ],
          groups: [],
        },
        sortOrder: { field: "random", direction: "desc" },
        limitText: "",
      };
    case "decade-2020s":
      return {
        name: "2020s Mix",
        ruleGroup: {
          id: createDraftNodeId("grp"),
          combinator: "and",
          conditions: [
            {
              id: createDraftNodeId("cond"),
              field: "year",
              operator: "gte",
              value: "2020",
            },
            {
              id: createDraftNodeId("cond"),
              field: "year",
              operator: "lte",
              value: "2029",
            },
          ],
          groups: [],
        },
        sortOrder: { field: "addedAt", direction: "desc" },
        limitText: "",
      };
    case "unheard-gems":
      return {
        name: "Unheard Gems",
        ruleGroup: {
          id: createDraftNodeId("grp"),
          combinator: "and",
          conditions: [
            {
              id: createDraftNodeId("cond"),
              field: "playCount",
              operator: "equals",
              value: "0",
            },
          ],
          groups: [],
        },
        sortOrder: { field: "random", direction: "desc" },
        limitText: "50",
      };
    case "artist-mix": {
      const artist = context.topArtist?.trim() ?? "";
      return {
        name: artist.length > 0 ? `${artist} Mix` : "Artist Mix",
        ruleGroup: {
          id: createDraftNodeId("grp"),
          combinator: "and",
          conditions: [
            {
              id: createDraftNodeId("cond"),
              field: "artist",
              operator: "contains",
              value: artist,
            },
          ],
          groups: [],
        },
        sortOrder: { field: "random", direction: "desc" },
        limitText: "",
      };
    }
  }
}
