import { z } from "zod";
import { type Preference, PreferenceSchema, TagNameSchema } from "./entities.js";

const IsoDateTimeSchema = z.iso.datetime({ offset: true });
const NonEmptyStringSchema = z.string().trim().min(1);

export const MAX_RULE_GROUP_DEPTH = 5;
export const MAX_CONDITIONS_PER_GROUP = 50;
export const MAX_GROUPS_PER_GROUP = 20;
export const MAX_SMART_PLAYLIST_LIMIT = 10_000;

export const RuleCombinatorSchema = z.enum(["and", "or"]);
export type RuleCombinator = z.infer<typeof RuleCombinatorSchema>;

export const PreferenceOperatorSchema = z.enum(["equals", "not_equals"]);
export type PreferenceOperator = z.infer<typeof PreferenceOperatorSchema>;

export const GenreOperatorSchema = z.enum([
  "equals",
  "not_equals",
  "contains",
  "not_contains",
  "includes",
  "not_includes",
]);
export type GenreOperator = z.infer<typeof GenreOperatorSchema>;

export const TagOperatorSchema = z.enum(["includes", "not_includes", "equals", "not_equals"]);
export type TagOperator = z.infer<typeof TagOperatorSchema>;

export const TextOperatorSchema = z.enum([
  "equals",
  "not_equals",
  "contains",
  "not_contains",
  "starts_with",
  "ends_with",
]);
export type TextOperator = z.infer<typeof TextOperatorSchema>;

export const NumberOperatorSchema = z.enum(["equals", "not_equals", "gt", "gte", "lt", "lte"]);
export type NumberOperator = z.infer<typeof NumberOperatorSchema>;

export const DateOperatorSchema = z.enum(["before", "after", "on_or_before", "on_or_after"]);
export type DateOperator = z.infer<typeof DateOperatorSchema>;

const PreferenceConditionSchema = z.strictObject({
  field: z.literal("preference"),
  operator: PreferenceOperatorSchema,
  value: PreferenceSchema,
});

const GenreConditionSchema = z.strictObject({
  field: z.literal("genre"),
  operator: GenreOperatorSchema,
  value: NonEmptyStringSchema.max(100),
});

const TagConditionSchema = z.strictObject({
  field: z.literal("tag"),
  operator: TagOperatorSchema,
  value: TagNameSchema,
});

const ArtistConditionSchema = z.strictObject({
  field: z.literal("artist"),
  operator: TextOperatorSchema,
  value: NonEmptyStringSchema.max(500),
});

const AlbumConditionSchema = z.strictObject({
  field: z.literal("album"),
  operator: TextOperatorSchema,
  value: NonEmptyStringSchema.max(500),
});

const TitleConditionSchema = z.strictObject({
  field: z.literal("title"),
  operator: TextOperatorSchema,
  value: NonEmptyStringSchema.max(500),
});

const YearConditionSchema = z.strictObject({
  field: z.literal("year"),
  operator: NumberOperatorSchema,
  value: z.int().min(1000).max(9999),
});

const DurationSecondsConditionSchema = z.strictObject({
  field: z.literal("durationSeconds"),
  operator: NumberOperatorSchema,
  value: z.number().finite().nonnegative(),
});

const PlayCountConditionSchema = z.strictObject({
  field: z.literal("playCount"),
  operator: NumberOperatorSchema,
  value: z.int().nonnegative(),
});

const AddedAtConditionSchema = z.strictObject({
  field: z.literal("addedAt"),
  operator: DateOperatorSchema,
  value: IsoDateTimeSchema,
});

export const RuleConditionSchema = z.discriminatedUnion("field", [
  PreferenceConditionSchema,
  GenreConditionSchema,
  TagConditionSchema,
  ArtistConditionSchema,
  AlbumConditionSchema,
  TitleConditionSchema,
  YearConditionSchema,
  DurationSecondsConditionSchema,
  PlayCountConditionSchema,
  AddedAtConditionSchema,
]);

export type RuleCondition = z.infer<typeof RuleConditionSchema>;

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
]) satisfies z.ZodType<RuleCondition["field"]>;
export type RuleConditionField = z.infer<typeof RuleConditionFieldSchema>;

// Compile-time bidirectional exhaustiveness check: RuleCondition["field"] === RuleConditionField
type AssertTrue<T extends true> = T;
export type _AssertRuleConditionFieldExact = AssertTrue<
  [RuleCondition["field"]] extends [RuleConditionField]
    ? [RuleConditionField] extends [RuleCondition["field"]]
      ? true
      : never
    : never
>;

export interface RuleGroup {
  readonly combinator: RuleCombinator;
  readonly conditions: readonly RuleCondition[];
  readonly groups: readonly RuleGroup[];
}

function createRuleGroupSchema(depth: number): z.ZodType<RuleGroup> {
  const groupsSchema: z.ZodType<readonly RuleGroup[]> =
    depth >= MAX_RULE_GROUP_DEPTH
      ? z
          .array(z.unknown())
          .max(0, `RuleGroup nesting depth cannot exceed ${MAX_RULE_GROUP_DEPTH}`)
          .transform((): readonly RuleGroup[] => [])
      : z.array(createRuleGroupSchema(depth + 1)).max(MAX_GROUPS_PER_GROUP);

  return z.strictObject({
    combinator: RuleCombinatorSchema,
    conditions: z.array(RuleConditionSchema).max(MAX_CONDITIONS_PER_GROUP),
    groups: groupsSchema,
  });
}

export const RuleGroupSchema: z.ZodType<RuleGroup> = createRuleGroupSchema(1);

export const SortFieldSchema = z.enum(["addedAt", "playCount", "title", "artist", "random"]);
export type SortField = z.infer<typeof SortFieldSchema>;

export const SortDirectionSchema = z.enum(["asc", "desc"]);
export type SortDirection = z.infer<typeof SortDirectionSchema>;

export interface SortOrder {
  readonly field: SortField;
  readonly direction: SortDirection;
}

export const SortOrderSchema: z.ZodType<SortOrder> = z.strictObject({
  field: SortFieldSchema,
  direction: SortDirectionSchema,
});

export interface SmartPlaylist {
  readonly id: string;
  readonly name: string;
  readonly ruleGroup: RuleGroup;
  readonly sortOrder: SortOrder;
  readonly limit: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const SmartPlaylistSchema: z.ZodType<SmartPlaylist> = z.strictObject({
  id: NonEmptyStringSchema,
  name: NonEmptyStringSchema.max(200),
  ruleGroup: RuleGroupSchema,
  sortOrder: SortOrderSchema,
  limit: z.int().positive().max(MAX_SMART_PLAYLIST_LIMIT).nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});

function isDislikedTargetCondition(condition: RuleCondition): boolean {
  const target: Preference = "disliked";
  return (
    condition.field === "preference" &&
    condition.operator === "equals" &&
    condition.value === target
  );
}

/**
 * Returns true if any condition in the RuleGroup tree explicitly targets `preference = 'disliked'`.
 * Used by `@hum/playlist-engine` to decide whether to apply default `disliked` exclusion.
 */
export function ruleGroupTargetsDisliked(group: RuleGroup): boolean {
  if (group.conditions.some(isDislikedTargetCondition)) {
    return true;
  }
  return group.groups.some((child) => ruleGroupTargetsDisliked(child));
}
