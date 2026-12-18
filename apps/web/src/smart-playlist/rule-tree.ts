import {
  type DateOperator,
  DateOperatorSchema,
  type GenreOperator,
  GenreOperatorSchema,
  MAX_CONDITIONS_PER_GROUP,
  MAX_GROUPS_PER_GROUP,
  MAX_RULE_GROUP_DEPTH,
  MAX_SMART_PLAYLIST_LIMIT,
  type NumberOperator,
  NumberOperatorSchema,
  type Preference,
  type PreferenceOperator,
  PreferenceOperatorSchema,
  PreferenceSchema,
  type RuleCombinator,
  type RuleCondition,
  type RuleGroup,
  RuleGroupSchema,
  type SmartPlaylist,
  type SortField,
  type SortOrder,
  type TagOperator,
  TagOperatorSchema,
  type TextOperator,
  TextOperatorSchema,
  ruleGroupTargetsDisliked,
} from "@hum/domain";
import { z } from "zod";

export const RuleConditionFieldSchema = z.enum([
  "preference",
  "genre",
  "tag",
  "artist",
  "album",
  "title",
  "playCount",
  "addedAt",
  "year",
  "durationSeconds",
]);
export type RuleConditionField = z.infer<typeof RuleConditionFieldSchema>;

export const RULE_FIELD_LABELS: Readonly<Record<RuleConditionField, string>> = {
  preference: "Preference",
  genre: "Genre",
  tag: "Tag",
  artist: "Artist",
  album: "Album",
  title: "Title",
  playCount: "Play Count",
  addedAt: "Date Added",
  year: "Year",
  durationSeconds: "Duration (sec)",
};

export const SMART_PLAYLIST_SORT_LABELS: Readonly<Record<SortField, string>> = {
  addedAt: "Date Added",
  playCount: "Play Count",
  title: "Title",
  artist: "Artist",
  random: "Random Shuffle",
};

export type AnyRuleOperator =
  | PreferenceOperator
  | GenreOperator
  | TagOperator
  | TextOperator
  | NumberOperator
  | DateOperator;

export const OPERATOR_LABELS: Readonly<Record<AnyRuleOperator, string>> = {
  equals: "is",
  not_equals: "is not",
  contains: "contains",
  not_contains: "does not contain",
  starts_with: "starts with",
  ends_with: "ends with",
  includes: "includes",
  not_includes: "does not include",
  gt: "is greater than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  after: "is after",
  before: "is before",
  on_or_after: "is on or after",
  on_or_before: "is on or before",
};

export type DraftRuleCondition =
  | {
      readonly id: string;
      readonly field: "preference";
      readonly operator: PreferenceOperator;
      readonly value: Preference;
    }
  | {
      readonly id: string;
      readonly field: "genre";
      readonly operator: GenreOperator;
      readonly value: string;
    }
  | {
      readonly id: string;
      readonly field: "tag";
      readonly operator: TagOperator;
      readonly value: string;
    }
  | {
      readonly id: string;
      readonly field: "artist" | "album" | "title";
      readonly operator: TextOperator;
      readonly value: string;
    }
  | {
      readonly id: string;
      readonly field: "playCount" | "year" | "durationSeconds";
      readonly operator: NumberOperator;
      readonly value: string;
    }
  | {
      readonly id: string;
      readonly field: "addedAt";
      readonly operator: DateOperator;
      /** YYYY-MM-DD calendar date string edited in a date picker. */
      readonly value: string;
    };

export interface DraftRuleGroup {
  readonly id: string;
  readonly combinator: RuleCombinator;
  readonly conditions: readonly DraftRuleCondition[];
  readonly groups: readonly DraftRuleGroup[];
}

export interface DraftSmartPlaylist {
  readonly name: string;
  readonly ruleGroup: DraftRuleGroup;
  readonly sortOrder: SortOrder;
  /** Blank string means no limit (`null`). */
  readonly limitText: string;
}

