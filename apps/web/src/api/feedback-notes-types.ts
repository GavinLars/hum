import {
  type CreateFeedbackNoteInput,
  type FeedbackNote,
  type FeedbackNoteCategory,
  FeedbackNoteSchema,
  type FeedbackNoteStatus,
  type UpdateFeedbackNoteInput,
} from "@hum/domain";
import { z } from "zod";

export interface ListFeedbackNotesParams {
  readonly category?: FeedbackNoteCategory | undefined;
  readonly status?: FeedbackNoteStatus | undefined;
}

const FeedbackNotesListResponseSchema = z.strictObject({
  items: z.array(FeedbackNoteSchema),
});

const FeedbackNoteEnvelopeSchema = z.strictObject({
  note: FeedbackNoteSchema,
});

const DeleteFeedbackNoteResponseSchema = z.strictObject({
  deleted: z.literal(true),
  id: z.string(),
});

export interface FeedbackNotesApiClientMethods {
  listFeedbackNotes(
    params?: ListFeedbackNotesParams,
    signal?: AbortSignal,
  ): Promise<readonly FeedbackNote[]>;
  createFeedbackNote(input: CreateFeedbackNoteInput): Promise<FeedbackNote>;
  updateFeedbackNote(id: string, patch: UpdateFeedbackNoteInput): Promise<FeedbackNote>;
  deleteFeedbackNote(id: string): Promise<void>;
}

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;

function buildListFeedbackNotesQueryString(params: ListFeedbackNotesParams): string {
  const search = new URLSearchParams();
  if (params.category) {
    search.set("category", params.category);
  }
  if (params.status) {
    search.set("status", params.status);
  }
  const encoded = search.toString();
  return encoded.length > 0 ? `?${encoded}` : "";
}

export function createFeedbackNotesApiMethods(
  requestJson: RequestJsonFn,
): FeedbackNotesApiClientMethods {
  return {
    async listFeedbackNotes(
      params: ListFeedbackNotesParams = {},
      signal?: AbortSignal,
    ): Promise<readonly FeedbackNote[]> {
      const qs = buildListFeedbackNotesQueryString(params);
      const res = await requestJson(`/api/feedback-notes${qs}`, FeedbackNotesListResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
      return res.items;
    },

    async createFeedbackNote(input: CreateFeedbackNoteInput): Promise<FeedbackNote> {
      const res = await requestJson("/api/feedback-notes", FeedbackNoteEnvelopeSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      return res.note;
    },

    async updateFeedbackNote(id: string, patch: UpdateFeedbackNoteInput): Promise<FeedbackNote> {
      const res = await requestJson(
        `/api/feedback-notes/${encodeURIComponent(id)}`,
        FeedbackNoteEnvelopeSchema,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        },
      );
      return res.note;
    },

    async deleteFeedbackNote(id: string): Promise<void> {
      await requestJson(
        `/api/feedback-notes/${encodeURIComponent(id)}`,
        DeleteFeedbackNoteResponseSchema,
        {
          method: "DELETE",
        },
      );
    },
  };
}
