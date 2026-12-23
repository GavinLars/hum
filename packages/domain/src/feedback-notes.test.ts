import { describe, expect, it } from "vitest";
import {
  CreateFeedbackNoteInputSchema,
  type FeedbackNote,
  FeedbackNoteSchema,
  MAX_FEEDBACK_NOTE_BODY_LENGTH,
  UpdateFeedbackNoteInputSchema,
  formatFeedbackNotesAsMarkdown,
} from "./feedback-notes.js";

describe("FeedbackNote domain schemas & Markdown formatter", () => {
  it("validates and trims create input and rejects empty or oversized bodies", () => {
    const valid = CreateFeedbackNoteInputSchema.safeParse({
      category: "bug",
      body: "  Crossfade skipped a beat on track 3  ",
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.body).toBe("Crossfade skipped a beat on track 3");
    }

    expect(
      CreateFeedbackNoteInputSchema.safeParse({
        category: "bug",
        body: "   ",
      }).success,
    ).toBe(false);

    expect(
      CreateFeedbackNoteInputSchema.safeParse({
        category: "idea",
        body: "x".repeat(MAX_FEEDBACK_NOTE_BODY_LENGTH + 1),
      }).success,
    ).toBe(false);

    expect(
      CreateFeedbackNoteInputSchema.safeParse({
        category: "invalid",
        body: "hello",
      }).success,
    ).toBe(false);
  });

  it("requires at least one field on UpdateFeedbackNoteInputSchema", () => {
    expect(UpdateFeedbackNoteInputSchema.safeParse({}).success).toBe(false);
    expect(UpdateFeedbackNoteInputSchema.safeParse({ status: "done" }).success).toBe(true);
    expect(UpdateFeedbackNoteInputSchema.safeParse({ category: "thought" }).success).toBe(true);
    expect(UpdateFeedbackNoteInputSchema.safeParse({ body: "Updated note" }).success).toBe(true);
    expect(UpdateFeedbackNoteInputSchema.safeParse({ body: "   " }).success).toBe(false);
  });

  it("validates full FeedbackNote records", () => {
    const parsed = FeedbackNoteSchema.safeParse({
      id: "note-1",
      profileId: "default",
      category: "idea",
      status: "open",
      body: "Add swipe to queue on mobile",
      createdAt: "2026-12-23T01:00:00.000Z",
      updatedAt: "2026-12-23T01:00:00.000Z",
    });
    expect(parsed.success).toBe(true);
  });

  it("formats notes grouped by Bugs, Ideas, and Thoughts with checkboxes and multiline indent", () => {
    const notes: FeedbackNote[] = [
      {
        id: "n1",
        profileId: "default",
        category: "thought",
        status: "open",
        body: "Late-night vibe feels great",
        createdAt: "2026-12-23T01:00:00.000Z",
        updatedAt: "2026-12-23T01:00:00.000Z",
      },
      {
        id: "n2",
        profileId: "default",
        category: "bug",
        status: "open",
        body: "Album art flickers\nwhen switching profiles",
        createdAt: "2026-12-23T01:01:00.000Z",
        updatedAt: "2026-12-23T01:01:00.000Z",
      },
      {
        id: "n3",
        profileId: "default",
        category: "bug",
        status: "done",
        body: "Fixed crossfade restart",
        createdAt: "2026-12-23T01:02:00.000Z",
        updatedAt: "2026-12-23T01:02:00.000Z",
      },
      {
        id: "n4",
        profileId: "default",
        category: "idea",
        status: "open",
        body: "Quick keyboard shortcut for liking",
        createdAt: "2026-12-23T01:03:00.000Z",
        updatedAt: "2026-12-23T01:03:00.000Z",
      },
    ];

    expect(formatFeedbackNotesAsMarkdown(notes)).toBe(
      [
        "### Bugs",
        "- [ ] Album art flickers",
        "  when switching profiles",
        "- [x] Fixed crossfade restart",
        "",
        "### Ideas",
        "- [ ] Quick keyboard shortcut for liking",
        "",
        "### Thoughts",
        "- [ ] Late-night vibe feels great",
      ].join("\n"),
    );

    expect(formatFeedbackNotesAsMarkdown([])).toBe("");
  });
});