export type CompiledRuleGroupResult =
  | { readonly ok: true; readonly ruleGroup: RuleGroup }
  | { readonly ok: false; readonly errors: readonly string[] };

export type CompiledSmartPlaylistResult =
  | {
      readonly ok: true;
      readonly value: {
        readonly name: string;
        readonly ruleGroup: RuleGroup;
        readonly sortOrder: SortOrder;
        readonly limit: number | null;
      };
    }
  | { readonly ok: false; readonly errors: readonly string[] };

let nextNodeCounter = 1;

export function createDraftNodeId(prefix = "node"): string {
  const id = `${prefix}-${nextNodeCounter}`;
  nextNodeCounter += 1;
  return id;
}

function getTodayDateString(): string {
  const now = new Date();
  const year = String(now.getUTCFullYear()).padStart(4, "0");
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  const day = String(now.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function isoDateTimeToDateInput(iso: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(iso.trim());
  if (match?.[1]) {
    return match[1];
  }
  return getTodayDateString();
}

export function dateInputToIsoDateTime(dateInput: string, operator: DateOperator): string | null {
  const trimmed = dateInput.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return null;
  }
  const timeSuffix =
    operator === "on_or_before" || operator === "after" ? "T23:59:59.999Z" : "T00:00:00.000Z";
  const candidate = `${trimmed}${timeSuffix}`;
  const parsed = Date.parse(candidate);
  if (Number.isNaN(parsed)) {
    return null;
  }
  // Ensure calendar overflow (like 2026-02-31) is rejected.
  const roundTripped = new Date(parsed).toISOString().slice(0, 10);
  if (roundTripped !== trimmed) {
    return null;
  }
  return candidate;
}

export function getOperatorsForField(field: RuleConditionField): readonly AnyRuleOperator[] {
  switch (field) {
    case "preference":
      return PreferenceOperatorSchema.options;
    case "genre":
      return GenreOperatorSchema.options;
    case "tag":
      return TagOperatorSchema.options;
    case "artist":
    case "album":
    case "title":
      return TextOperatorSchema.options;
    case "playCount":
    case "year":
    case "durationSeconds":
      return NumberOperatorSchema.options;
    case "addedAt":
      return DateOperatorSchema.options;
  }
}

export function createDefaultDraftCondition(
  field: RuleConditionField,
  id: string = createDraftNodeId("cond"),
): DraftRuleCondition {
  switch (field) {
    case "preference":
      return { id, field: "preference", operator: "equals", value: "liked" };
    case "genre":
      return { id, field: "genre", operator: "contains", value: "" };
    case "tag":
      return { id, field: "tag", operator: "includes", value: "" };
    case "artist":
      return { id, field: "artist", operator: "contains", value: "" };
    case "album":
      return { id, field: "album", operator: "contains", value: "" };
    case "title":
      return { id, field: "title", operator: "contains", value: "" };
    case "playCount":
      return { id, field: "playCount", operator: "gte", value: "1" };
    case "year":
      return { id, field: "year", operator: "gte", value: "2020" };
    case "durationSeconds":
      return { id, field: "durationSeconds", operator: "gte", value: "180" };
    case "addedAt":
      return { id, field: "addedAt", operator: "on_or_after", value: getTodayDateString() };
  }
}

export function createEmptyDraftGroup(
  combinator: RuleCombinator = "and",
  withDefaultCondition = true,
): DraftRuleGroup {
  return {
    id: createDraftNodeId("grp"),
    combinator,
    conditions: withDefaultCondition ? [createDefaultDraftCondition("preference")] : [],
    groups: [],
  };
}

export function createEmptyDraftSmartPlaylist(): DraftSmartPlaylist {
  return {
    name: "",
    ruleGroup: createEmptyDraftGroup("and", true),
    sortOrder: { field: "addedAt", direction: "desc" },
    limitText: "",
  };
}

export function draftConditionFromDomain(condition: RuleCondition): DraftRuleCondition {
  const id = createDraftNodeId("cond");
  switch (condition.field) {
    case "preference":
      return { id, field: "preference", operator: condition.operator, value: condition.value };
    case "genre":
      return { id, field: "genre", operator: condition.operator, value: condition.value };
    case "tag":
      return { id, field: "tag", operator: condition.operator, value: condition.value };
    case "artist":
    case "album":
    case "title":
      return { id, field: condition.field, operator: condition.operator, value: condition.value };
    case "playCount":
    case "year":
    case "durationSeconds":
      return {
        id,
        field: condition.field,
        operator: condition.operator,
        value: String(condition.value),
      };
    case "addedAt":
      return {
        id,
        field: "addedAt",
        operator: condition.operator,
        value: isoDateTimeToDateInput(condition.value),
      };
  }
}

export function draftGroupFromDomain(group: RuleGroup): DraftRuleGroup {
  return {
    id: createDraftNodeId("grp"),
    combinator: group.combinator,
    conditions: group.conditions.map(draftConditionFromDomain),
    groups: group.groups.map(draftGroupFromDomain),
  };
}

export function draftFromSmartPlaylist(playlist: SmartPlaylist): DraftSmartPlaylist {
  return {
    name: playlist.name,
    ruleGroup: draftGroupFromDomain(playlist.ruleGroup),
    sortOrder: playlist.sortOrder,
    limitText: playlist.limit === null ? "" : String(playlist.limit),
  };
}

function mapGroupById(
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
    const updated = mapGroupById(child, targetGroupId, transform, depth + 1);
    if (updated !== child) {
      changed = true;
    }
    return updated;
  });
  return changed ? { ...group, groups: nextGroups } : group;
}

