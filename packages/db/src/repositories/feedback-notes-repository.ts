import { randomUUID } from "node:crypto";
import {
  type CreateFeedbackNoteInput,
  CreateFeedbackNoteInputSchema,
  DEFAULT_PROFILE_ID,
  type FeedbackNote,
  type FeedbackNoteCategory,
  FeedbackNoteCategorySchema,
  type FeedbackNoteStatus,
  FeedbackNoteStatusSchema,
  type UpdateFeedbackNoteInput,
  UpdateFeedbackNoteInputSchema,
} from "@hum/domain";
import { type SQL, and, desc, eq } from "drizzle-orm";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import { type HumSchema, feedbackNotesTable, profilesTable } from "../schema.js";

export interface ListFeedbackNotesOptions {
  readonly profileId?: string | undefined;
  readonly category?: FeedbackNoteCategory | undefined;
  readonly status?: FeedbackNoteStatus | undefined;
}

export interface FeedbackNotesRepository {
  listFeedbackNotes(options?: ListFeedbackNotesOptions): readonly FeedbackNote[];
  createFeedbackNote(input: CreateFeedbackNoteInput, profileId?: string): FeedbackNote;
  updateFeedbackNote(
    id: string,
    patch: UpdateFeedbackNoteInput,
    profileId?: string,
  ): FeedbackNote | null;
  deleteFeedbackNote(id: string, profileId?: string): boolean;
}

const FEEDBACK_NOTE_COLUMNS = {
  id: feedbackNotesTable.id,
  profileId: feedbackNotesTable.profileId,
  category: feedbackNotesTable.category,
  status: feedbackNotesTable.status,
  body: feedbackNotesTable.body,
  createdAt: feedbackNotesTable.createdAt,
  updatedAt: feedbackNotesTable.updatedAt,
} as const;

function normalizeProfileId(profileId: string | undefined): string {
  const trimmed = (profileId ?? DEFAULT_PROFILE_ID).trim();
  if (trimmed.length === 0) {
    throw new HumDatabaseError("VALIDATION_ERROR", "profileId must be non-empty");
  }
  return trimmed;
}

function normalizeNoteId(id: string): string {
  const trimmed = id.trim();
  if (trimmed.length === 0) {
    throw new HumDatabaseError("VALIDATION_ERROR", "FeedbackNote id must be non-empty");
  }
  return trimmed;
}

export function createFeedbackNotesRepository(
  db: NodeSQLiteDatabase<HumSchema>,
): FeedbackNotesRepository {
  return {
    listFeedbackNotes(options: ListFeedbackNotesOptions = {}): readonly FeedbackNote[] {
      const profileId = normalizeProfileId(options.profileId);
      const conditions: SQL[] = [eq(feedbackNotesTable.profileId, profileId)];

      if (options.category !== undefined) {
        const parsedCategory = FeedbackNoteCategorySchema.safeParse(options.category);
        if (!parsedCategory.success) {
          throw new HumDatabaseError(
            "VALIDATION_ERROR",
            `Invalid FeedbackNote category: ${String(options.category)}`,
          );
        }
        conditions.push(eq(feedbackNotesTable.category, parsedCategory.data));
      }

      if (options.status !== undefined) {
        const parsedStatus = FeedbackNoteStatusSchema.safeParse(options.status);
        if (!parsedStatus.success) {
          throw new HumDatabaseError(
            "VALIDATION_ERROR",
            `Invalid FeedbackNote status: ${String(options.status)}`,
          );
        }
        conditions.push(eq(feedbackNotesTable.status, parsedStatus.data));
      }

      return db
        .select(FEEDBACK_NOTE_COLUMNS)
        .from(feedbackNotesTable)
        .where(and(...conditions))
        .orderBy(
          desc(feedbackNotesTable.status),
          desc(feedbackNotesTable.createdAt),
          desc(feedbackNotesTable.id),
        )
        .all();
    },

    createFeedbackNote(
      input: CreateFeedbackNoteInput,
      profileId: string = DEFAULT_PROFILE_ID,
    ): FeedbackNote {
      const parsed = CreateFeedbackNoteInputSchema.safeParse(input);
      if (!parsed.success) {
        throw new HumDatabaseError(
          "VALIDATION_ERROR",
          `Invalid FeedbackNote input: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
        );
      }

      const resolvedProfileId = normalizeProfileId(profileId);
      const profileExists = db
        .select({ id: profilesTable.id })
        .from(profilesTable)
        .where(eq(profilesTable.id, resolvedProfileId))
        .get();
      if (!profileExists) {
        throw new HumDatabaseError("NOT_FOUND", `Profile "${resolvedProfileId}" not found`);
      }

      const now = new Date().toISOString();
      const note: FeedbackNote = {
        id: randomUUID(),
        profileId: resolvedProfileId,
        category: parsed.data.category,
        status: "open",
        body: parsed.data.body,
        createdAt: now,
        updatedAt: now,
      };

      db.insert(feedbackNotesTable).values(note).run();
      return note;
    },

    updateFeedbackNote(
      id: string,
      patch: UpdateFeedbackNoteInput,
      profileId: string = DEFAULT_PROFILE_ID,
    ): FeedbackNote | null {
      const noteId = normalizeNoteId(id);
      const resolvedProfileId = normalizeProfileId(profileId);
      const parsed = UpdateFeedbackNoteInputSchema.safeParse(patch);
      if (!parsed.success) {
        throw new HumDatabaseError(
          "VALIDATION_ERROR",
          `Invalid FeedbackNote update: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
        );
      }

      const existing = db
        .select(FEEDBACK_NOTE_COLUMNS)
        .from(feedbackNotesTable)
        .where(
          and(
            eq(feedbackNotesTable.id, noteId),
            eq(feedbackNotesTable.profileId, resolvedProfileId),
          ),
        )
        .get();
      if (!existing) {
        return null;
      }

      const updated: FeedbackNote = {
        ...existing,
        category: parsed.data.category ?? existing.category,
        status: parsed.data.status ?? existing.status,
        body: parsed.data.body ?? existing.body,
        updatedAt: new Date().toISOString(),
      };

      db.update(feedbackNotesTable)
        .set({
          category: updated.category,
          status: updated.status,
          body: updated.body,
          updatedAt: updated.updatedAt,
        })
        .where(
          and(
            eq(feedbackNotesTable.id, noteId),
            eq(feedbackNotesTable.profileId, resolvedProfileId),
          ),
        )
        .run();

      return updated;
    },

    deleteFeedbackNote(id: string, profileId: string = DEFAULT_PROFILE_ID): boolean {
      const noteId = normalizeNoteId(id);
      const resolvedProfileId = normalizeProfileId(profileId);
      const existing = db
        .select({ id: feedbackNotesTable.id })
        .from(feedbackNotesTable)
        .where(
          and(
            eq(feedbackNotesTable.id, noteId),
            eq(feedbackNotesTable.profileId, resolvedProfileId),
          ),
        )
        .get();
      if (!existing) {
        return false;
      }

      db.delete(feedbackNotesTable)
        .where(
          and(
            eq(feedbackNotesTable.id, noteId),
            eq(feedbackNotesTable.profileId, resolvedProfileId),
          ),
        )
        .run();
      return true;
    },
  };
}
