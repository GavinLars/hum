import { MAX_RULE_GROUP_DEPTH, type RuleGroup, type SmartPlaylist } from "@hum/domain";
import { describe, expect, it } from "vitest";
import {
  RuleConditionFieldSchema,
  addConditionToGroup,
  addNestedGroupToGroup,
  compileDraftRuleGroup,
  compileDraftSmartPlaylist,
  createDefaultDraftCondition,
  createEmptyDraftSmartPlaylist,
  dateInputToIsoDateTime,
  draftFromSmartPlaylist,
  draftTargetsDisliked,
  getOperatorsForField,
  removeConditionFromGroup,
  removeNestedGroupFromGroup,
  summarizeRuleGroup,
  updateConditionInGroup,
  updateConditionOperator,
  updateConditionValue,
  updateGroupCombinator,
} from "./rule-tree.js";

describe("SmartPlaylist rule-tree helpers", () => {
  it("supports creating, nesting, editing, and compiling AND/OR RuleGroups", () => {
    let draft = createEmptyDraftSmartPlaylist();
    draft = { ...draft, name: "Late Night Focus", limitText: "50" };

    // Root starts with AND + preference=liked
    const rootId = draft.ruleGroup.id;
    let group = addNestedGroupToGroup(draft.ruleGroup, rootId, "or");
    expect(group.groups).toHaveLength(1);
    const childGroup = group.groups[0];
    expect(childGroup?.combinator).toBe("or");
    if (!childGroup) {
      throw new Error("Expected nested group");
    }

    // Replace default condition in child group with genre contains ambient, add tag includes night
    const firstChildCond = childGroup.conditions[0];
    if (!firstChildCond) {
      throw new Error("Expected default condition");
    }
    group = updateConditionInGroup(
      group,
      childGroup.id,
      firstChildCond.id,
      updateConditionValue(createDefaultDraftCondition("genre", firstChildCond.id), "ambient"),
    );
    group = addConditionToGroup(group, childGroup.id, "tag");
    const addedTagCond = group.groups[0]?.conditions[1];
    if (!addedTagCond) {
      throw new Error("Expected added tag condition");
    }
    group = updateConditionInGroup(
      group,
      childGroup.id,
      addedTagCond.id,
      updateConditionValue(addedTagCond, "Late-Night"),
    );

    const compiled = compileDraftSmartPlaylist({ ...draft, ruleGroup: group });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) {
      return;
    }
    expect(compiled.value.name).toBe("Late Night Focus");
    expect(compiled.value.limit).toBe(50);
    expect(compiled.value.ruleGroup).toEqual({
      combinator: "and",
      conditions: [{ field: "preference", operator: "equals", value: "liked" }],
      groups: [
        {
          combinator: "or",
          conditions: [
            { field: "genre", operator: "contains", value: "ambient" },
            { field: "tag", operator: "includes", value: "late-night" },
          ],
          groups: [],
        },
      ],
    });
    expect(draftTargetsDisliked(group)).toBe(false);
    expect(summarizeRuleGroup(compiled.value.ruleGroup)).toBe(
      "Preference is liked AND (Genre contains ambient OR Tag includes #late-night)",
    );
  });

  it("enforces MAX_RULE_GROUP_DEPTH when adding nested RuleGroups", () => {
    let root = createEmptyDraftSmartPlaylist().ruleGroup;
    let currentId = root.id;

    for (let depth = 1; depth < MAX_RULE_GROUP_DEPTH; depth += 1) {
      root = addNestedGroupToGroup(root, currentId);
      let cursor = root;
      for (let step = 0; step < depth; step += 1) {
        const nextChild = cursor.groups[0];
        if (!nextChild) {
          throw new Error(`Missing nested child at depth ${step + 1}`);
        }
        cursor = nextChild;
      }
      currentId = cursor.id;
    }

    // Attempting to nest beyond MAX_RULE_GROUP_DEPTH is a no-op.
    const attempted = addNestedGroupToGroup(root, currentId);
    expect(attempted).toBe(root);
    const compiled = compileDraftRuleGroup(root);
    expect(compiled.ok).toBe(true);
  });

  it("round-trips a persisted SmartPlaylist including Date Added, Play Count, and nested groups", () => {
    const persisted: SmartPlaylist = {
      id: "sp-1",
      name: "Heavy Rotation",
      ruleGroup: {
        combinator: "and",
        conditions: [
          { field: "playCount", operator: "gte", value: 5 },
          { field: "addedAt", operator: "on_or_after", value: "2026-01-15T00:00:00.000Z" },
        ],
        groups: [
          {
            combinator: "or",
            conditions: [
              { field: "artist", operator: "contains", value: "Kaito" },
              { field: "album", operator: "starts_with", value: "Nocturne" },
            ],
            groups: [],
          },
        ],
      },
      sortOrder: { field: "playCount", direction: "desc" },
      limit: 100,
      createdAt: "2026-01-20T00:00:00.000Z",
      updatedAt: "2026-01-20T00:00:00.000Z",
    };

    const draft = draftFromSmartPlaylist(persisted);
    const recompiled = compileDraftSmartPlaylist(draft);
    expect(recompiled.ok).toBe(true);
    if (!recompiled.ok) {
      return;
    }
    expect(recompiled.value).toEqual({
      name: persisted.name,
      ruleGroup: persisted.ruleGroup,
      sortOrder: persisted.sortOrder,
      limit: persisted.limit,
    });
  });

  it("detects explicit preference=disliked targeting and reports validation errors cleanly", () => {
    const dislikedGroup: RuleGroup = {
      combinator: "and",
      conditions: [{ field: "preference", operator: "equals", value: "disliked" }],
      groups: [],
    };
    const draft = draftFromSmartPlaylist({
      id: "sp-2",
      name: "Disliked Review",
      ruleGroup: dislikedGroup,
      sortOrder: { field: "addedAt", direction: "desc" },
      limit: null,
      createdAt: "2026-01-20T00:00:00.000Z",
      updatedAt: "2026-01-20T00:00:00.000Z",
    });
    expect(draftTargetsDisliked(draft.ruleGroup)).toBe(true);

    const invalid = compileDraftSmartPlaylist({
      ...draft,
      name: "   ",
      limitText: "0",
      ruleGroup: addConditionToGroup(draft.ruleGroup, draft.ruleGroup.id, "tag"),
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.errors.length).toBeGreaterThanOrEqual(3);
    }
  });

  it("validates calendar overflow dates and supports combinator/removal updates across all fields", () => {
    expect(dateInputToIsoDateTime("2026-02-31", "on_or_after")).toBeNull();
    expect(dateInputToIsoDateTime("2026-03-15", "after")).toBe("2026-03-15T23:59:59.999Z");
    expect(dateInputToIsoDateTime("2026-03-15", "before")).toBe("2026-03-15T00:00:00.000Z");

    for (const field of RuleConditionFieldSchema.options) {
      const operators = getOperatorsForField(field);
      expect(operators.length).toBeGreaterThan(0);
      const cond = createDefaultDraftCondition(field);
      const updated = updateConditionOperator(cond, operators[0] ?? "");
      expect(updated.operator).toBe(operators[0]);
    }

    let root = createEmptyDraftSmartPlaylist().ruleGroup;
    root = updateGroupCombinator(root, root.id, "or");
    expect(root.combinator).toBe("or");

    const condId = root.conditions[0]?.id ?? "";
    root = removeConditionFromGroup(root, root.id, condId);
    expect(root.conditions).toHaveLength(0);

    root = addNestedGroupToGroup(root, root.id, "and");
    const nestedId = root.groups[0]?.id ?? "";
    root = removeNestedGroupFromGroup(root, root.id, nestedId);
    expect(root.groups).toHaveLength(0);
  });

  it("exhaustively compiles and round-trips every canonical RuleConditionField", () => {
    const sampleValues: Readonly<
      Record<(typeof RuleConditionFieldSchema.options)[number], string>
    > = {
      preference: "liked",
      genre: "ambient",
      tag: "late-night",
      artist: "Boards of Canada",
      album: "Geogaddi",
      title: "Music Is Math",
      playCount: "7",
      addedAt: "2026-06-15",
      year: "2002",
      durationSeconds: "245.5",
    };

    for (const field of RuleConditionFieldSchema.options) {
      const operators = getOperatorsForField(field);
      expect(operators.length).toBeGreaterThan(0);

      for (const operator of operators) {
        const draftCondition = updateConditionValue(
          updateConditionOperator(createDefaultDraftCondition(field), operator),
          sampleValues[field],
        );
        const compiled = compileDraftRuleGroup({
          id: "grp-matrix",
          combinator: "and",
          conditions: [draftCondition],
          groups: [],
        });
        expect(compiled.ok, `expected ${field} ${operator} to compile`).toBe(true);
        if (!compiled.ok) {
          continue;
        }
        const roundTripped = compileDraftRuleGroup(
          draftFromSmartPlaylist({
            id: "sp-matrix",
            name: "Matrix",
            ruleGroup: compiled.ruleGroup,
            sortOrder: { field: "addedAt", direction: "desc" },
            limit: null,
            createdAt: "2026-06-15T00:00:00.000Z",
            updatedAt: "2026-06-15T00:00:00.000Z",
          }).ruleGroup,
        );
        expect(roundTripped).toEqual(compiled);
      }
    }
  });
});
