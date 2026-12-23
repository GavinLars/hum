import { randomUUID } from "node:crypto";
import {
  DEFAULT_PROFILE_ID,
  type DjFeedbackInput,
  DjFeedbackInputSchema,
  type DjFeedbackRecord,
} from "@hum/domain";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import { type HumSchema, djFeedbackTable, profilesTable, tracksTable } from "../schema.js";

const DEFAULT_RECENT_FEEDBACK_LIMIT = 200;
const MAX_RECENT_FEEDBACK_LIMIT = 500;
const IsoDateTimeSchema = z.iso.datetime({ offset: true });

export interface RecordDjFeedbackInput extends DjFeedbackInput {
  readonly profileId?: string | undefined;
  readonly createdAt?: string | undefined;
}

const RecordDjFeedbackOptionsSchema = z.strictObject({
  profileId: z.string().trim().min(1).max(120).optional(),
  createdAt: IsoDateTimeSchema.optional(),
});

const ListRecentLimitSchema = z.int().min(1).max(MAX_RECENT_FEEDBACK_LIMIT);

export interface DjFeedbackRepository {
  record(input: RecordDjFeedbackInput): DjFeedbackRecord;
  listRecent(profileId?: string, limit?: number): readonly DjFeedbackRecord[];
}

function normalizeNullableString(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function createDjFeedbackRepository(
  db: NodeSQLiteDatabase<HumSchema>,
): DjFeedbackRepository {
  return {
    record(input: RecordDjFeedbackInput): DjFeedbackRecord {
      const { profileId: rawProfileId, createdAt: rawCreatedAt, ...feedbackFields } = input;
      const parsedFeedback = DjFeedbackInputSchema.safeParse(feedbackFields);
      if (!parsedFeedback.success) {
        throw new HumDatabaseError(
          "VALIDATION_ERROR",
          `Invalid DJ feedback input: ${parsedFeedback.error.issues.map((i) => i.message).join("; ")}`,
        );
      }

      const parsedOptions = RecordDjFeedbackOptionsSchema.safeParse({
        profileId: rawProfileId,
        createdAt: rawCreatedAt,
      });
      if (!parsedOptions.success) {
        throw new HumDatabaseError(
          "VALIDATION_ERROR",
          `Invalid DJ feedback options: ${parsedOptions.error.issues.map((i) => i.message).join("; ")}`,
        );
      }

      const profileId = parsedOptions.data.profileId ?? DEFAULT_PROFILE_ID;
      const profileExists = db
        .select({ id: profilesTable.id })
        .from(profilesTable)
        .where(eq(profilesTable.id, profileId))
        .get();
      if (!profileExists) {
        throw new HumDatabaseError("NOT_FOUND", `Profile "${profileId}" not found`);
      }

      const candidateTrackId = normalizeNullableString(parsedFeedback.data.trackId);
      let resolvedTrackId: string | null = null;
      if (candidateTrackId !== null) {
        const trackExists = db
          .select({ id: tracksTable.id })
          .from(tracksTable)
          .where(eq(tracksTable.id, candidateTrackId))
          .get();
        if (trackExists) {
          resolvedTrackId = trackExists.id;
        }
      }

      const record: DjFeedbackRecord = {
        id: randomUUID(),
        profileId,
        chapterKind: parsedFeedback.data.chapterKind,
        vibeSlug: parsedFeedback.data.vibeSlug ?? null,
        artist: normalizeNullableString(parsedFeedback.data.artist),
        genre: normalizeNullableString(parsedFeedback.data.genre),
        trackId: resolvedTrackId,
        event: parsedFeedback.data.event,
        createdAt: parsedOptions.data.createdAt ?? new Date().toISOString(),
      };

      db.insert(djFeedbackTable).values(record).run();
      return record;
    },

    listRecent(
      profileId: string = DEFAULT_PROFILE_ID,
      limit: number = DEFAULT_RECENT_FEEDBACK_LIMIT,
    ): readonly DjFeedbackRecord[] {
      const parsedLimit = ListRecentLimitSchema.safeParse(limit);
      if (!parsedLimit.success) {
        throw new HumDatabaseError(
          "VALIDATION_ERROR",
          `Invalid DJ feedback limit: ${parsedLimit.error.issues.map((i) => i.message).join("; ")}`,
        );
      }

      const trimmedProfileId = profileId.trim();
      if (trimmedProfileId.length === 0) {
        throw new HumDatabaseError("VALIDATION_ERROR", "profileId must be non-empty");
      }

      return db
        .select({
          id: djFeedbackTable.id,
          profileId: djFeedbackTable.profileId,
          chapterKind: djFeedbackTable.chapterKind,
          vibeSlug: djFeedbackTable.vibeSlug,
          artist: djFeedbackTable.artist,
          genre: djFeedbackTable.genre,
          trackId: djFeedbackTable.trackId,
          event: djFeedbackTable.event,
          createdAt: djFeedbackTable.createdAt,
        })
        .from(djFeedbackTable)
        .where(eq(djFeedbackTable.profileId, trimmedProfileId))
        .orderBy(desc(djFeedbackTable.createdAt), desc(djFeedbackTable.id))
        .limit(parsedLimit.data)
        .all();
    },
  };
}
