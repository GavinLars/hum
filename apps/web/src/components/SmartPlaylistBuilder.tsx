import {
  MAX_CONDITIONS_PER_GROUP,
  MAX_GROUPS_PER_GROUP,
  MAX_RULE_GROUP_DEPTH,
  MAX_SMART_PLAYLIST_LIMIT,
  PreferenceSchema,
  type SmartPlaylist,
  SortFieldSchema,
  type Tag,
  type Track,
} from "@hum/domain";
import { ArrowDownUp, FolderPlus, Layers, Play, Plus, Sparkles, Trash2, X } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { type CreateSmartPlaylistInput, type HumApiClient, defaultApiClient } from "../api/client";
import { useDebouncedValue } from "../hooks/use-debounced-value";
import {
  type DraftRuleCondition,
  type DraftRuleGroup,
  type DraftSmartPlaylist,
  OPERATOR_LABELS,
  RULE_FIELD_LABELS,
  RuleConditionFieldSchema,
  SMART_PLAYLIST_SORT_LABELS,
  addConditionToGroup,
  addNestedGroupToGroup,
  compileDraftRuleGroup,
  compileDraftSmartPlaylist,
  createDefaultDraftCondition,
  createEmptyDraftSmartPlaylist,
  draftFromSmartPlaylist,
  draftTargetsDisliked,
  getOperatorsForField,
  parseLimitText,
  removeConditionFromGroup,
  removeNestedGroupFromGroup,
  updateConditionInGroup,
  updateConditionOperator,
  updateConditionValue,
  updateGroupCombinator,
} from "../smart-playlist/rule-tree";
import { formatDuration } from "./format";

export interface SmartPlaylistBuilderProps {
  readonly initialPlaylist: SmartPlaylist | null;
  readonly tags: readonly Tag[];
  readonly apiClient?: HumApiClient | undefined;
  readonly isOnline: boolean;
  readonly onSave: (input: CreateSmartPlaylistInput, existingId: string | null) => Promise<void>;
  readonly onCancel: () => void;
  readonly onPlayPreviewTrack?: (track: Track, contextTracks: readonly Track[]) => void;
}

type PreviewState =
  | { readonly status: "idle" }
  | { readonly status: "loading"; readonly previousCount: number | null }
  | { readonly status: "ready"; readonly totalCount: number; readonly items: readonly Track[] }
  | { readonly status: "invalid"; readonly errors: readonly string[] }
  | { readonly status: "error"; readonly message: string };

interface RuleGroupCardProps {
  readonly group: DraftRuleGroup;
  readonly depth: number;
  readonly isRoot: boolean;
  readonly tagListId: string;
  readonly onChangeCombinator: (groupId: string, combinator: "and" | "or") => void;
  readonly onAddCondition: (groupId: string) => void;
  readonly onUpdateCondition: (
    groupId: string,
    conditionId: string,
    next: DraftRuleCondition,
  ) => void;
  readonly onRemoveCondition: (groupId: string, conditionId: string) => void;
  readonly onAddNestedGroup: (groupId: string) => void;
  readonly onRemoveNestedGroup: (parentGroupId: string, childGroupId: string) => void;
  readonly parentGroupId: string | null;
}

