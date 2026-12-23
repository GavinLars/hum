import {
  DEFAULT_PROFILE_ID,
  type DateOperator,
  type GenreOperator,
  MAX_SMART_PLAYLIST_LIMIT,
  type NumberOperator,
  type Preference,
  type PreferenceOperator,
  type RuleCombinator,
  type RuleCondition,
  type RuleGroup,
  RuleGroupSchema,
  type SortDirection,
  type SortField,
  type SortOrder,
  SortOrderSchema,
  type TagOperator,
  type TextOperator,
  type VibeId,
  VibeIdSchema,
  ruleGroupTargetsDisliked,
} from "@hum/domain";
import { z } from "zod";
import { PlaylistEngineError } from "./errors.js";
import { buildPlaylistTrackSelectSql } from "./track-row.js";

export type PlaylistQueryParam = string | number | Preference;

export interface CompiledPlaylistQuery {
  readonly sql: string;
  readonly params: readonly PlaylistQueryParam[];
}

export interface SmartPlaylistQuerySpec {
  readonly ruleGroup: RuleGroup;
  readonly sortOrder: SortOrder;
  readonly limit: number | null;
}

export interface CompileSmartPlaylistOptions {
  /** Include tracks marked missing = 1. Defaults to false. */
  readonly includeMissing?: boolean | undefined;
  /** Exclude unliked live recordings while always keeping `liked` live tracks. Defaults to false. */
  readonly hideLiveRecordings?: boolean | undefined;
  /** Exclude un-cleaned explicit tracks while keeping explicit tracks that have a CleanVariant. Defaults to false. */
  readonly familyMode?: boolean | undefined;
  /** Profile ID scoping Preference and PlayEvent counts. Defaults to `DEFAULT_PROFILE_ID`. */
  readonly profileId?: string | undefined;
  /** When evaluating a built-in Vibe, excludes Tracks where the user permanently suppressed that Vibe. */
  readonly vibeId?: VibeId | undefined;
}

const SmartPlaylistQuerySpecSchema: z.ZodType<SmartPlaylistQuerySpec> = z.strictObject({
  ruleGroup: RuleGroupSchema,
  sortOrder: SortOrderSchema,
  limit: z.int().positive().max(MAX_SMART_PLAYLIST_LIMIT).nullable(),
});

const CompileSmartPlaylistOptionsSchema: z.ZodType<CompileSmartPlaylistOptions> = z.strictObject({
  includeMissing: z.boolean().optional(),
  hideLiveRecordings: z.boolean().optional(),
  familyMode: z.boolean().optional(),
  profileId: z.string().trim().min(1).max(200).optional(),
  vibeId: VibeIdSchema.optional(),
});

const LIKE_ESCAPE_CHAR = "\\";

function assertNever(value: never): never {
  throw new PlaylistEngineError("VALIDATION_ERROR", `Unsupported AST value: ${String(value)}`);
}

