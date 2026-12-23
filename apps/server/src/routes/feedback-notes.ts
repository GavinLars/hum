import type { HumDatabase } from "@hum/db";
import {
  CreateFeedbackNoteInputSchema,
  type FeedbackNoteCategory,
  FeedbackNoteCategorySchema,
  type FeedbackNoteStatus,
  FeedbackNoteStatusSchema,
  UpdateFeedbackNoteInputSchema,
} from "@hum/domain";
import { Hono } from "hono";
import { ApiError } from "../errors.js";
import { getActiveProfileId } from "../profile-session.js";
import { parseJsonBody } from "../schemas.js";

export interface FeedbackNotesRoutesDeps {
  readonly db: HumDatabase;
}

export function createFeedbackNotesRoutes({ db }: FeedbackNotesRoutesDeps): Hono {
  const routes = new Hono();

  routes.get("/feedback-notes", (c) => {
    const profileId = getActiveProfileId(c);
    const rawCategory = c.req.query("category");
    const rawStatus = c.req.query("status");

    let category: FeedbackNoteCategory | undefined;
    if (rawCategory !== undefined && rawCategory.trim().length > 0) {
      const parsed = FeedbackNoteCategorySchema.safeParse(rawCategory.trim());
      if (!parsed.success) {
        throw new ApiError(400, "VALIDATION_ERROR", `Invalid category filter: "${rawCategory}"`);
      }
      category = parsed.data;
    }

    let status: FeedbackNoteStatus | undefined;
    if (rawStatus !== undefined && rawStatus.trim().length > 0) {
      const parsed = FeedbackNoteStatusSchema.safeParse(rawStatus.trim());
      if (!parsed.success) {
        throw new ApiError(400, "VALIDATION_ERROR", `Invalid status filter: "${rawStatus}"`);
      }
      status = parsed.data;
    }

    const items = db.feedbackNotes.listFeedbackNotes({
      profileId,
      ...(category !== undefined ? { category } : {}),
      ...(status !== undefined ? { status } : {}),
    });
    c.header("Cache-Control", "no-store");
    return c.json({ items });
  });

  routes.post("/feedback-notes", async (c) => {
    const profileId = getActiveProfileId(c);
    const body = await parseJsonBody(c, CreateFeedbackNoteInputSchema);
    const note = db.feedbackNotes.createFeedbackNote(body, profileId);
    c.header("Cache-Control", "no-store");
    return c.json({ note }, 201);
  });

  routes.patch("/feedback-notes/:id", async (c) => {
    const profileId = getActiveProfileId(c);
    const noteId = c.req.param("id");
    const body = await parseJsonBody(c, UpdateFeedbackNoteInputSchema);
    const updated = db.feedbackNotes.updateFeedbackNote(noteId, body, profileId);
    if (!updated) {
      throw new ApiError(404, "NOT_FOUND", `FeedbackNote "${noteId}" not found`);
    }
    c.header("Cache-Control", "no-store");
    return c.json({ note: updated });
  });

  routes.delete("/feedback-notes/:id", (c) => {
    const profileId = getActiveProfileId(c);
    const noteId = c.req.param("id");
    const deleted = db.feedbackNotes.deleteFeedbackNote(noteId, profileId);
    if (!deleted) {
      throw new ApiError(404, "NOT_FOUND", `FeedbackNote "${noteId}" not found`);
    }
    c.header("Cache-Control", "no-store");
    return c.json({ deleted: true, id: noteId });
  });

  return routes;
}
