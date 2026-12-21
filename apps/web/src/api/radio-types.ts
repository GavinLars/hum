import { type RadioRequest, type RadioResponse, RadioResponseSchema } from "@hum/domain";
import type { z } from "zod";

export interface RadioApiClientMethods {
  generateRadio(request: RadioRequest, signal?: AbortSignal): Promise<RadioResponse>;
}

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;

export function createRadioApiMethods(requestJson: RequestJsonFn): RadioApiClientMethods {
  return {
    generateRadio(request: RadioRequest, signal?: AbortSignal): Promise<RadioResponse> {
      return requestJson("/api/radio", RadioResponseSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
        ...(signal ? { signal } : {}),
      });
    },
  };
}
