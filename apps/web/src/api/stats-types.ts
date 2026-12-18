import {
  type ListeningRecap,
  ListeningRecapSchema,
  type PlayEvent,
  PlayEventSchema,
  type RecapRange,
  type RecordPlayEventInput,
  type Track,
  TrackSchema,
} from "@hum/domain";
import { z } from "zod";

export interface RecordPlayEventResponse {
  readonly playEvent: PlayEvent;
  readonly track: Track;
  readonly countedAsPlay: boolean;
}

export const RecordPlayEventResponseSchema: z.ZodType<RecordPlayEventResponse> = z.strictObject({
  playEvent: PlayEventSchema,
  track: TrackSchema,
  countedAsPlay: z.boolean(),
});

export interface RecordPlayEventOptions {
  readonly keepalive?: boolean | undefined;
}

export interface GetRecapParams {
  readonly range?: RecapRange | undefined;
  readonly limit?: number | undefined;
}

export interface StatsApiClientMethods {
  recordTrackPlayEvent(
    trackId: string,
    input: RecordPlayEventInput,
    options?: RecordPlayEventOptions,
  ): Promise<RecordPlayEventResponse>;
  getListeningRecap(params?: GetRecapParams, signal?: AbortSignal): Promise<ListeningRecap>;
}

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;

export function buildGetRecapQueryString(params: GetRecapParams = {}): string {
  const search = new URLSearchParams();
  if (params.range !== undefined) {
    search.set("range", params.range);
  }
  if (params.limit !== undefined) {
    search.set("limit", String(params.limit));
  }
  const qs = search.toString();
  return qs.length > 0 ? `?${qs}` : "";
}

export function createStatsApiMethods(requestJson: RequestJsonFn): StatsApiClientMethods {
  return {
    recordTrackPlayEvent(
      trackId: string,
      input: RecordPlayEventInput,
      options: RecordPlayEventOptions = {},
    ): Promise<RecordPlayEventResponse> {
      return requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/play-events`,
        RecordPlayEventResponseSchema,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
          ...(options.keepalive ? { keepalive: true } : {}),
        },
      );
    },

    getListeningRecap(params: GetRecapParams = {}, signal?: AbortSignal): Promise<ListeningRecap> {
      const qs = buildGetRecapQueryString(params);
      return requestJson(`/api/stats/recap${qs}`, ListeningRecapSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    },
  };
}