function escapeLikePattern(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

function normalizeIsoTimestampToUtc(value: string): string {
  const parsedMs = Date.parse(value);
  if (!Number.isFinite(parsedMs)) {
    throw new PlaylistEngineError("VALIDATION_ERROR", `Invalid ISO timestamp: ${value}`);
  }
  return new Date(parsedMs).toISOString();
}

function compilePreferenceCondition(
  preferenceExpr: string,
  operator: PreferenceOperator,
  value: Preference,
  params: PlaylistQueryParam[],
): string {
  params.push(value);
  switch (operator) {
    case "equals":
      return `${preferenceExpr} = ?`;
    case "not_equals":
      return `${preferenceExpr} != ?`;
    default:
      return assertNever(operator);
  }
}

function compileGenreCondition(
  operator: GenreOperator,
  value: string,
  params: PlaylistQueryParam[],
): string {
  const normalized = value.trim().toLowerCase();
  switch (operator) {
    case "equals":
    case "includes":
      params.push(normalized);
      return "EXISTS (SELECT 1 FROM track_genres tg WHERE tg.track_id = t.id AND tg.genre_normalized = ?)";
    case "not_equals":
    case "not_includes":
      params.push(normalized);
      return "NOT EXISTS (SELECT 1 FROM track_genres tg WHERE tg.track_id = t.id AND tg.genre_normalized = ?)";
    case "contains":
      params.push(`%${escapeLikePattern(normalized)}%`);
      return `EXISTS (SELECT 1 FROM track_genres tg WHERE tg.track_id = t.id AND tg.genre_normalized LIKE ? ESCAPE '${LIKE_ESCAPE_CHAR}')`;
    case "not_contains":
      params.push(`%${escapeLikePattern(normalized)}%`);
      return `NOT EXISTS (SELECT 1 FROM track_genres tg WHERE tg.track_id = t.id AND tg.genre_normalized LIKE ? ESCAPE '${LIKE_ESCAPE_CHAR}')`;
    default:
      return assertNever(operator);
  }
}

function compileTagCondition(
  operator: TagOperator,
  value: string,
  params: PlaylistQueryParam[],
): string {
  params.push(value);
  switch (operator) {
    case "includes":
    case "equals":
      return "EXISTS (SELECT 1 FROM track_tags tt INNER JOIN tags tag ON tag.id = tt.tag_id WHERE tt.track_id = t.id AND tag.name = ?)";
    case "not_includes":
    case "not_equals":
      return "NOT EXISTS (SELECT 1 FROM track_tags tt INNER JOIN tags tag ON tag.id = tt.tag_id WHERE tt.track_id = t.id AND tag.name = ?)";
    default:
      return assertNever(operator);
  }
}

type TextColumnSql = "t.artist" | "t.album" | "t.title";

function compileTextCondition(
  column: TextColumnSql,
  nullable: boolean,
  operator: TextOperator,
  value: string,
  params: PlaylistQueryParam[],
): string {
  switch (operator) {
    case "equals":
      params.push(value);
      return `${column} COLLATE NOCASE = ?`;
    case "not_equals":
      params.push(value);
      return nullable
        ? `(${column} IS NULL OR ${column} COLLATE NOCASE != ?)`
        : `${column} COLLATE NOCASE != ?`;
    case "contains":
      params.push(`%${escapeLikePattern(value.toLowerCase())}%`);
      return `LOWER(${column}) LIKE ? ESCAPE '${LIKE_ESCAPE_CHAR}'`;
    case "not_contains":
      params.push(`%${escapeLikePattern(value.toLowerCase())}%`);
      return nullable
        ? `(${column} IS NULL OR LOWER(${column}) NOT LIKE ? ESCAPE '${LIKE_ESCAPE_CHAR}')`
        : `LOWER(${column}) NOT LIKE ? ESCAPE '${LIKE_ESCAPE_CHAR}'`;
    case "starts_with":
      params.push(`${escapeLikePattern(value.toLowerCase())}%`);
      return `LOWER(${column}) LIKE ? ESCAPE '${LIKE_ESCAPE_CHAR}'`;
    case "ends_with":
      params.push(`%${escapeLikePattern(value.toLowerCase())}`);
      return `LOWER(${column}) LIKE ? ESCAPE '${LIKE_ESCAPE_CHAR}'`;
    default:
      return assertNever(operator);
  }
}

type NumberColumnSql =
  | "t.year"
  | "t.duration_seconds"
  | "MAX(t.play_count, COALESCE(ppe.play_count, 0))"
  | "COALESCE(ppe.play_count, 0)";

function compileNumberCondition(
  column: NumberColumnSql,
  nullable: boolean,
  operator: NumberOperator,
  value: number,
  params: PlaylistQueryParam[],
): string {
  params.push(value);
  switch (operator) {
    case "equals":
      return `${column} = ?`;
    case "not_equals":
      return nullable ? `(${column} IS NULL OR ${column} != ?)` : `${column} != ?`;
    case "gt":
      return `${column} > ?`;
    case "gte":
      return `${column} >= ?`;
    case "lt":
      return `${column} < ?`;
    case "lte":
      return `${column} <= ?`;
    default:
      return assertNever(operator);
  }
}

function compileDateCondition(
  operator: DateOperator,
  value: string,
  params: PlaylistQueryParam[],
): string {
  params.push(normalizeIsoTimestampToUtc(value));
  switch (operator) {
    case "before":
      return "t.added_at < ?";
    case "after":
      return "t.added_at > ?";
    case "on_or_before":
      return "t.added_at <= ?";
    case "on_or_after":
      return "t.added_at >= ?";
    default:
      return assertNever(operator);
  }
}

function compileCondition(
  condition: RuleCondition,
  params: PlaylistQueryParam[],
  preferenceExpr: string,
  playCountExpr: Extract<
    NumberColumnSql,
    "MAX(t.play_count, COALESCE(ppe.play_count, 0))" | "COALESCE(ppe.play_count, 0)"
  >,
): string {
  switch (condition.field) {
    case "preference":
      return compilePreferenceCondition(
        preferenceExpr,
        condition.operator,
        condition.value,
        params,
      );
    case "genre":
      return compileGenreCondition(condition.operator, condition.value, params);
    case "tag":
      return compileTagCondition(condition.operator, condition.value, params);
    case "artist":
      return compileTextCondition("t.artist", true, condition.operator, condition.value, params);
    case "album":
      return compileTextCondition("t.album", true, condition.operator, condition.value, params);
    case "title":
      return compileTextCondition("t.title", false, condition.operator, condition.value, params);
    case "year":
      return compileNumberCondition("t.year", true, condition.operator, condition.value, params);
    case "durationSeconds":
      return compileNumberCondition(
        "t.duration_seconds",
        false,
        condition.operator,
        condition.value,
        params,
      );
    case "playCount":
      return compileNumberCondition(
        playCountExpr,
        false,
        condition.operator,
        condition.value,
        params,
      );
    case "addedAt":
      return compileDateCondition(condition.operator, condition.value, params);
    default:
      return assertNever(condition);
  }
}

function compileCombinatorSql(combinator: RuleCombinator): "AND" | "OR" {
  switch (combinator) {
    case "and":
      return "AND";
    case "or":
      return "OR";
    default:
      return assertNever(combinator);
  }
}

function compileRuleGroup(
  group: RuleGroup,
  params: PlaylistQueryParam[],
  preferenceExpr: string,
  playCountExpr: Extract<
    NumberColumnSql,
    "MAX(t.play_count, COALESCE(ppe.play_count, 0))" | "COALESCE(ppe.play_count, 0)"
  >,
): string | null {
  const clauses: string[] = [];

  for (const condition of group.conditions) {
    clauses.push(compileCondition(condition, params, preferenceExpr, playCountExpr));
  }

  for (const childGroup of group.groups) {
    const childClause = compileRuleGroup(childGroup, params, preferenceExpr, playCountExpr);
    if (childClause !== null) {
      clauses.push(childClause);
    }
  }

  if (clauses.length === 0) {
    return null;
  }

  if (clauses.length === 1) {
    const [onlyClause] = clauses;
    return onlyClause ?? null;
  }

  const sqlCombinator = compileCombinatorSql(group.combinator);
  return `(${clauses.join(` ${sqlCombinator} `)})`;
}

function compileSortDirectionSql(direction: SortDirection): "ASC" | "DESC" {
  switch (direction) {
    case "asc":
      return "ASC";
    case "desc":
      return "DESC";
    default:
      return assertNever(direction);
  }
}

function compileOrderBySql(
  field: SortField,
  direction: SortDirection,
  playCountExpr: string,
): string {
  const dir = compileSortDirectionSql(direction);
  switch (field) {
    case "addedAt":
      return `t.added_at ${dir}, t.id ${dir}`;
    case "playCount":
      return `${playCountExpr} ${dir}, t.id ${dir}`;
    case "title":
      return `t.title COLLATE NOCASE ${dir}, t.id ${dir}`;
    case "artist":
      return `(t.artist IS NULL) ASC, t.artist COLLATE NOCASE ${dir}, t.id ${dir}`;
    case "random":
      return "RANDOM()";
    default:
      return assertNever(field);
  }
}

function parseQuerySpec(input: SmartPlaylistQuerySpec): SmartPlaylistQuerySpec {
  if (input === null || typeof input !== "object") {
    throw new PlaylistEngineError("VALIDATION_ERROR", "SmartPlaylist query spec must be an object");
  }
  const candidate = {
    ruleGroup: input.ruleGroup,
    sortOrder: input.sortOrder,
    limit: input.limit,
  };
  const parsed = SmartPlaylistQuerySpecSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new PlaylistEngineError(
      "VALIDATION_ERROR",
      `Invalid SmartPlaylist query spec: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    );
  }
  return parsed.data;
}

function parseCompileOptions(
  options: CompileSmartPlaylistOptions | undefined,
): CompileSmartPlaylistOptions {
  if (options === undefined) {
    return {};
  }
  const parsed = CompileSmartPlaylistOptionsSchema.safeParse(options);
  if (!parsed.success) {
    throw new PlaylistEngineError(
      "VALIDATION_ERROR",
      `Invalid compile options: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    );
  }
  return parsed.data;
}

