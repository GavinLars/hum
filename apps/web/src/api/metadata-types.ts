import { type MetadataEnrichmentStatus, MetadataEnrichmentStatusSchema } from "@hum/domain";
import { z } from "zod";

export const MetadataEnrichmentStatusEnvelopeSchema = z.strictObject({
  status: MetadataEnrichmentStatusSchema,
});

export interface StartMetadataEnrichmentRequestOptions {
  readonly overwrite?: boolean | undefined;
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
      const hasBody = options?.overwrite !== undefined;
      const result = await requestJson(
        "/api/metadata/enrich",
        MetadataEnrichmentStatusEnvelopeSchema,
        {
          method: "POST",
          ...(hasBody
            ? {
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ overwrite: options.overwrite }),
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
