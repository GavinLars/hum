import {
  type CleanVariant,
  type CleanVariantInput,
  CleanVariantSchema,
  type ContentRating,
  type ExternalCleanReleaseLookupResult,
  ExternalCleanReleaseLookupResultSchema,
  type FamilyModeReviewFilter,
  type FamilyModeReviewResponse,
  FamilyModeReviewResponseSchema,
  type FamilyModeStatus,
  FamilyModeStatusSchema,
  type LyricsProfanityScanResult,
  LyricsProfanityScanResultSchema,
  type Track,
  TrackSchema,
} from "@hum/domain";
import { z } from "zod";

const TrackEnvelopeSchema = z.strictObject({
  track: TrackSchema,
});

export interface SetTrackCleanVariantResponse {
  readonly cleanVariant: CleanVariant;
  readonly track: Track;
}

const SetTrackCleanVariantResponseSchema: z.ZodType<SetTrackCleanVariantResponse> = z.strictObject({
  cleanVariant: CleanVariantSchema,
  track: TrackSchema,
});

export interface FamilyModeReviewParams {
  readonly filter?: FamilyModeReviewFilter | undefined;
  readonly q?: string | undefined;
  readonly limit?: number | undefined;
}

export interface FamilyModeApiClientMethods {
  getFamilyModeStatus(signal?: AbortSignal): Promise<FamilyModeStatus>;
  getFamilyModeReview(
    params?: FamilyModeReviewParams,
    signal?: AbortSignal,
  ): Promise<FamilyModeReviewResponse>;
  scanLyricsForExplicit(): Promise<LyricsProfanityScanResult>;
  setTrackContentRating(trackId: string, contentRating: ContentRating): Promise<Track>;
  setTrackCleanVariant(
    trackId: string,
    input: CleanVariantInput,
  ): Promise<SetTrackCleanVariantResponse>;
  deleteTrackCleanVariant(trackId: string): Promise<Track>;
  lookupTrackCleanReleases(
    trackId: string,
    signal?: AbortSignal,
  ): Promise<ExternalCleanReleaseLookupResult>;
}

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;

export function buildFamilyModeReviewQueryString(params: FamilyModeReviewParams = {}): string {
  const search = new URLSearchParams();
  if (params.filter !== undefined) {
    search.set("filter", params.filter);
  }
  if (params.q !== undefined && params.q.trim().length > 0) {
    search.set("q", params.q.trim());
  }
  if (params.limit !== undefined) {
    search.set("limit", String(params.limit));
  }
  const qs = search.toString();
  return qs.length > 0 ? `?${qs}` : "";
}

export function createFamilyModeApiMethods(requestJson: RequestJsonFn): FamilyModeApiClientMethods {
  return {
    getFamilyModeStatus(signal?: AbortSignal): Promise<FamilyModeStatus> {
      return requestJson("/api/family-mode/status", FamilyModeStatusSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    },

    getFamilyModeReview(
      params: FamilyModeReviewParams = {},
      signal?: AbortSignal,
    ): Promise<FamilyModeReviewResponse> {
      const qs = buildFamilyModeReviewQueryString(params);
      return requestJson(`/api/family-mode/review${qs}`, FamilyModeReviewResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    },

    scanLyricsForExplicit(): Promise<LyricsProfanityScanResult> {
      return requestJson("/api/family-mode/scan-lyrics", LyricsProfanityScanResultSchema, {
        method: "POST",
      });
    },

    async setTrackContentRating(trackId: string, contentRating: ContentRating): Promise<Track> {
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/content-rating`,
        TrackEnvelopeSchema,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ contentRating }),
        },
      );
      return result.track;
    },

    setTrackCleanVariant(
      trackId: string,
      input: CleanVariantInput,
    ): Promise<SetTrackCleanVariantResponse> {
      return requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/clean-variant`,
        SetTrackCleanVariantResponseSchema,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        },
      );
    },

    async deleteTrackCleanVariant(trackId: string): Promise<Track> {
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/clean-variant`,
        TrackEnvelopeSchema,
        {
          method: "DELETE",
        },
      );
      return result.track;
    },

    lookupTrackCleanReleases(
      trackId: string,
      signal?: AbortSignal,
    ): Promise<ExternalCleanReleaseLookupResult> {
      return requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/clean-releases`,
        ExternalCleanReleaseLookupResultSchema,
        {
          method: "GET",
          ...(signal ? { signal } : {}),
        },
      );
    },
  };
}
