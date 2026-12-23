import {
  FEEDBACK_NOTE_CATEGORIES,
  type FeedbackNote,
  type FeedbackNoteCategory,
  type FeedbackNoteStatus,
  MAX_FEEDBACK_NOTE_BODY_LENGTH,
  formatFeedbackNotesAsMarkdown,
} from "@hum/domain";
import {
  Bug,
  Check,
  Copy,
  Lightbulb,
  MessageSquare,
  Pencil,
  Plus,
  StickyNote,
  Trash2,
  X,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { defaultApiClient } from "../api/client";

export interface SettingsFeedbackNotesCardProps {
  readonly isOnline: boolean;
}

type StatusFilter = "all" | FeedbackNoteStatus;
type CategoryFilter = "all" | FeedbackNoteCategory;

const CATEGORY_META: Readonly<
  Record<FeedbackNoteCategory, { readonly label: string; readonly pluralLabel: string }>
> = {
  bug: { label: "Bug", pluralLabel: "Bugs" },
  idea: { label: "Idea", pluralLabel: "Ideas" },
  thought: { label: "Thought", pluralLabel: "Thoughts" },
};

function CategoryIcon({
  category,
  size = 13,
}: {
  readonly category: FeedbackNoteCategory;
  readonly size?: number | undefined;
}): React.JSX.Element {
  switch (category) {
    case "bug":
      return <Bug size={size} aria-hidden="true" />;
    case "idea":
      return <Lightbulb size={size} aria-hidden="true" />;
    case "thought":
      return <MessageSquare size={size} aria-hidden="true" />;
  }
}

function formatNoteDate(isoString: string): string {
  const parsed = Date.parse(isoString);
  if (Number.isNaN(parsed)) {
    return "";
  }
  return new Date(parsed).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea copy fallback.
    }
  }
  if (typeof document === "undefined") {
    return false;
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "true");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  document.body.appendChild(textarea);
  textarea.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  } finally {
    document.body.removeChild(textarea);
  }
  return copied;
}

