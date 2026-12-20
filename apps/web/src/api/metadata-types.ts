import { type MetadataEnrichmentStatus, MetadataEnrichmentStatusSchema } from "@hum/domain";
import { z } from "zod";

export const MetadataEnrichmentStatusEnvelopeSchema = z.strictObject({
  status: MetadataEnrichmentStatusSchema,
});

export interface StartMetadataEnrichmentRequestOptions {
  readonly overwrite?: boolean | undefined;
  readonly retryMissed?: boolean | undefined;
}

export interface MetadataApiClientMethods {
  startMetadataEnrichment(
    options?: StartMetadataEnrichmentRequestOptions,
  ): Promise<MetadataEnrichmentStatus>;
  getMetadataEnrichmentStatus(signal?: AbortSignal): Promise<MetadataEnrichmentStatus>;
}

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;

export function createMetadataApiMethods(requestJson: RequestJsonFn): MetadataApiClientMethods {
  return {
    async startMetadataEnrichment(
      options?: StartMetadataEnrichmentRequestOptions,
    ): Promise<MetadataEnrichmentStatus> {
      const payload: { overwrite?: boolean; retryMissed?: boolean } = {};
      if (options?.overwrite !== undefined) {
        payload.overwrite = options.overwrite;
      }
      if (options?.retryMissed !== undefined) {
        payload.retryMissed = options.retryMissed;
      }
      const hasBody = Object.keys(payload).length > 0;
      const result = await requestJson(
        "/api/metadata/enrich",
        MetadataEnrichmentStatusEnvelopeSchema,
        {
          method: "POST",
          ...(hasBody
            ? {
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
              }
            : {}),
        },
      );
      return result.status;
    },

    async getMetadataEnrichmentStatus(signal?: AbortSignal): Promise<MetadataEnrichmentStatus> {
      const result = await requestJson(
        "/api/metadata/enrich/status",
        MetadataEnrichmentStatusEnvelopeSchema,
        {
          method: "GET",
          ...(signal ? { signal } : {}),
        },
      );
      return result.status;
    },
  };
}
