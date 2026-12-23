import {
  type AutoTagVibesRequest,
  type AutoTagVibesResult,
  AutoTagVibesResultSchema,
  type AutoTagVibesStatus,
  AutoTagVibesStatusSchema,
} from "@hum/domain";
import type { z } from "zod";

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;

export interface VibesApiClientMethods {
  getAutoTagVibesStatus(signal?: AbortSignal): Promise<AutoTagVibesStatus>;
  autoTagVibes(options?: AutoTagVibesRequest): Promise<AutoTagVibesResult>;
}

export function createVibesApiMethods(requestJson: RequestJsonFn): VibesApiClientMethods {
  return {
    getAutoTagVibesStatus(signal?: AbortSignal): Promise<AutoTagVibesStatus> {
      return requestJson("/api/vibes/auto-tag/status", AutoTagVibesStatusSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    },

    autoTagVibes(options: AutoTagVibesRequest = {}): Promise<AutoTagVibesResult> {
      return requestJson("/api/vibes/auto-tag", AutoTagVibesResultSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(options),
      });
    },
  };
}
