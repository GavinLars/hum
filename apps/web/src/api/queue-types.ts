import {
  type FlowOrderRequest,
  type FlowOrderResponse,
  FlowOrderResponseSchema,
} from "@hum/domain";
import type { z } from "zod";

export interface QueueApiClientMethods {
  computeFlowOrder(request: FlowOrderRequest, signal?: AbortSignal): Promise<FlowOrderResponse>;
}

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;

export function createQueueApiMethods(requestJson: RequestJsonFn): QueueApiClientMethods {
  return {
    computeFlowOrder(request: FlowOrderRequest, signal?: AbortSignal): Promise<FlowOrderResponse> {
      return requestJson("/api/queue/flow-order", FlowOrderResponseSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
        ...(signal ? { signal } : {}),
      });
    },
  };
}