export function updateGroupCombinator(
  root: DraftRuleGroup,
  groupId: string,
  combinator: RuleCombinator,
): DraftRuleGroup {
  return mapGroupById(root, groupId, (group) => ({ ...group, combinator }));
}

export function addConditionToGroup(
  root: DraftRuleGroup,
  groupId: string,
  field: RuleConditionField = "genre",
): DraftRuleGroup {
  return mapGroupById(root, groupId, (group) => {
    if (group.conditions.length >= MAX_CONDITIONS_PER_GROUP) {
      return group;
    }
    return {
      ...group,
      conditions: [...group.conditions, createDefaultDraftCondition(field)],
    };
  });
}

export function updateConditionInGroup(
  root: DraftRuleGroup,
  groupId: string,
  conditionId: string,
  nextCondition: DraftRuleCondition,
): DraftRuleGroup {
  return mapGroupById(root, groupId, (group) => ({
    ...group,
    conditions: group.conditions.map((cond) => (cond.id === conditionId ? nextCondition : cond)),
  }));
}

export function removeConditionFromGroup(
  root: DraftRuleGroup,
  groupId: string,
  conditionId: string,
): DraftRuleGroup {
  return mapGroupById(root, groupId, (group) => ({
    ...group,
    conditions: group.conditions.filter((cond) => cond.id !== conditionId),
  }));
}

export function addNestedGroupToGroup(
  root: DraftRuleGroup,
  parentGroupId: string,
  combinator?: RuleCombinator,
): DraftRuleGroup {
  return mapGroupById(root, parentGroupId, (group, depth) => {
    if (depth >= MAX_RULE_GROUP_DEPTH || group.groups.length >= MAX_GROUPS_PER_GROUP) {
      return group;
    }
    const childCombinator: RuleCombinator =
      combinator ?? (group.combinator === "and" ? "or" : "and");
    return {
      ...group,
      groups: [...group.groups, createEmptyDraftGroup(childCombinator, true)],
    };
  });
}

export function removeNestedGroupFromGroup(
  root: DraftRuleGroup,
  parentGroupId: string,
  childGroupId: string,
): DraftRuleGroup {
  return mapGroupById(root, parentGroupId, (group) => ({
    ...group,
    groups: group.groups.filter((child) => child.id !== childGroupId),
  }));
}

