import {
  type Lyrics,
  type LyricsCandidate,
  LyricsCandidateSchema,
  LyricsSchema,
  type SaveTrackLyricsInput,
} from "@hum/domain";
import { z } from "zod";

const LyricsEnvelopeSchema = z.strictObject({
  lyrics: LyricsSchema,
});

const LyricsCandidatesEnvelopeSchema = z.strictObject({
  candidates: z.array(LyricsCandidateSchema),
});

export interface LyricsApiClientMethods {
  getTrackLyrics(
    trackId: string,
    signal?: AbortSignal,
    options?: { readonly refresh?: boolean | undefined },
  ): Promise<Lyrics>;
  getTrackLyricsCandidates(
    trackId: string,
    query?: string,
    signal?: AbortSignal,
  ): Promise<readonly LyricsCandidate[]>;
  saveTrackLyrics(trackId: string, input: SaveTrackLyricsInput): Promise<Lyrics>;
}

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;

export function createLyricsApiMethods(requestJson: RequestJsonFn): LyricsApiClientMethods {
  return {
    async getTrackLyrics(
      trackId: string,
      signal?: AbortSignal,
      options?: { readonly refresh?: boolean | undefined },
    ): Promise<Lyrics> {
      const suffix = options?.refresh === true ? "?refresh=true" : "";
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/lyrics${suffix}`,
        LyricsEnvelopeSchema,
        {
          method: "GET",
          ...(signal ? { signal } : {}),
        },
      );
      return result.lyrics;
    },

    async getTrackLyricsCandidates(
      trackId: string,
      query?: string,
      signal?: AbortSignal,
    ): Promise<readonly LyricsCandidate[]> {
      const trimmed = query?.trim() ?? "";
      const suffix = trimmed.length > 0 ? `?q=${encodeURIComponent(trimmed)}` : "";
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/lyrics/candidates${suffix}`,
        LyricsCandidatesEnvelopeSchema,
        {
          method: "GET",
          ...(signal ? { signal } : {}),
        },
      );
      return result.candidates;
    },

    async saveTrackLyrics(trackId: string, input: SaveTrackLyricsInput): Promise<Lyrics> {
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/lyrics`,
        LyricsEnvelopeSchema,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(input),
        },
      );
      return result.lyrics;
    },
  };
}
