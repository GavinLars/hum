import {
  type DjFeedbackInput,
  type DjFeedbackResponse,
  DjFeedbackResponseSchema,
  type DjNextSetRequest,
  type DjNextSetResponse,
  DjNextSetResponseSchema,
} from "@hum/domain";
import type { z } from "zod";

export interface DjApiClientMethods {
  getNextDjSet(request?: DjNextSetRequest, signal?: AbortSignal): Promise<DjNextSetResponse>;
  recordDjFeedback(input: DjFeedbackInput, keepalive?: boolean): Promise<DjFeedbackResponse>;
}

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;

export function createDjApiMethods(requestJson: RequestJsonFn): DjApiClientMethods {
  return {
    getNextDjSet(request: DjNextSetRequest = {}, signal?: AbortSignal): Promise<DjNextSetResponse> {
      return requestJson("/api/dj/next-set", DjNextSetResponseSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
        ...(signal ? { signal } : {}),
      });
    },

    recordDjFeedback(input: DjFeedbackInput, keepalive = false): Promise<DjFeedbackResponse> {
      return requestJson("/api/dj/feedback", DjFeedbackResponseSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        ...(keepalive ? { keepalive: true } : {}),
      });
    },
  };
}