function RuleConditionRow({
  condition,
  groupId,
  tagListId,
  onUpdate,
  onRemove,
}: {
  readonly condition: DraftRuleCondition;
  readonly groupId: string;
  readonly tagListId: string;
  readonly onUpdate: (groupId: string, conditionId: string, next: DraftRuleCondition) => void;
  readonly onRemove: (groupId: string, conditionId: string) => void;
}): React.JSX.Element {
  const operators = getOperatorsForField(condition.field);

  const renderValueControl = (): React.JSX.Element => {
    switch (condition.field) {
      case "preference":
        return (
          <select
            className="rule-control rule-value"
            aria-label="Preference value"
            value={condition.value}
            onChange={(event) =>
              onUpdate(groupId, condition.id, updateConditionValue(condition, event.target.value))
            }
          >
            {PreferenceSchema.options.map((pref) => (
              <option key={pref} value={pref}>
                {pref}
              </option>
            ))}
          </select>
        );
      case "tag":
        return (
          <input
            type="text"
            className="rule-control rule-value"
            list={tagListId}
            aria-label="Tag value"
            placeholder="e.g. late-night"
            value={condition.value}
            onChange={(event) =>
              onUpdate(groupId, condition.id, updateConditionValue(condition, event.target.value))
            }
          />
        );
      case "playCount":
      case "year":
      case "durationSeconds":
        return (
          <input
            type="number"
            className="rule-control rule-value"
            aria-label={`${RULE_FIELD_LABELS[condition.field]} value`}
            min={condition.field === "year" ? 1000 : 0}
            max={condition.field === "year" ? 9999 : undefined}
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
      case "genre":
      case "artist":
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
        {RuleConditionFieldSchema.options.map((field) => (
          <option key={field} value={field}>
            {RULE_FIELD_LABELS[field]}
          </option>
        ))}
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

function RuleGroupCard({
  group,
  depth,
  isRoot,
  tagListId,
  parentGroupId,
  onChangeCombinator,
  onAddCondition,
  onUpdateCondition,
  onRemoveCondition,
  onAddNestedGroup,
  onRemoveNestedGroup,
}: RuleGroupCardProps): React.JSX.Element {
  const canNest = depth < MAX_RULE_GROUP_DEPTH && group.groups.length < MAX_GROUPS_PER_GROUP;
  const canAddCondition = group.conditions.length < MAX_CONDITIONS_PER_GROUP;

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
          <RuleConditionRow
            key={condition.id}
            condition={condition}
            groupId={group.id}
            tagListId={tagListId}
            onUpdate={onUpdateCondition}
            onRemove={onRemoveCondition}
          />
        ))}

        {group.groups.map((childGroup) => (
          <RuleGroupCard
            key={childGroup.id}
            group={childGroup}
            depth={depth + 1}
            isRoot={false}
            parentGroupId={group.id}
            tagListId={tagListId}
            onChangeCombinator={onChangeCombinator}
            onAddCondition={onAddCondition}
            onUpdateCondition={onUpdateCondition}
            onRemoveCondition={onRemoveCondition}
            onAddNestedGroup={onAddNestedGroup}
            onRemoveNestedGroup={onRemoveNestedGroup}
          />
        ))}
      </div>
    </div>
  );
}

