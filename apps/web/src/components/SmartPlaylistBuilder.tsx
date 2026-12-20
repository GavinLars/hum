import {
  type ArtistSummary,
  type GenreSummary,
  MAX_SMART_PLAYLIST_LIMIT,
  type SmartPlaylist,
  SortFieldSchema,
  type Tag,
  type Track,
} from "@hum/domain";
import {
  ArrowDownUp,
  ChevronDown,
  ChevronUp,
  Layers,
  Play,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { type CreateSmartPlaylistInput, type HumApiClient, defaultApiClient } from "../api/client";
import { useDebouncedValue } from "../hooks/use-debounced-value";
import {
  type StarterTemplateId,
  applyDecadePresetToGroup,
  createDraftFromTemplate,
} from "../smart-playlist/presets";
import {
  type DraftSmartPlaylist,
  SMART_PLAYLIST_SORT_LABELS,
  addConditionToGroup,
  addNestedGroupToGroup,
  compileDraftRuleGroup,
  compileDraftSmartPlaylist,
  createEmptyDraftGroup,
  draftFromSmartPlaylist,
  draftGroupFromDomain,
  draftTargetsDisliked,
  parseLimitText,
  removeConditionFromGroup,
  removeNestedGroupFromGroup,
  updateConditionInGroup,
  updateGroupCombinator,
} from "../smart-playlist/rule-tree";
import {
  EMPTY_SIMPLE_FILTERS,
  type SimplePlaylistFilters,
  compileSimpleFiltersToRuleGroup,
  extractSimpleFiltersFromRuleGroup,
} from "../smart-playlist/simple-filters";
import { SmartPlaylistRuleGroupCard } from "./SmartPlaylistRuleGroupCard";
import { SmartPlaylistSimplePanel } from "./SmartPlaylistSimplePanel";
import { formatDuration } from "./format";

export interface SmartPlaylistBuilderProps {
  readonly initialPlaylist: SmartPlaylist | null;
  readonly seedDraft?: CreateSmartPlaylistInput | null | undefined;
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

interface InitialBuilderState {
  readonly draft: DraftSmartPlaylist;
  readonly isAdvancedMode: boolean;
}

function createBlankSimpleDraft(): DraftSmartPlaylist {
  return {
    name: "",
    ruleGroup: createEmptyDraftGroup("and", false),
    sortOrder: { field: "addedAt", direction: "desc" },
    limitText: "",
  };
}

function createInitialBuilderState(
  initialPlaylist: SmartPlaylist | null,
  seedDraft: CreateSmartPlaylistInput | null | undefined,
): InitialBuilderState {
  if (initialPlaylist) {
    const extraction = extractSimpleFiltersFromRuleGroup(initialPlaylist.ruleGroup);
    return {
      draft: draftFromSmartPlaylist(initialPlaylist),
      isAdvancedMode: !extraction.ok,
    };
  }
  if (seedDraft) {
    const extraction = extractSimpleFiltersFromRuleGroup(seedDraft.ruleGroup);
    return {
      draft: {
        name: seedDraft.name,
        ruleGroup: draftGroupFromDomain(seedDraft.ruleGroup),
        sortOrder: seedDraft.sortOrder,
        limitText: seedDraft.limit !== null ? String(seedDraft.limit) : "",
      },
      isAdvancedMode: !extraction.ok,
    };
  }
  return {
    draft: createBlankSimpleDraft(),
    isAdvancedMode: false,
  };
}

export function SmartPlaylistBuilder({
  initialPlaylist,
  seedDraft,
  tags,
  apiClient = defaultApiClient,
  isOnline,
  onSave,
  onCancel,
  onPlayPreviewTrack,
}: SmartPlaylistBuilderProps): React.JSX.Element {
  const [initialState] = useState<InitialBuilderState>(() =>
    createInitialBuilderState(initialPlaylist, seedDraft),
  );
  const [draft, setDraft] = useState<DraftSmartPlaylist>(initialState.draft);
  const [isAdvancedMode, setIsAdvancedMode] = useState<boolean>(initialState.isAdvancedMode);
  const [activeTemplateId, setActiveTemplateId] = useState<StarterTemplateId | null>(null);
  const [libraryGenres, setLibraryGenres] = useState<readonly GenreSummary[]>([]);
  const [libraryArtists, setLibraryArtists] = useState<readonly ArtistSummary[]>([]);
  const [previewState, setPreviewState] = useState<PreviewState>({ status: "idle" });
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const formId = "hum-smart-playlist-builder-form";
  const tagListId = "hum-smart-playlist-tags-datalist";

  useEffect(() => {
    const nextState = createInitialBuilderState(initialPlaylist, seedDraft);
    setDraft(nextState.draft);
    setIsAdvancedMode(nextState.isAdvancedMode);
    setActiveTemplateId(null);
    setSaveError(null);
  }, [initialPlaylist, seedDraft]);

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

  const simpleExtraction = useMemo(() => {
    const compiled = compileDraftRuleGroup(draft.ruleGroup);
    if (!compiled.ok) {
      return { ok: false as const, reason: "Current advanced rules are incomplete." };
    }
    return extractSimpleFiltersFromRuleGroup(compiled.ruleGroup);
  }, [draft.ruleGroup]);

  const simpleFilters: SimplePlaylistFilters = simpleExtraction.ok
    ? simpleExtraction.filters
    : EMPTY_SIMPLE_FILTERS;

  const debouncedPreview = useDebouncedValue(compiledPreviewPayload, 180);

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

  const handleChangeSimpleFilters = (nextFilters: SimplePlaylistFilters): void => {
    const compiledGroup = compileSimpleFiltersToRuleGroup(nextFilters);
    setDraft((prev) => ({
      ...prev,
      ruleGroup: draftGroupFromDomain(compiledGroup),
    }));
    setActiveTemplateId(null);
    setSaveError(null);
  };

  const handleApplyTemplate = (templateId: StarterTemplateId): void => {
    const topArtist = libraryArtists[0]?.artist;
    const templateDraft = createDraftFromTemplate(templateId, { topArtist });
    setDraft(templateDraft);
    setActiveTemplateId(templateId);
    setSaveError(null);

    const compiled = compileDraftRuleGroup(templateDraft.ruleGroup);
    if (compiled.ok) {
      const extracted = extractSimpleFiltersFromRuleGroup(compiled.ruleGroup);
      setIsAdvancedMode(!extracted.ok);
    }
  };

  const handleToggleAdvancedMode = (): void => {
    if (!isAdvancedMode) {
      setIsAdvancedMode(true);
      return;
    }
    if (simpleExtraction.ok) {
      setIsAdvancedMode(false);
    }
  };

  const handleResetToSimpleMode = (): void => {
    setDraft((prev) => ({
      ...prev,
      ruleGroup: createEmptyDraftGroup("and", false),
    }));
    setActiveTemplateId(null);
    setIsAdvancedMode(false);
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

  const saveLabel = isSaving ? "Saving…" : initialPlaylist ? "Save" : "Create";
  const saveDisabled = isSaving || !isOnline;

  const renderCountText = (): React.JSX.Element => {
    if (previewState.status === "ready") {
      return (
        <>
          <strong>{previewState.totalCount.toLocaleString()}</strong>
          <span>{previewState.totalCount === 1 ? "track" : "tracks"}</span>
        </>
      );
    }
    if (previewState.status === "loading") {
      return (
        <span>
          {previewState.previousCount !== null
            ? `${previewState.previousCount.toLocaleString()} · updating…`
            : "Counting…"}
        </span>
      );
    }
    if (previewState.status === "invalid") {
      return <span className="sp-preview-badge--warn">Incomplete rules</span>;
    }
    if (previewState.status === "error") {
      return <span className="sp-preview-badge--warn">Preview offline</span>;
    }
    return <span>Ready</span>;
  };

  return (
    <section className="sp-builder" aria-label="Smart Playlist Builder">
      <datalist id={tagListId}>
        {tags.map((tag) => (
          <option key={tag.id} value={tag.name} />
        ))}
      </datalist>

      <div className="sp-builder-sticky-bar">
        <button
          type="button"
          className="btn-ghost sp-sticky-action sp-sticky-cancel"
          onClick={onCancel}
        >
          Cancel
        </button>

        <div className="sp-sticky-center">
          <div className="sp-builder-title-wrap">
            <Sparkles size={17} className="sp-accent-icon" aria-hidden="true" />
            <h2>{initialPlaylist ? "Edit Smart Playlist" : "New Smart Playlist"}</h2>
          </div>
          <div
            className="sp-preview-badge"
            aria-live="polite"
            data-testid="smart-playlist-preview-count"
          >
            {renderCountText()}
          </div>
        </div>

        <button
          type="submit"
          form={formId}
          className="btn-primary sp-sticky-action sp-sticky-save"
          disabled={saveDisabled}
        >
          {saveLabel}
        </button>
      </div>

      <form id={formId} className="sp-builder-form" onSubmit={(event) => void handleSubmit(event)}>
        <label className="field-label sp-name-field">
          <span>Playlist Name</span>
          <input
            type="text"
            className="text-input sp-name-input"
            placeholder="e.g. 90s Hip-Hop Favorites"
            maxLength={200}
            required
            value={draft.name}
            onChange={(event) => setDraft((prev) => ({ ...prev, name: event.target.value }))}
          />
        </label>

        {!isAdvancedMode ? (
          <SmartPlaylistSimplePanel
            isEditing={initialPlaylist !== null}
            activeTemplateId={activeTemplateId}
            filters={simpleFilters}
            sortOrder={draft.sortOrder}
            limitText={draft.limitText}
            libraryGenres={libraryGenres}
            libraryArtists={libraryArtists}
            tags={tags}
            onApplyTemplate={handleApplyTemplate}
            onChangeFilters={handleChangeSimpleFilters}
            onChangeSortOrder={(sortOrder) => setDraft((prev) => ({ ...prev, sortOrder }))}
            onChangeLimitText={(limitText) => setDraft((prev) => ({ ...prev, limitText }))}
          />
        ) : null}

        <div className="sp-advanced-toggle-row">
          <button
            type="button"
            className={`sp-advanced-toggle-btn ${
              isAdvancedMode ? "sp-advanced-toggle-btn--active" : ""
            }`}
            aria-expanded={isAdvancedMode}
            disabled={isAdvancedMode && !simpleExtraction.ok}
            onClick={handleToggleAdvancedMode}
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
            <span>{isAdvancedMode ? "Hide Advanced Rules" : "Advanced Rules"}</span>
            {isAdvancedMode ? (
              <ChevronUp size={15} aria-hidden="true" />
            ) : (
              <ChevronDown size={15} aria-hidden="true" />
            )}
          </button>

          {isAdvancedMode && !simpleExtraction.ok ? (
            <div className="sp-advanced-lock-note">
              <span>{simpleExtraction.reason}</span>
              <button type="button" className="btn-ghost btn-xs" onClick={handleResetToSimpleMode}>
                Reset to Simple Filters
              </button>
            </div>
          ) : null}
        </div>

        {isAdvancedMode ? (
          <div className="sp-advanced-panel">
            <div className="sp-advanced-meta-grid">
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
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, limitText: event.target.value }))
                  }
                />
              </label>
            </div>

            <div className="sp-disliked-note">
              <Layers size={13} aria-hidden="true" />
              <span>
                {targetsDisliked
                  ? "Disliked tracks are included because a rule explicitly targets preference = disliked."
                  : "Disliked tracks are excluded automatically unless a rule targets preference = disliked."}
              </span>
            </div>

            <SmartPlaylistRuleGroupCard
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
                  ruleGroup: removeNestedGroupFromGroup(
                    prev.ruleGroup,
                    parentGroupId,
                    childGroupId,
                  ),
                }))
              }
            />
          </div>
        ) : null}

        {previewState.status === "invalid" && previewState.errors.length > 0 ? (
          <output className="sp-validation-hint">{previewState.errors[0]}</output>
        ) : null}

        {previewState.status === "error" ? (
          <div className="sp-validation-hint" role="alert">
            {previewState.message}
          </div>
        ) : null}

        {previewState.status === "ready" ? (
          <div className="sp-preview-list">
            <div className="sp-preview-list-header">
              <span>Live Preview</span>
              <span className="sp-preview-list-sub">
                {previewState.totalCount === 0
                  ? "No matching tracks"
                  : `Showing ${Math.min(previewState.items.length, 6)} of ${previewState.totalCount.toLocaleString()}`}
              </span>
            </div>
            {previewState.items.length > 0 ? (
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
            ) : (
              <div className="sp-preview-empty">
                No tracks match these filters yet — try toggling fewer filters.
              </div>
            )}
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
          <button type="submit" className="btn-primary" disabled={saveDisabled}>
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
