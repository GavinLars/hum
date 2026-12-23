import {
  type DeleteRecapHistoryInput,
  type DeleteRecapHistoryResult,
  DeleteRecapHistoryResultSchema,
  type ListeningRecap,
  ListeningRecapSchema,
  type PlayEvent,
  PlayEventSchema,
  RecapHistoryDateSchema,
  type RecapHistoryDaySummary,
  RecapHistoryDaySummarySchema,
  type RecapHistoryEvent,
  RecapHistoryEventSchema,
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

export interface RecapHistoryDaysResponse {
  readonly items: readonly RecapHistoryDaySummary[];
}

export const RecapHistoryDaysResponseSchema: z.ZodType<RecapHistoryDaysResponse> = z.strictObject({
  items: z.array(RecapHistoryDaySummarySchema),
});

export interface RecapHistoryEventsResponse {
  readonly day: string;
  readonly items: readonly RecapHistoryEvent[];
}

export const RecapHistoryEventsResponseSchema: z.ZodType<RecapHistoryEventsResponse> =
  z.strictObject({
    day: RecapHistoryDateSchema,
    items: z.array(RecapHistoryEventSchema),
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
  listRecapHistoryDays(
    limit?: number,
    signal?: AbortSignal,
  ): Promise<readonly RecapHistoryDaySummary[]>;
  listRecapHistoryEvents(day: string, signal?: AbortSignal): Promise<readonly RecapHistoryEvent[]>;
  /** Deletes Profile-scoped PlayEvents via `POST /api/recap/history/delete` (JSON body). */
  deleteRecapHistory(input: DeleteRecapHistoryInput): Promise<DeleteRecapHistoryResult>;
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

    async listRecapHistoryDays(
      limit?: number,
      signal?: AbortSignal,
    ): Promise<readonly RecapHistoryDaySummary[]> {
      const qs = limit !== undefined ? `?limit=${encodeURIComponent(String(limit))}` : "";
      const result = await requestJson(
        `/api/recap/history/days${qs}`,
        RecapHistoryDaysResponseSchema,
        {
          method: "GET",
          ...(signal ? { signal } : {}),
        },
      );
      return result.items;
    },

    async listRecapHistoryEvents(
      day: string,
      signal?: AbortSignal,
    ): Promise<readonly RecapHistoryEvent[]> {
      const qs = `?day=${encodeURIComponent(day)}`;
      const result = await requestJson(
        `/api/recap/history/events${qs}`,
        RecapHistoryEventsResponseSchema,
        {
          method: "GET",
          ...(signal ? { signal } : {}),
        },
      );
      return result.items;
    },

    deleteRecapHistory(input: DeleteRecapHistoryInput): Promise<DeleteRecapHistoryResult> {
      return requestJson("/api/recap/history/delete", DeleteRecapHistoryResultSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
    },
  };
}
