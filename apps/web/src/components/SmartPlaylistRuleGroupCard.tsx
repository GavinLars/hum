import {
  type ArtistSummary,
  type GenreSummary,
  MAX_CONDITIONS_PER_GROUP,
  MAX_GROUPS_PER_GROUP,
  MAX_RULE_GROUP_DEPTH,
  type Tag,
} from "@hum/domain";
import { FolderPlus, Plus, Trash2 } from "lucide-react";
import { useMemo } from "react";
import { type DecadePreset, detectActiveDecadeInGroup } from "../smart-playlist/presets";
import type { DraftRuleCondition, DraftRuleGroup } from "../smart-playlist/rule-tree";
import { SmartPlaylistRuleRow } from "./SmartPlaylistRuleRow";

export interface SmartPlaylistRuleGroupCardProps {
  readonly group: DraftRuleGroup;
  readonly depth: number;
  readonly isRoot: boolean;
  readonly tags: readonly Tag[];
  readonly tagListId: string;
  readonly libraryGenres: readonly GenreSummary[];
  readonly libraryArtists: readonly ArtistSummary[];
  readonly onChangeCombinator: (groupId: string, combinator: "and" | "or") => void;
  readonly onAddCondition: (groupId: string) => void;
  readonly onUpdateCondition: (
    groupId: string,
    conditionId: string,
    next: DraftRuleCondition,
  ) => void;
  readonly onRemoveCondition: (groupId: string, conditionId: string) => void;
  readonly onApplyDecade: (groupId: string, conditionId: string, decade: DecadePreset) => void;
  readonly onAddNestedGroup: (groupId: string) => void;
  readonly onRemoveNestedGroup: (parentGroupId: string, childGroupId: string) => void;
  readonly parentGroupId: string | null;
}

export function SmartPlaylistRuleGroupCard({
  group,
  depth,
  isRoot,
  tags,
  tagListId,
  libraryGenres,
  libraryArtists,
  parentGroupId,
  onChangeCombinator,
  onAddCondition,
  onUpdateCondition,
  onRemoveCondition,
  onApplyDecade,
  onAddNestedGroup,
  onRemoveNestedGroup,
}: SmartPlaylistRuleGroupCardProps): React.JSX.Element {
  const canNest = depth < MAX_RULE_GROUP_DEPTH && group.groups.length < MAX_GROUPS_PER_GROUP;
  const canAddCondition = group.conditions.length < MAX_CONDITIONS_PER_GROUP;
  const activeDecade = useMemo(() => detectActiveDecadeInGroup(group), [group]);

  return (
    <div
      className={`rule-group-card rule-group-card--depth-${Math.min(depth, 5)}`}
      data-rule-group-depth={depth}
    >
      <div className="rule-group-header">
        <fieldset className="rule-group-combinator" aria-label="Rule group combinator">
          <span className="rule-group-prefix">Match</span>
          <button
            type="button"
            className={`combinator-pill ${group.combinator === "and" ? "combinator-pill--active" : ""}`}
            aria-pressed={group.combinator === "and"}
            onClick={() => onChangeCombinator(group.id, "and")}
          >
            ALL (AND)
          </button>
          <button
            type="button"
            className={`combinator-pill ${group.combinator === "or" ? "combinator-pill--active" : ""}`}
            aria-pressed={group.combinator === "or"}
            onClick={() => onChangeCombinator(group.id, "or")}
          >
            ANY (OR)
          </button>
        </fieldset>

        <div className="rule-group-actions">
          <button
            type="button"
            className="btn-ghost btn-xs"
            disabled={!canAddCondition}
            onClick={() => onAddCondition(group.id)}
          >
            <Plus size={13} />
            <span>Condition</span>
          </button>
          <button
            type="button"
            className="btn-ghost btn-xs"
            disabled={!canNest}
            title={
              canNest
                ? "Add nested AND/OR RuleGroup"
                : `Maximum nesting depth (${MAX_RULE_GROUP_DEPTH}) reached`
            }
            onClick={() => onAddNestedGroup(group.id)}
          >
            <FolderPlus size={13} />
            <span>Group</span>
          </button>
          {!isRoot && parentGroupId ? (
            <button
              type="button"
              className="icon-btn rule-remove-btn"
              title="Remove nested group"
              aria-label="Remove nested group"
              onClick={() => onRemoveNestedGroup(parentGroupId, group.id)}
            >
              <Trash2 size={14} />
            </button>
          ) : null}
        </div>
      </div>

      <div className="rule-group-body">
        {group.conditions.length === 0 && group.groups.length === 0 ? (
          <div className="rule-group-empty">
            No conditions in this group — matches all non-disliked tracks.
          </div>
        ) : null}

        {group.conditions.map((condition) => (
          <SmartPlaylistRuleRow
            key={condition.id}
            condition={condition}
            groupId={group.id}
            activeDecade={activeDecade}
            tags={tags}
            tagListId={tagListId}
            libraryGenres={libraryGenres}
            libraryArtists={libraryArtists}
            onUpdate={onUpdateCondition}
            onRemove={onRemoveCondition}
            onApplyDecade={onApplyDecade}
          />
        ))}

        {group.groups.map((childGroup) => (
          <SmartPlaylistRuleGroupCard
            key={childGroup.id}
            group={childGroup}
            depth={depth + 1}
            isRoot={false}
            parentGroupId={group.id}
            tags={tags}
            tagListId={tagListId}
            libraryGenres={libraryGenres}
            libraryArtists={libraryArtists}
            onChangeCombinator={onChangeCombinator}
            onAddCondition={onAddCondition}
            onUpdateCondition={onUpdateCondition}
            onRemoveCondition={onRemoveCondition}
            onApplyDecade={onApplyDecade}
            onAddNestedGroup={onAddNestedGroup}
            onRemoveNestedGroup={onRemoveNestedGroup}
          />
        ))}
      </div>
    </div>
  );
}
