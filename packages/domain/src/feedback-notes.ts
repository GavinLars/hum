import { z } from "zod";

export const FEEDBACK_NOTE_CATEGORIES = ["bug", "idea", "thought"] as const;
export const FeedbackNoteCategorySchema = z.enum(FEEDBACK_NOTE_CATEGORIES);
export type FeedbackNoteCategory = z.infer<typeof FeedbackNoteCategorySchema>;

export const FEEDBACK_NOTE_STATUSES = ["open", "done"] as const;
export const FeedbackNoteStatusSchema = z.enum(FEEDBACK_NOTE_STATUSES);
export type FeedbackNoteStatus = z.infer<typeof FeedbackNoteStatusSchema>;

export const MAX_FEEDBACK_NOTE_BODY_LENGTH = 2000;

export const FeedbackNoteBodySchema = z
  .string()
  .trim()
  .min(1, "Note cannot be empty")
  .max(
    MAX_FEEDBACK_NOTE_BODY_LENGTH,
    `Note must be at most ${MAX_FEEDBACK_NOTE_BODY_LENGTH} characters`,
  );

export interface FeedbackNote {
  readonly id: string;
  readonly profileId: string;
  readonly category: FeedbackNoteCategory;
  readonly status: FeedbackNoteStatus;
  readonly body: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const FeedbackNoteSchema: z.ZodType<FeedbackNote> = z.strictObject({
  id: z.string().trim().min(1).max(120),
  profileId: z.string().trim().min(1).max(120),
  category: FeedbackNoteCategorySchema,
  status: FeedbackNoteStatusSchema,
  body: FeedbackNoteBodySchema,
  createdAt: z.string().trim().min(1),
  updatedAt: z.string().trim().min(1),
});

export interface CreateFeedbackNoteInput {
  readonly category: FeedbackNoteCategory;
  readonly body: string;
}

export const CreateFeedbackNoteInputSchema: z.ZodType<CreateFeedbackNoteInput> = z.strictObject({
  category: FeedbackNoteCategorySchema,
  body: FeedbackNoteBodySchema,
});

export interface UpdateFeedbackNoteInput {
  readonly category?: FeedbackNoteCategory | undefined;
  readonly status?: FeedbackNoteStatus | undefined;
  readonly body?: string | undefined;
}

export const UpdateFeedbackNoteInputSchema: z.ZodType<UpdateFeedbackNoteInput> = z
  .strictObject({
    category: FeedbackNoteCategorySchema.optional(),
    status: FeedbackNoteStatusSchema.optional(),
    body: FeedbackNoteBodySchema.optional(),
  })
  .refine(
    (value) =>
      value.category !== undefined || value.status !== undefined || value.body !== undefined,
    { message: "At least one field (category, status, or body) must be provided" },
  );

const CATEGORY_MARKDOWN_HEADINGS: Readonly<Record<FeedbackNoteCategory, string>> = {
  bug: "### Bugs",
  idea: "### Ideas",
  thought: "### Thoughts",
};

function formatNoteBodyAsMarkdownBullet(note: FeedbackNote): string {
  const checkbox = note.status === "done" ? "[x]" : "[ ]";
  const lines = note.body.replace(/\r\n?/g, "\n").split("\n");
  const firstLine = lines[0] ?? "";
  if (lines.length === 1) {
    return `- ${checkbox} ${firstLine}`;
  }
  const rest = lines.slice(1).map((line) => (line.length > 0 ? `  ${line}` : ""));
  return [`- ${checkbox} ${firstLine}`, ...rest].join("\n");
}

/**
 * Formats a list of `FeedbackNote`s into categorized Markdown (`### Bugs`, `### Ideas`, `### Thoughts`)
 * ready to paste into a planning chat or issue tracker.
 */
export function formatFeedbackNotesAsMarkdown(notes: readonly FeedbackNote[]): string {
  const sections: string[] = [];
  for (const category of FEEDBACK_NOTE_CATEGORIES) {
    const matching = notes.filter((note) => note.category === category);
    if (matching.length === 0) {
      continue;
    }
    const bullets = matching.map(formatNoteBodyAsMarkdownBullet).join("\n");
    sections.push(`${CATEGORY_MARKDOWN_HEADINGS[category]}\n${bullets}`);
  }
  return sections.join("\n\n");
}
