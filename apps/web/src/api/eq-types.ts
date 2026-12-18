import {
  type EqBands,
  type ListeningProfile,
  ListeningProfileSchema,
  type TrackEqOverride,
  TrackEqOverrideSchema,
} from "@hum/domain";
import { z } from "zod";

export interface CreateListeningProfileInput {
  readonly name: string;
  readonly bands: EqBands;
  readonly preampDb: number;
}

export interface UpdateListeningProfileInput {
  readonly name?: string | undefined;
  readonly bands?: EqBands | undefined;
  readonly preampDb?: number | undefined;
}

export interface UpsertTrackEqOverrideInput {
  readonly bands: EqBands;
  readonly preampDb: number;
}

export const ListeningProfilesListResponseSchema = z.strictObject({
  items: z.array(ListeningProfileSchema),
});

export const ListeningProfileEnvelopeSchema = z.strictObject({
  profile: ListeningProfileSchema,
});

export const TrackEqOverrideEnvelopeSchema = z.strictObject({
  override: TrackEqOverrideSchema.nullable(),
});

export interface EqApiClientMethods {
  listListeningProfiles(signal?: AbortSignal): Promise<readonly ListeningProfile[]>;
  createListeningProfile(input: CreateListeningProfileInput): Promise<ListeningProfile>;
  updateListeningProfile(id: string, patch: UpdateListeningProfileInput): Promise<ListeningProfile>;
  deleteListeningProfile(id: string): Promise<void>;
  getTrackEqOverride(trackId: string, signal?: AbortSignal): Promise<TrackEqOverride | null>;
  saveTrackEqOverride(trackId: string, input: UpsertTrackEqOverrideInput): Promise<TrackEqOverride>;
  resetTrackEqOverride(trackId: string): Promise<void>;
}

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;
type RequestVoidFn = (path: string, init: RequestInit) => Promise<void>;

export function createEqApiMethods(
  requestJson: RequestJsonFn,
  requestVoid: RequestVoidFn,
): EqApiClientMethods {
  return {
    async listListeningProfiles(signal?: AbortSignal): Promise<readonly ListeningProfile[]> {
      const result = await requestJson("/api/eq/profiles", ListeningProfilesListResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
      return result.items;
    },

    async createListeningProfile(input: CreateListeningProfileInput): Promise<ListeningProfile> {
      const result = await requestJson("/api/eq/profiles", ListeningProfileEnvelopeSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      return result.profile;
    },

    async updateListeningProfile(
      id: string,
      patch: UpdateListeningProfileInput,
    ): Promise<ListeningProfile> {
      const result = await requestJson(
        `/api/eq/profiles/${encodeURIComponent(id)}`,
        ListeningProfileEnvelopeSchema,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        },
      );
      return result.profile;
    },

    deleteListeningProfile(id: string): Promise<void> {
      return requestVoid(`/api/eq/profiles/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    },

    async getTrackEqOverride(
      trackId: string,
      signal?: AbortSignal,
    ): Promise<TrackEqOverride | null> {
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/eq`,
        TrackEqOverrideEnvelopeSchema,
        {
          method: "GET",
          ...(signal ? { signal } : {}),
        },
      );
      return result.override;
    },

    async saveTrackEqOverride(
      trackId: string,
      input: UpsertTrackEqOverrideInput,
    ): Promise<TrackEqOverride> {
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/eq`,
        TrackEqOverrideEnvelopeSchema,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        },
      );
      if (!result.override) {
        throw new Error("Server returned null override after PUT /api/tracks/:id/eq");
      }
      return result.override;
    },

    resetTrackEqOverride(trackId: string): Promise<void> {
      return requestVoid(`/api/tracks/${encodeURIComponent(trackId)}/eq`, {
        method: "DELETE",
      });
    },
  };
}