export function SettingsFeedbackNotesCard({
  isOnline,
}: SettingsFeedbackNotesCardProps): React.JSX.Element {
  const [notes, setNotes] = useState<readonly FeedbackNote[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [busyNoteId, setBusyNoteId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [draftCategory, setDraftCategory] = useState<FeedbackNoteCategory>("bug");
  const [draftBody, setDraftBody] = useState("");

  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editCategory, setEditCategory] = useState<FeedbackNoteCategory>("bug");
  const [editBody, setEditBody] = useState("");

  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setEditingId(null);
    setEditBody("");
    setErrorMessage(null);

    if (!isOnline) {
      return;
    }

    const controller = new AbortController();
    setIsLoading(true);
    void defaultApiClient
      .listFeedbackNotes({}, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) {
          setNotes(items);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setErrorMessage(err instanceof Error ? err.message : "Could not load notes.");
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [isOnline]);

  const openCount = useMemo(() => notes.filter((note) => note.status === "open").length, [notes]);
  const doneCount = notes.length - openCount;

  const visibleNotes = useMemo(
    () =>
      notes.filter((note) => {
        if (statusFilter !== "all" && note.status !== statusFilter) {
          return false;
        }
        if (categoryFilter !== "all" && note.category !== categoryFilter) {
          return false;
        }
        return true;
      }),
    [notes, statusFilter, categoryFilter],
  );

  const handleAddNote = useCallback(
    async (event: FormEvent<HTMLFormElement>): Promise<void> => {
      event.preventDefault();
      const trimmed = draftBody.trim();
      if (!isOnline || isSubmitting || trimmed.length === 0) {
        return;
      }
      setIsSubmitting(true);
      setErrorMessage(null);
      try {
        const created = await defaultApiClient.createFeedbackNote({
          category: draftCategory,
          body: trimmed,
        });
        setNotes((prev) => [created, ...prev]);
        setDraftBody("");
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : "Could not save note.");
      } finally {
        setIsSubmitting(false);
      }
    },
    [draftBody, draftCategory, isOnline, isSubmitting],
  );

  const handleToggleStatus = useCallback(
    async (note: FeedbackNote): Promise<void> => {
      if (!isOnline || busyNoteId !== null) {
        return;
      }
      const nextStatus: FeedbackNoteStatus = note.status === "open" ? "done" : "open";
      setBusyNoteId(note.id);
      setErrorMessage(null);
      try {
        const updated = await defaultApiClient.updateFeedbackNote(note.id, { status: nextStatus });
        setNotes((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : "Could not update note status.");
      } finally {
        setBusyNoteId(null);
      }
    },
    [busyNoteId, isOnline],
  );

  const handleStartEdit = useCallback((note: FeedbackNote): void => {
    setEditingId(note.id);
    setEditCategory(note.category);
    setEditBody(note.body);
    setErrorMessage(null);
  }, []);

  const handleCancelEdit = useCallback((): void => {
    setEditingId(null);
    setEditBody("");
  }, []);

  const handleSaveEdit = useCallback(
    async (noteId: string): Promise<void> => {
      const trimmed = editBody.trim();
      if (!isOnline || busyNoteId !== null || trimmed.length === 0) {
        return;
      }
      setBusyNoteId(noteId);
      setErrorMessage(null);
      try {
        const updated = await defaultApiClient.updateFeedbackNote(noteId, {
          category: editCategory,
          body: trimmed,
        });
        setNotes((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        setEditingId(null);
        setEditBody("");
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : "Could not update note.");
      } finally {
        setBusyNoteId(null);
      }
    },
    [busyNoteId, editBody, editCategory, isOnline],
  );

  const handleDeleteNote = useCallback(
    async (noteId: string): Promise<void> => {
      if (!isOnline || busyNoteId !== null) {
        return;
      }
      setBusyNoteId(noteId);
      setErrorMessage(null);
      try {
        await defaultApiClient.deleteFeedbackNote(noteId);
        setNotes((prev) => prev.filter((item) => item.id !== noteId));
        if (editingId === noteId) {
          setEditingId(null);
          setEditBody("");
        }
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : "Could not delete note.");
      } finally {
        setBusyNoteId(null);
      }
    },
    [busyNoteId, editingId, isOnline],
  );

  const handleCopyMarkdown = useCallback(async (): Promise<void> => {
    const markdown = formatFeedbackNotesAsMarkdown(visibleNotes);
    if (markdown.length === 0) {
      return;
    }
    const ok = await copyTextToClipboard(markdown);
    setCopyStatus(ok ? "copied" : "failed");
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopyStatus("idle");
      copyTimerRef.current = null;
    }, 2200);
  }, [visibleNotes]);

  const draftTrimmedLength = draftBody.trim().length;

  return (
    <section className="settings-group" aria-label="Feedback Notes">
      <div className="settings-group-header">
        <div className="settings-group-title">
          <StickyNote size={16} />
          <h2>Feedback &amp; Notes</h2>
          <span className="track-count-pill">{openCount} open</span>
        </div>
        <button
          type="button"
          className="btn-secondary btn-xs feedback-notes-copy-btn"
          disabled={visibleNotes.length === 0}
          onClick={() => void handleCopyMarkdown()}
        >
          {copyStatus === "copied" ? <Check size={13} /> : <Copy size={13} />}
          <span>
            {copyStatus === "copied"
              ? "Copied!"
              : copyStatus === "failed"
                ? "Copy Failed"
                : "Copy as Markdown"}
          </span>
        </button>
      </div>

      <div className="settings-card-list">
        <div className="settings-row settings-row--column feedback-notes-card">
          <div className="settings-row-sub">
            Jot down bugs, feature ideas, or listening thoughts while you listen. Synced across your
            devices for this Profile.
          </div>

          {/* Quick-Add Composer */}
          <form className="feedback-notes-composer" onSubmit={(event) => void handleAddNote(event)}>
            <div className="feedback-notes-pill-row" aria-label="Note category">
              {FEEDBACK_NOTE_CATEGORIES.map((category) => {
                const active = draftCategory === category;
                return (
                  <button
                    key={category}
                    type="button"
                    aria-pressed={active}
                    className={`feedback-notes-pill feedback-notes-pill--${category}${
                      active ? " feedback-notes-pill--active" : ""
                    }`}
                    disabled={!isOnline || isSubmitting}
                    onClick={() => setDraftCategory(category)}
                  >
                    <CategoryIcon category={category} size={13} />
                    <span>{CATEGORY_META[category].label}</span>
                  </button>
                );
              })}
            </div>

            <textarea
              className="feedback-notes-textarea"
              aria-label="New feedback note"
              placeholder="Capture a bug, feature idea, or thought..."
              rows={2}
              maxLength={MAX_FEEDBACK_NOTE_BODY_LENGTH}
              value={draftBody}
              disabled={!isOnline || isSubmitting}
              onChange={(event) => setDraftBody(event.target.value)}
            />

            <div className="feedback-notes-composer-footer">
              <span className="feedback-notes-char-count">
                {draftBody.length.toLocaleString()} /{" "}
                {MAX_FEEDBACK_NOTE_BODY_LENGTH.toLocaleString()}
              </span>
              <button
                type="submit"
                className="btn-primary feedback-notes-add-btn"
                disabled={!isOnline || isSubmitting || draftTrimmedLength === 0}
              >
                <Plus size={15} />
                <span>{isSubmitting ? "Adding..." : "Add Note"}</span>
              </button>
            </div>
          </form>

          {/* Filters */}
          <div className="feedback-notes-filters">
            <div className="feedback-notes-pill-row" aria-label="Filter notes by status">
              {(
                [
                  { id: "all", label: `All (${notes.length})` },
                  { id: "open", label: `Open (${openCount})` },
                  { id: "done", label: `Done (${doneCount})` },
                ] as const
              ).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={statusFilter === option.id}
                  className={`feedback-notes-filter-pill${
                    statusFilter === option.id ? " feedback-notes-filter-pill--active" : ""
                  }`}
                  onClick={() => setStatusFilter(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </div>

            <div className="feedback-notes-pill-row" aria-label="Filter notes by category">
              <button
                type="button"
                aria-pressed={categoryFilter === "all"}
                className={`feedback-notes-filter-pill${
                  categoryFilter === "all" ? " feedback-notes-filter-pill--active" : ""
                }`}
                onClick={() => setCategoryFilter("all")}
              >
                All types
              </button>
              {FEEDBACK_NOTE_CATEGORIES.map((category) => (
                <button
                  key={category}
                  type="button"
                  aria-pressed={categoryFilter === category}
                  className={`feedback-notes-filter-pill${
                    categoryFilter === category ? " feedback-notes-filter-pill--active" : ""
                  }`}
                  onClick={() => setCategoryFilter(category)}
                >
                  <CategoryIcon category={category} size={12} />
                  <span>{CATEGORY_META[category].pluralLabel}</span>
                </button>
              ))}
            </div>
          </div>

          {errorMessage ? (
            <div className="settings-auto-vibes-error" role="alert">
              {errorMessage}
            </div>
          ) : null}

          {!isOnline ? (
            <div className="settings-row-sub">
              Reconnect to your server to load and sync Feedback Notes.
            </div>
          ) : isLoading ? (
            <div className="settings-row-sub">Loading notes…</div>
          ) : visibleNotes.length === 0 ? (
            <div className="feedback-notes-empty">
              {notes.length === 0
                ? "No notes yet. Add a bug, idea, or thought above."
                : "No notes match the current filter."}
            </div>
          ) : (
            <ul className="feedback-notes-list">
              {visibleNotes.map((note) => {
                const isEditing = editingId === note.id;
                const isBusy = busyNoteId === note.id;
                const isDone = note.status === "done";

                return (
                  <li
                    key={note.id}
                    className={`feedback-notes-item${isDone ? " feedback-notes-item--done" : ""}`}
                  >
                    {isEditing ? (
                      <div className="feedback-notes-edit-box">
                        <div className="feedback-notes-pill-row" aria-label="Edit note category">
                          {FEEDBACK_NOTE_CATEGORIES.map((category) => (
                            <button
                              key={category}
                              type="button"
                              aria-pressed={editCategory === category}
                              className={`feedback-notes-pill feedback-notes-pill--${category}${
                                editCategory === category ? " feedback-notes-pill--active" : ""
                              }`}
                              disabled={isBusy}
                              onClick={() => setEditCategory(category)}
                            >
                              <CategoryIcon category={category} size={13} />
                              <span>{CATEGORY_META[category].label}</span>
                            </button>
                          ))}
                        </div>

                        <textarea
                          className="feedback-notes-textarea"
                          aria-label="Edit feedback note"
                          rows={3}
                          maxLength={MAX_FEEDBACK_NOTE_BODY_LENGTH}
                          value={editBody}
                          disabled={isBusy}
                          onChange={(event) => setEditBody(event.target.value)}
                        />

                        <div className="feedback-notes-edit-actions">
                          <button
                            type="button"
                            className="btn-secondary btn-xs feedback-notes-action-btn"
                            disabled={isBusy}
                            onClick={handleCancelEdit}
                          >
                            <X size={13} />
                            <span>Cancel</span>
                          </button>
                          <button
                            type="button"
                            className="btn-primary btn-xs feedback-notes-action-btn"
                            disabled={isBusy || editBody.trim().length === 0}
                            onClick={() => void handleSaveEdit(note.id)}
                          >
                            <Check size={13} />
                            <span>{isBusy ? "Saving..." : "Save"}</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          className={`feedback-notes-check-btn${
                            isDone ? " feedback-notes-check-btn--done" : ""
                          }`}
                          aria-label={isDone ? "Mark note as open" : "Mark note as done"}
                          aria-pressed={isDone}
                          disabled={!isOnline || isBusy}
                          onClick={() => void handleToggleStatus(note)}
                        >
                          <span className="feedback-notes-check-box">
                            {isDone ? <Check size={13} aria-hidden="true" /> : null}
                          </span>
                        </button>

                        <div className="feedback-notes-item-content">
                          <div className="feedback-notes-item-meta">
                            <span
                              className={`feedback-notes-badge feedback-notes-badge--${note.category}`}
                            >
                              <CategoryIcon category={note.category} size={11} />
                              <span>{CATEGORY_META[note.category].label}</span>
                            </span>
                            <span className="feedback-notes-item-date">
                              {formatNoteDate(note.createdAt)}
                            </span>
                          </div>
                          <p className="feedback-notes-item-body">{note.body}</p>
                        </div>

                        <div className="feedback-notes-item-actions">
                          <button
                            type="button"
                            className="icon-btn feedback-notes-icon-btn"
                            aria-label="Edit note"
                            disabled={!isOnline || isBusy}
                            onClick={() => handleStartEdit(note)}
                          >
                            <Pencil size={14} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn feedback-notes-icon-btn feedback-notes-icon-btn--danger"
                            aria-label="Delete note"
                            disabled={!isOnline || isBusy}
                            onClick={() => void handleDeleteNote(note.id)}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
