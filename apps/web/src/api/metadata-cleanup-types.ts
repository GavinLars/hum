import {
  type ApplyMetadataCleanupInput,
  type ApplyMetadataCleanupResult,
  ApplyMetadataCleanupResultSchema,
  type MetadataCleanupBatch,
  MetadataCleanupBatchSchema,
  type MetadataCleanupPlan,
  MetadataCleanupPlanSchema,
  type UndoMetadataCleanupResult,
  UndoMetadataCleanupResultSchema,
} from "@hum/domain";
import { z } from "zod";

export const MetadataCleanupPlanEnvelopeSchema = z.strictObject({
  plan: MetadataCleanupPlanSchema,
});

export const ApplyMetadataCleanupEnvelopeSchema = z.strictObject({
  result: ApplyMetadataCleanupResultSchema,
});

export const MetadataCleanupHistoryEnvelopeSchema = z.strictObject({
  batches: z.array(MetadataCleanupBatchSchema),
});

export const UndoMetadataCleanupEnvelopeSchema = z.strictObject({
  result: UndoMetadataCleanupResultSchema,
});

export interface MetadataCleanupApiClientMethods {
  getMetadataCleanupPlan(signal?: AbortSignal): Promise<MetadataCleanupPlan>;
  applyMetadataCleanup(input: ApplyMetadataCleanupInput): Promise<ApplyMetadataCleanupResult>;
  listMetadataCleanupHistory(
    limit?: number,
    signal?: AbortSignal,
  ): Promise<readonly MetadataCleanupBatch[]>;
  undoMetadataCleanupBatch(batchId: string): Promise<UndoMetadataCleanupResult>;
}

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;

export function createMetadataCleanupApiMethods(
  requestJson: RequestJsonFn,
): MetadataCleanupApiClientMethods {
  return {
    async getMetadataCleanupPlan(signal?: AbortSignal): Promise<MetadataCleanupPlan> {
      const response = await requestJson(
        "/api/metadata-cleanup/plan",
        MetadataCleanupPlanEnvelopeSchema,
        {
          method: "GET",
          ...(signal ? { signal } : {}),
        },
      );
      return response.plan;
    },

    async applyMetadataCleanup(
      input: ApplyMetadataCleanupInput,
    ): Promise<ApplyMetadataCleanupResult> {
      const response = await requestJson(
        "/api/metadata-cleanup/apply",
        ApplyMetadataCleanupEnvelopeSchema,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        },
      );
      return response.result;
    },

    async listMetadataCleanupHistory(
      limit?: number,
      signal?: AbortSignal,
    ): Promise<readonly MetadataCleanupBatch[]> {
      const suffix = limit !== undefined ? `?limit=${encodeURIComponent(String(limit))}` : "";
      const response = await requestJson(
        `/api/metadata-cleanup/history${suffix}`,
        MetadataCleanupHistoryEnvelopeSchema,
        {
          method: "GET",
          ...(signal ? { signal } : {}),
        },
      );
      return response.batches;
    },

    async undoMetadataCleanupBatch(batchId: string): Promise<UndoMetadataCleanupResult> {
      const response = await requestJson(
        `/api/metadata-cleanup/undo/${encodeURIComponent(batchId)}`,
        UndoMetadataCleanupEnvelopeSchema,
        {
          method: "POST",
        },
      );
      return response.result;
    },
  };
}