export function updateConditionOperator(
  condition: DraftRuleCondition,
  rawOperator: string,
): DraftRuleCondition {
  switch (condition.field) {
    case "preference": {
      const parsed = PreferenceOperatorSchema.safeParse(rawOperator);
      return parsed.success ? { ...condition, operator: parsed.data } : condition;
    }
    case "genre": {
      const parsed = GenreOperatorSchema.safeParse(rawOperator);
      return parsed.success ? { ...condition, operator: parsed.data } : condition;
    }
    case "tag": {
      const parsed = TagOperatorSchema.safeParse(rawOperator);
      return parsed.success ? { ...condition, operator: parsed.data } : condition;
    }
    case "artist":
    case "album":
    case "title": {
      const parsed = TextOperatorSchema.safeParse(rawOperator);
      return parsed.success ? { ...condition, operator: parsed.data } : condition;
    }
    case "playCount":
    case "year":
    case "durationSeconds": {
      const parsed = NumberOperatorSchema.safeParse(rawOperator);
      return parsed.success ? { ...condition, operator: parsed.data } : condition;
    }
    case "addedAt": {
      const parsed = DateOperatorSchema.safeParse(rawOperator);
      return parsed.success ? { ...condition, operator: parsed.data } : condition;
    }
  }
}

export function updateConditionValue(
  condition: DraftRuleCondition,
  rawValue: string,
): DraftRuleCondition {
  switch (condition.field) {
    case "preference": {
      const parsed = PreferenceSchema.safeParse(rawValue);
      return parsed.success ? { ...condition, value: parsed.data } : condition;
    }
    case "tag":
      return { ...condition, value: rawValue.toLowerCase() };
    case "genre":
    case "artist":
    case "album":
    case "title":
    case "playCount":
    case "year":
    case "durationSeconds":
    case "addedAt":
      return { ...condition, value: rawValue };
  }
}

function compileDraftCondition(
  condition: DraftRuleCondition,
  errors: string[],
): RuleCondition | null {
  switch (condition.field) {
    case "preference":
      return {
        field: "preference",
        operator: condition.operator,
        value: condition.value,
      };
    case "genre": {
      const trimmed = condition.value.trim();
      if (trimmed.length === 0) {
        errors.push("Genre condition requires a value.");
        return null;
      }
      return { field: "genre", operator: condition.operator, value: trimmed };
    }
    case "tag": {
      const normalized = condition.value.trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(normalized)) {
        errors.push("Tag condition must be lowercase alphanumeric (may include '-' or '_').");
        return null;
      }
      return { field: "tag", operator: condition.operator, value: normalized };
    }
    case "artist":
    case "album":
    case "title": {
      const trimmed = condition.value.trim();
      if (trimmed.length === 0) {
        errors.push(`${RULE_FIELD_LABELS[condition.field]} condition requires a value.`);
        return null;
      }
      return { field: condition.field, operator: condition.operator, value: trimmed };
    }
    case "playCount": {
      const trimmed = condition.value.trim();
      if (!/^\d+$/.test(trimmed)) {
        errors.push("Play Count condition must be a whole number (0 or greater).");
        return null;
      }
      return {
        field: "playCount",
        operator: condition.operator,
        value: Number.parseInt(trimmed, 10),
      };
    }
    case "year": {
      const trimmed = condition.value.trim();
      if (!/^\d{4}$/.test(trimmed)) {
        errors.push("Year condition must be a 4-digit year (1000–9999).");
        return null;
      }
      const num = Number.parseInt(trimmed, 10);
      if (num < 1000 || num > 9999) {
        errors.push("Year condition must be between 1000 and 9999.");
        return null;
      }
      return { field: "year", operator: condition.operator, value: num };
    }
    case "durationSeconds": {
      const trimmed = condition.value.trim();
      const num = Number(trimmed);
      if (trimmed.length === 0 || !Number.isFinite(num) || num < 0) {
        errors.push("Duration condition must be a non-negative number of seconds.");
        return null;
      }
      return { field: "durationSeconds", operator: condition.operator, value: num };
    }
    case "addedAt": {
      const iso = dateInputToIsoDateTime(condition.value, condition.operator);
      if (!iso) {
        errors.push("Date Added condition must be a valid calendar date.");
        return null;
      }
      return { field: "addedAt", operator: condition.operator, value: iso };
    }
  }
}