/**
 * Compiles a validated SmartPlaylist (RuleGroup + SortOrder + limit) into a strictly
 * parameterized SQLite SELECT query with zero raw value interpolation.
 */
export function compileSmartPlaylistQuery(
  spec: SmartPlaylistQuerySpec,
  options?: CompileSmartPlaylistOptions,
): CompiledPlaylistQuery {
  const validatedSpec = parseQuerySpec(spec);
  const validatedOptions = parseCompileOptions(options);
  const profileId = validatedOptions.profileId ?? DEFAULT_PROFILE_ID;
  const parts = buildPlaylistTrackSelectSql(profileId);
  const playCountColumn: Extract<
    NumberColumnSql,
    "MAX(t.play_count, COALESCE(ppe.play_count, 0))" | "COALESCE(ppe.play_count, 0)"
  > =
    profileId === DEFAULT_PROFILE_ID
      ? "MAX(t.play_count, COALESCE(ppe.play_count, 0))"
      : "COALESCE(ppe.play_count, 0)";

  const params: PlaylistQueryParam[] = [...parts.joinParams];
  const whereClauses: string[] = [];

  if (validatedOptions.includeMissing !== true) {
    whereClauses.push("t.missing = ?");
    params.push(0);
  }

  if (!ruleGroupTargetsDisliked(validatedSpec.ruleGroup)) {
    whereClauses.push(`${parts.preferenceExpr} != ?`);
    params.push("disliked");
  }

  if (validatedOptions.hideLiveRecordings === true) {
    whereClauses.push(
      `(hum_is_live_recording(t.title, t.album) = ? OR ${parts.preferenceExpr} = ?)`,
    );
    params.push(0, "liked");
  }

  if (validatedOptions.familyMode === true) {
    whereClauses.push(
      "(t.content_rating != ? OR EXISTS (SELECT 1 FROM clean_variants cv WHERE cv.track_id = t.id AND (cv.kind = 'generated_audio' OR EXISTS (SELECT 1 FROM tracks lt WHERE lt.id = cv.linked_track_id AND lt.missing = 0 AND lt.content_rating != ?))))",
    );
    params.push("explicit", "explicit");
  }

  if (validatedOptions.vibeId !== undefined) {
    whereClauses.push(
      "NOT EXISTS (SELECT 1 FROM track_vibe_overrides tvo WHERE tvo.track_id = t.id AND tvo.vibe_slug = ? AND tvo.state = 'suppressed')",
    );
    params.push(validatedOptions.vibeId);
  }

  const ruleGroupClause = compileRuleGroup(
    validatedSpec.ruleGroup,
    params,
    parts.preferenceExpr,
    playCountColumn,
  );
  if (ruleGroupClause !== null) {
    whereClauses.push(ruleGroupClause);
  }

  const whereSql = whereClauses.length > 0 ? ` WHERE ${whereClauses.join(" AND ")}` : "";
  const orderBySql = compileOrderBySql(
    validatedSpec.sortOrder.field,
    validatedSpec.sortOrder.direction,
    playCountColumn,
  );

  let limitSql = "";
  if (validatedSpec.limit !== null) {
    limitSql = " LIMIT ?";
    params.push(validatedSpec.limit);
  }

  const sql = `SELECT ${parts.selectColumnsSql} FROM tracks t ${parts.joinsSql}${whereSql} ORDER BY ${orderBySql}${limitSql}`;

  return {
    sql,
    params,
  };
}
