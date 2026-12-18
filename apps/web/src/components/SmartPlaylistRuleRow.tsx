import type { ArtistSummary, GenreSummary, Tag } from "@hum/domain";
import { X } from "lucide-react";
import {
  ADVANCED_RULE_FIELDS,
  BUILDER_FIELD_LABELS,
  type DecadeId,
  type DecadePreset,
  PRIMARY_RULE_FIELDS,
} from "../smart-playlist/presets";
import {
  type DraftRuleCondition,
  OPERATOR_LABELS,
  RULE_FIELD_LABELS,
  RuleConditionFieldSchema,
  createDefaultDraftCondition,
  getOperatorsForField,
  updateConditionOperator,
  updateConditionValue,
} from "../smart-playlist/rule-tree";
import {
  ArtistValuePicker,
  GenreValuePicker,
  PreferenceValuePicker,
  TagValuePicker,
  YearDecadeValuePicker,
} from "./SmartPlaylistValuePickers";

export interface SmartPlaylistRuleRowProps {
  readonly condition: DraftRuleCondition;
  readonly groupId: string;
  readonly activeDecade: DecadeId | null;
  readonly tags: readonly Tag[];
  readonly tagListId: string;
  readonly libraryGenres: readonly GenreSummary[];
  readonly libraryArtists: readonly ArtistSummary[];
  readonly onUpdate: (groupId: string, conditionId: string, next: DraftRuleCondition) => void;
  readonly onRemove: (groupId: string, conditionId: string) => void;
  readonly onApplyDecade: (groupId: string, conditionId: string, decade: DecadePreset) => void;
}

export function SmartPlaylistRuleRow({
  condition,
  groupId,
  activeDecade,
  tags,
  tagListId,
  libraryGenres,
  libraryArtists,
  onUpdate,
  onRemove,
  onApplyDecade,
}: SmartPlaylistRuleRowProps): React.JSX.Element {
  const operators = getOperatorsForField(condition.field);

  const renderValueControl = (): React.JSX.Element => {
    switch (condition.field) {
      case "preference":
        return (
          <PreferenceValuePicker
            operator={condition.operator}
            value={condition.value}
            onSelectPreset={(operator, value) =>
              onUpdate(groupId, condition.id, {
                ...condition,
                operator,
                value,
              })
            }
            onChangeValue={(value) =>
              onUpdate(groupId, condition.id, updateConditionValue(condition, value))
            }
          />
        );
      case "genre":
        return (
          <GenreValuePicker
            value={condition.value}
            libraryGenres={libraryGenres}
            onChange={(nextValue) =>
              onUpdate(groupId, condition.id, updateConditionValue(condition, nextValue))
            }
          />
        );
      case "artist":
        return (
          <ArtistValuePicker
            value={condition.value}
            artists={libraryArtists}
            onChange={(nextValue) =>
              onUpdate(groupId, condition.id, updateConditionValue(condition, nextValue))
            }
          />
        );
      case "tag":
        return (
          <TagValuePicker
            value={condition.value}
            tags={tags}
            tagListId={tagListId}
            onChange={(nextValue) =>
              onUpdate(groupId, condition.id, updateConditionValue(condition, nextValue))
            }
          />
        );
      case "year":
        return (
          <YearDecadeValuePicker
            value={condition.value}
            activeDecade={activeDecade}
            onChangeValue={(nextValue) =>
              onUpdate(groupId, condition.id, updateConditionValue(condition, nextValue))
            }
            onSelectDecade={(decade) => onApplyDecade(groupId, condition.id, decade)}
          />
        );
      case "playCount":
      case "durationSeconds":
        return (
          <input
            type="number"
            className="rule-control rule-value"
            aria-label={`${RULE_FIELD_LABELS[condition.field]} value`}
            min={0}
            step={condition.field === "durationSeconds" ? "any" : 1}
            value={condition.value}
            onChange={(event) =>
              onUpdate(groupId, condition.id, updateConditionValue(condition, event.target.value))
            }
          />
        );
      case "addedAt":
        return (
          <input
            type="date"
            className="rule-control rule-value"
            aria-label="Date Added value"
            value={condition.value}
            onChange={(event) =>
              onUpdate(groupId, condition.id, updateConditionValue(condition, event.target.value))
            }
          />
        );
      case "album":
      case "title":
        return (
          <input
            type="text"
            className="rule-control rule-value"
            aria-label={`${RULE_FIELD_LABELS[condition.field]} value`}
            placeholder={`Enter ${RULE_FIELD_LABELS[condition.field].toLowerCase()}…`}
            value={condition.value}
            onChange={(event) =>
              onUpdate(groupId, condition.id, updateConditionValue(condition, event.target.value))
            }
          />
        );
    }
  };

  return (
    <div className="rule-condition-row" data-condition-field={condition.field}>
      <select
        className="rule-control rule-field"
        aria-label="Condition field"
        value={condition.field}
        onChange={(event) => {
          const parsed = RuleConditionFieldSchema.safeParse(event.target.value);
          if (parsed.success) {
            onUpdate(groupId, condition.id, createDefaultDraftCondition(parsed.data, condition.id));
          }
        }}
      >
        {PRIMARY_RULE_FIELDS.map((field) => (
          <option key={field} value={field}>
            {BUILDER_FIELD_LABELS[field]}
          </option>
        ))}
        <optgroup label="Advanced">
          {ADVANCED_RULE_FIELDS.map((field) => (
            <option key={field} value={field}>
              {BUILDER_FIELD_LABELS[field]}
            </option>
          ))}
        </optgroup>
      </select>

      <select
        className="rule-control rule-operator"
        aria-label="Condition operator"
        value={condition.operator}
        onChange={(event) =>
          onUpdate(groupId, condition.id, updateConditionOperator(condition, event.target.value))
        }
      >
        {operators.map((op) => (
          <option key={op} value={op}>
            {OPERATOR_LABELS[op]}
          </option>
        ))}
      </select>

      {renderValueControl()}

      <button
        type="button"
        className="icon-btn rule-remove-btn"
        title="Remove condition"
        aria-label="Remove condition"
        onClick={() => onRemove(groupId, condition.id)}
      >
        <X size={14} />
      </button>
    </div>
  );
}