function compileGroupRecursive(group: DraftRuleGroup, errors: string[]): RuleGroup {
  const conditions: RuleCondition[] = [];
  for (const cond of group.conditions) {
    const compiled = compileDraftCondition(cond, errors);
    if (compiled) {
      conditions.push(compiled);
    }
  }
  const groups = group.groups.map((child) => compileGroupRecursive(child, errors));
  return {
    combinator: group.combinator,
    conditions,
    groups,
  };
}

export function compileDraftRuleGroup(draft: DraftRuleGroup): CompiledRuleGroupResult {
  const errors: string[] = [];
  const candidate = compileGroupRecursive(draft, errors);
  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const parsed = RuleGroupSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => issue.message),
    };
  }
  return { ok: true, ruleGroup: parsed.data };
}

export function parseLimitText(
  limitText: string,
):
  | { readonly ok: true; readonly limit: number | null }
  | { readonly ok: false; readonly error: string } {
  const trimmed = limitText.trim();
  if (trimmed.length === 0) {
    return { ok: true, limit: null };
  }
  if (!/^\d+$/.test(trimmed)) {
    return {
      ok: false,
      error: `Track limit must be an integer between 1 and ${MAX_SMART_PLAYLIST_LIMIT}.`,
    };
  }
  const value = Number.parseInt(trimmed, 10);
  if (value < 1 || value > MAX_SMART_PLAYLIST_LIMIT) {
    return { ok: false, error: `Track limit must be between 1 and ${MAX_SMART_PLAYLIST_LIMIT}.` };
  }
  return { ok: true, limit: value };
}

export function compileDraftSmartPlaylist(draft: DraftSmartPlaylist): CompiledSmartPlaylistResult {
  const errors: string[] = [];
  const trimmedName = draft.name.trim();
  if (trimmedName.length === 0) {
    errors.push("Smart Playlist name is required.");
  } else if (trimmedName.length > 200) {
    errors.push("Smart Playlist name must be 200 characters or fewer.");
  }

  const limitResult = parseLimitText(draft.limitText);
  if (!limitResult.ok) {
    errors.push(limitResult.error);
  }

  const groupResult = compileDraftRuleGroup(draft.ruleGroup);
  if (!groupResult.ok) {
    errors.push(...groupResult.errors);
  }

  if (errors.length > 0 || !groupResult.ok || !limitResult.ok) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      name: trimmedName,
      ruleGroup: groupResult.ruleGroup,
      sortOrder: draft.sortOrder,
      limit: limitResult.limit,
    },
  };
}

export function summarizeRuleGroup(group: RuleGroup): string {
  const parts: string[] = [];
  for (const cond of group.conditions) {
    const fieldLabel = RULE_FIELD_LABELS[cond.field];
    const opLabel = OPERATOR_LABELS[cond.operator];
    const valueLabel =
      cond.field === "addedAt"
        ? isoDateTimeToDateInput(cond.value)
        : cond.field === "tag"
          ? `#${cond.value}`
          : String(cond.value);
    parts.push(`${fieldLabel} ${opLabel} ${valueLabel}`);
  }
  for (const child of group.groups) {
    const childSummary = summarizeRuleGroup(child);
    if (childSummary.length > 0) {
      parts.push(`(${childSummary})`);
    }
  }
  if (parts.length === 0) {
    return "All non-disliked tracks";
  }
  const joiner = group.combinator === "and" ? " AND " : " OR ";
  return parts.join(joiner);
}

export function draftTargetsDisliked(draft: DraftRuleGroup): boolean {
  const compiled = compileDraftRuleGroup(draft);
  return compiled.ok ? ruleGroupTargetsDisliked(compiled.ruleGroup) : false;
}
