import {
  type ArtistSummary,
  type GenreSummary,
  MAX_CONDITIONS_PER_GROUP,
  MAX_GROUPS_PER_GROUP,
  MAX_RULE_GROUP_DEPTH,
  MAX_SMART_PLAYLIST_LIMIT,
  type SmartPlaylist,
  SortFieldSchema,
  type Tag,
  type Track,
} from "@hum/domain";
import { ArrowDownUp, FolderPlus, Layers, Play, Plus, Sparkles, Trash2, Zap } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { type CreateSmartPlaylistInput, type HumApiClient, defaultApiClient } from "../api/client";
import { useDebouncedValue } from "../hooks/use-debounced-value";
import {
  type DecadePreset,
  STARTER_TEMPLATES,
  type StarterTemplateId,
  applyDecadePresetToGroup,
  createDraftFromTemplate,
  detectActiveDecadeInGroup,
} from "../smart-playlist/presets";
import {
  type DraftRuleCondition,
  type DraftRuleGroup,
  type DraftSmartPlaylist,
  SMART_PLAYLIST_SORT_LABELS,
  addConditionToGroup,
  addNestedGroupToGroup,
  compileDraftRuleGroup,
  compileDraftSmartPlaylist,
  createEmptyDraftSmartPlaylist,
  draftFromSmartPlaylist,
  draftTargetsDisliked,
  parseLimitText,
  removeConditionFromGroup,
  removeNestedGroupFromGroup,
  updateConditionInGroup,
  updateGroupCombinator,
} from "../smart-playlist/rule-tree";
import { SmartPlaylistRuleRow } from "./SmartPlaylistRuleRow";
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

function RuleGroupCard({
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
}: RuleGroupCardProps): React.JSX.Element {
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
          <RuleGroupCard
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
  const [activeTemplateId, setActiveTemplateId] = useState<StarterTemplateId | null>(null);
  const [libraryGenres, setLibraryGenres] = useState<readonly GenreSummary[]>([]);
  const [libraryArtists, setLibraryArtists] = useState<readonly ArtistSummary[]>([]);
  const [previewState, setPreviewState] = useState<PreviewState>({ status: "idle" });
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const tagListId = "hum-smart-playlist-tags-datalist";

  useEffect(() => {
    setDraft(
      initialPlaylist ? draftFromSmartPlaylist(initialPlaylist) : createEmptyDraftSmartPlaylist(),
    );
    setActiveTemplateId(null);
    setSaveError(null);
  }, [initialPlaylist]);

  useEffect(() => {
    if (!isOnline) {
      return;
    }
    const controller = new AbortController();

    void Promise.allSettled([
      apiClient.listGenres(controller.signal),
      apiClient.listArtists(
        { sortBy: "trackCount", sortDirection: "desc", limit: 200 },
        controller.signal,
      ),
    ]).then(([genresResult, artistsResult]) => {
      if (controller.signal.aborted) {
        return;
      }
      if (genresResult.status === "fulfilled") {
        setLibraryGenres(genresResult.value);
      }
      if (artistsResult.status === "fulfilled") {
        setLibraryArtists(artistsResult.value.items);
      }
    });

    return () => {
      controller.abort();
    };
  }, [apiClient, isOnline]);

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

  const handleApplyTemplate = (templateId: StarterTemplateId): void => {
    const topArtist = libraryArtists[0]?.artist;
    setDraft(createDraftFromTemplate(templateId, { topArtist }));
    setActiveTemplateId(templateId);
    setSaveError(null);
  };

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
              Pick a starter template or build custom rules — evaluated live against your library.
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

      {!initialPlaylist ? (
        <div className="sp-templates-section" aria-label="Starter Templates">
          <div className="sp-templates-label">
            <Zap size={13} />
            <span>Starter Templates</span>
          </div>
          <div className="sp-templates-grid">
            {STARTER_TEMPLATES.map((template) => {
              const isActive = activeTemplateId === template.id;
              return (
                <button
                  key={template.id}
                  type="button"
                  className={`sp-template-card ${isActive ? "sp-template-card--active" : ""}`}
                  aria-pressed={isActive}
                  onClick={() => handleApplyTemplate(template.id)}
                >
                  <span className="sp-template-title">{template.label}</span>
                  <span className="sp-template-desc">{template.description}</span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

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
          tags={tags}
          tagListId={tagListId}
          libraryGenres={libraryGenres}
          libraryArtists={libraryArtists}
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
          onApplyDecade={(groupId, conditionId, decade) =>
            setDraft((prev) => ({
              ...prev,
              ruleGroup: applyDecadePresetToGroup(prev.ruleGroup, groupId, conditionId, decade),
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
