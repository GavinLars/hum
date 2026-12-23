import {
  type AudioAnalysisBatchStatus,
  AudioAnalysisBatchStatusSchema,
  type AudioFeaturesStatus,
  AudioFeaturesStatusSchema,
  type EqBands,
  type EstimateMissingAudioFeaturesResult,
  EstimateMissingAudioFeaturesResultSchema,
  type ListeningProfile,
  ListeningProfileSchema,
  type TrackAudioAnalysis,
  TrackAudioAnalysisSchema,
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

export const TrackAudioAnalysisEnvelopeSchema = z.strictObject({
  analysis: TrackAudioAnalysisSchema.nullable(),
});

export const AudioAnalysisBatchStatusEnvelopeSchema = z.strictObject({
  status: AudioAnalysisBatchStatusSchema,
});

export const AudioFeaturesStatusEnvelopeSchema = z.strictObject({
  status: AudioFeaturesStatusSchema,
});

export const EstimateMissingAudioFeaturesResultEnvelopeSchema = z.strictObject({
  result: EstimateMissingAudioFeaturesResultSchema,
});

export interface AnalyzeTrackAudioRequestOptions {
  readonly force?: boolean | undefined;
}

export interface EstimateMissingAudioFeaturesRequestOptions {
  readonly reestimateHeuristic?: boolean | undefined;
}

export interface EqApiClientMethods {
  listListeningProfiles(signal?: AbortSignal): Promise<readonly ListeningProfile[]>;
  createListeningProfile(input: CreateListeningProfileInput): Promise<ListeningProfile>;
  updateListeningProfile(id: string, patch: UpdateListeningProfileInput): Promise<ListeningProfile>;
  deleteListeningProfile(id: string): Promise<void>;
  getTrackEqOverride(trackId: string, signal?: AbortSignal): Promise<TrackEqOverride | null>;
  saveTrackEqOverride(trackId: string, input: UpsertTrackEqOverrideInput): Promise<TrackEqOverride>;
  resetTrackEqOverride(trackId: string): Promise<void>;
  getTrackAudioAnalysis(trackId: string, signal?: AbortSignal): Promise<TrackAudioAnalysis | null>;
  analyzeTrackAudio(
    trackId: string,
    options?: AnalyzeTrackAudioRequestOptions,
    signal?: AbortSignal,
  ): Promise<TrackAudioAnalysis>;
  startLibraryAudioAnalysis(): Promise<AudioAnalysisBatchStatus>;
  getLibraryAudioAnalysisStatus(signal?: AbortSignal): Promise<AudioAnalysisBatchStatus>;
  getAudioFeaturesStatus(signal?: AbortSignal): Promise<AudioFeaturesStatus>;
  estimateMissingAudioFeatures(
    options?: EstimateMissingAudioFeaturesRequestOptions,
    signal?: AbortSignal,
  ): Promise<EstimateMissingAudioFeaturesResult>;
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

    async getTrackAudioAnalysis(
      trackId: string,
      signal?: AbortSignal,
    ): Promise<TrackAudioAnalysis | null> {
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/audio-analysis`,
        TrackAudioAnalysisEnvelopeSchema,
        {
          method: "GET",
          ...(signal ? { signal } : {}),
        },
      );
      return result.analysis;
    },

    async analyzeTrackAudio(
      trackId: string,
      options?: AnalyzeTrackAudioRequestOptions,
      signal?: AbortSignal,
    ): Promise<TrackAudioAnalysis> {
      const hasBody = options?.force !== undefined;
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/audio-analysis`,
        TrackAudioAnalysisEnvelopeSchema,
        {
          method: "POST",
          ...(hasBody
            ? {
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ force: options.force }),
              }
            : {}),
          ...(signal ? { signal } : {}),
        },
      );
      if (!result.analysis) {
        throw new Error("Server returned null analysis after POST /api/tracks/:id/audio-analysis");
      }
      return result.analysis;
    },

    async startLibraryAudioAnalysis(): Promise<AudioAnalysisBatchStatus> {
      const result = await requestJson(
        "/api/eq/analyze-library",
        AudioAnalysisBatchStatusEnvelopeSchema,
        {
          method: "POST",
        },
      );
      return result.status;
    },

    async getLibraryAudioAnalysisStatus(signal?: AbortSignal): Promise<AudioAnalysisBatchStatus> {
      const result = await requestJson(
        "/api/eq/analyze-library/status",
        AudioAnalysisBatchStatusEnvelopeSchema,
        {
          method: "GET",
          ...(signal ? { signal } : {}),
        },
      );
      return result.status;
    },

    async getAudioFeaturesStatus(signal?: AbortSignal): Promise<AudioFeaturesStatus> {
      const result = await requestJson(
        "/api/audio-features/status",
        AudioFeaturesStatusEnvelopeSchema,
        {
          method: "GET",
          ...(signal ? { signal } : {}),
        },
      );
      return result.status;
    },

    async estimateMissingAudioFeatures(
      options?: EstimateMissingAudioFeaturesRequestOptions,
      signal?: AbortSignal,
    ): Promise<EstimateMissingAudioFeaturesResult> {
      const hasBody = options?.reestimateHeuristic !== undefined;
      const response = await requestJson(
        "/api/audio-features/estimate-missing",
        EstimateMissingAudioFeaturesResultEnvelopeSchema,
        {
          method: "POST",
          ...(hasBody
            ? {
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ reestimateHeuristic: options.reestimateHeuristic }),
              }
            : {}),
          ...(signal ? { signal } : {}),
        },
      );
      return response.result;
    },
  };
}