export function SmartPlaylistBuilder({
  initialPlaylist,
  tags,
  apiClient = defaultApiClient,
  isOnline,
  onSave,
  onCancel,
  onPlayPreviewTrack,
}: SmartPlaylistBuilderProps): React.JSX.Element {
  const [draft, setDraft] = useState<DraftSmartPlaylist>(() =>
    initialPlaylist ? draftFromSmartPlaylist(initialPlaylist) : createEmptyDraftSmartPlaylist(),
  );
  const [previewState, setPreviewState] = useState<PreviewState>({ status: "idle" });
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const tagListId = "hum-smart-playlist-tags-datalist";

  useEffect(() => {
    setDraft(
      initialPlaylist ? draftFromSmartPlaylist(initialPlaylist) : createEmptyDraftSmartPlaylist(),
    );
    setSaveError(null);
  }, [initialPlaylist]);

  const compiledPreviewPayload = useMemo(() => {
    const groupResult = compileDraftRuleGroup(draft.ruleGroup);
    const limitResult = parseLimitText(draft.limitText);
    if (!groupResult.ok || !limitResult.ok) {
      const errors: string[] = [];
      if (!groupResult.ok) {
        errors.push(...groupResult.errors);
      }
      if (!limitResult.ok) {
        errors.push(limitResult.error);
      }
      return { ok: false as const, errors };
    }
    return {
      ok: true as const,
      payload: {
        ruleGroup: groupResult.ruleGroup,
        sortOrder: draft.sortOrder,
        limit: limitResult.limit,
      },
    };
  }, [draft.limitText, draft.ruleGroup, draft.sortOrder]);

  const debouncedPreview = useDebouncedValue(compiledPreviewPayload, 220);

  useEffect(() => {
    if (!debouncedPreview.ok) {
      setPreviewState({ status: "invalid", errors: debouncedPreview.errors });
      return;
    }

    if (!isOnline) {
      setPreviewState({
        status: "error",
        message: "Live preview requires a connection to the hum server.",
      });
      return;
    }

    const controller = new AbortController();
    setPreviewState((prev) => ({
      status: "loading",
      previousCount: prev.status === "ready" ? prev.totalCount : null,
    }));

    void apiClient
      .previewSmartPlaylist(debouncedPreview.payload, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setPreviewState({
            status: "ready",
            totalCount: res.totalCount,
            items: res.items,
          });
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setPreviewState({
            status: "error",
            message: err instanceof Error ? err.message : "Failed to preview Smart Playlist",
          });
        }
      });

    return () => {
      controller.abort();
    };
  }, [apiClient, debouncedPreview, isOnline]);

  const targetsDisliked = useMemo(() => draftTargetsDisliked(draft.ruleGroup), [draft.ruleGroup]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setSaveError(null);

    const compiled = compileDraftSmartPlaylist(draft);
    if (!compiled.ok) {
      setSaveError(compiled.errors[0] ?? "Please fix the invalid rules before saving.");
      return;
    }

    setIsSaving(true);
    try {
      await onSave(compiled.value, initialPlaylist?.id ?? null);
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : "Failed to save Smart Playlist");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <section className="sp-builder" aria-label="Smart Playlist Builder">
      <datalist id={tagListId}>
        {tags.map((tag) => (
          <option key={tag.id} value={tag.name} />
        ))}
      </datalist>

      <div className="sp-builder-header">
        <div className="sp-builder-title-wrap">
          <Sparkles size={18} className="sp-accent-icon" />
          <div>
            <h2>{initialPlaylist ? "Edit Smart Playlist" : "New Smart Playlist"}</h2>
            <p className="sp-builder-subtitle">
              Combine nested AND / OR RuleGroups — evaluated live against your SQLite library.
            </p>
          </div>
        </div>

        <div
          className="sp-preview-badge"
          aria-live="polite"
          data-testid="smart-playlist-preview-count"
        >
          {previewState.status === "ready" ? (
            <>
              <strong>{previewState.totalCount.toLocaleString()}</strong>
              <span>{previewState.totalCount === 1 ? "matching track" : "matching tracks"}</span>
            </>
          ) : previewState.status === "loading" ? (
            <span>
              {previewState.previousCount !== null
                ? `${previewState.previousCount.toLocaleString()} tracks · updating…`
                : "Counting matches…"}
            </span>
          ) : previewState.status === "invalid" ? (
            <span className="sp-preview-badge--warn">Complete rule values for preview</span>
          ) : previewState.status === "error" ? (
            <span className="sp-preview-badge--warn">Preview unavailable</span>
          ) : (
            <span>Ready</span>
          )}
        </div>
      </div>

      <form className="sp-builder-form" onSubmit={(event) => void handleSubmit(event)}>
        <div className="sp-meta-grid">
          <label className="field-label sp-name-field">
            <span>Smart Playlist Name</span>
            <input
              type="text"
              className="text-input"
              placeholder="e.g. Late Night Ambient"
              maxLength={200}
              required
              value={draft.name}
              onChange={(event) => setDraft((prev) => ({ ...prev, name: event.target.value }))}
            />
          </label>

          <div className="field-label">
            <span>Sort Order</span>
            <div className="sp-sort-controls">
              <select
                className="rule-control"
                aria-label="Smart Playlist sort field"
                value={draft.sortOrder.field}
                onChange={(event) => {
                  const parsed = SortFieldSchema.safeParse(event.target.value);
                  if (parsed.success) {
                    setDraft((prev) => ({
                      ...prev,
                      sortOrder: { ...prev.sortOrder, field: parsed.data },
                    }));
                  }
                }}
              >
                {SortFieldSchema.options.map((field) => (
                  <option key={field} value={field}>
                    {SMART_PLAYLIST_SORT_LABELS[field]}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="icon-btn sort-dir-btn"
                title={`Sort direction: ${draft.sortOrder.direction}`}
                aria-label={`Toggle Smart Playlist sort direction (currently ${draft.sortOrder.direction})`}
                disabled={draft.sortOrder.field === "random"}
                onClick={() =>
                  setDraft((prev) => ({
                    ...prev,
                    sortOrder: {
                      ...prev.sortOrder,
                      direction: prev.sortOrder.direction === "asc" ? "desc" : "asc",
                    },
                  }))
                }
              >
                <ArrowDownUp size={15} />
              </button>
            </div>
          </div>

          <label className="field-label">
            <span>Track Limit (optional)</span>
            <input
              type="number"
              className="text-input"
              placeholder="Unlimited"
              min={1}
              max={MAX_SMART_PLAYLIST_LIMIT}
              step={1}
              value={draft.limitText}
              onChange={(event) => setDraft((prev) => ({ ...prev, limitText: event.target.value }))}
            />
          </label>
        </div>

        <div className="sp-disliked-note">
          <Layers size={13} />
          <span>
            {targetsDisliked
              ? "Disliked tracks are included because a rule explicitly targets preference = disliked."
              : "Disliked tracks are excluded automatically unless a rule targets preference = disliked."}
          </span>
        </div>

        <RuleGroupCard
          group={draft.ruleGroup}
          depth={1}
          isRoot={true}
          parentGroupId={null}
          tagListId={tagListId}
          onChangeCombinator={(groupId, combinator) =>
            setDraft((prev) => ({
              ...prev,
              ruleGroup: updateGroupCombinator(prev.ruleGroup, groupId, combinator),
            }))
          }
          onAddCondition={(groupId) =>
            setDraft((prev) => ({
              ...prev,
              ruleGroup: addConditionToGroup(prev.ruleGroup, groupId, "genre"),
            }))
          }
          onUpdateCondition={(groupId, conditionId, next) =>
            setDraft((prev) => ({
              ...prev,
              ruleGroup: updateConditionInGroup(prev.ruleGroup, groupId, conditionId, next),
            }))
          }
          onRemoveCondition={(groupId, conditionId) =>
            setDraft((prev) => ({
              ...prev,
              ruleGroup: removeConditionFromGroup(prev.ruleGroup, groupId, conditionId),
            }))
          }
          onAddNestedGroup={(groupId) =>
            setDraft((prev) => ({
              ...prev,
              ruleGroup: addNestedGroupToGroup(prev.ruleGroup, groupId),
            }))
          }
          onRemoveNestedGroup={(parentGroupId, childGroupId) =>
            setDraft((prev) => ({
              ...prev,
              ruleGroup: removeNestedGroupFromGroup(prev.ruleGroup, parentGroupId, childGroupId),
            }))
          }
        />

        {previewState.status === "invalid" && previewState.errors.length > 0 ? (
          <output className="sp-validation-hint">{previewState.errors[0]}</output>
        ) : null}

        {previewState.status === "error" ? (
          <div className="sp-validation-hint" role="alert">
            {previewState.message}
          </div>
        ) : null}

        {previewState.status === "ready" && previewState.items.length > 0 ? (
          <div className="sp-preview-list">
            <div className="sp-preview-list-header">
              <span>Live Preview</span>
              <span className="sp-preview-list-sub">
                Showing {Math.min(previewState.items.length, 6)} of{" "}
                {previewState.totalCount.toLocaleString()}
              </span>
            </div>
            <ul className="sp-preview-items">
              {previewState.items.slice(0, 6).map((track) => (
                <li key={track.id} className="sp-preview-row">
                  {onPlayPreviewTrack ? (
                    <button
                      type="button"
                      className="icon-btn sp-preview-play"
                      aria-label={`Preview ${track.metadata.title}`}
                      onClick={() => onPlayPreviewTrack(track, previewState.items)}
                    >
                      <Play size={12} fill="currentColor" />
                    </button>
                  ) : null}
                  <span className="sp-preview-title">{track.metadata.title}</span>
                  <span className="sp-preview-artist">
                    {track.metadata.artist ?? "Unknown Artist"}
                  </span>
                  <span className="sp-preview-duration">
                    {formatDuration(track.durationSeconds)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {saveError ? (
          <div className="error-banner" role="alert">
            <span>{saveError}</span>
          </div>
        ) : null}

        <div className="sp-builder-footer">
          <button type="button" className="btn-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={isSaving || !isOnline}>
            {isSaving
              ? "Saving…"
              : initialPlaylist
                ? "Save Smart Playlist"
                : "Create Smart Playlist"}
          </button>
        </div>
      </form>
    </section>
  );
}
