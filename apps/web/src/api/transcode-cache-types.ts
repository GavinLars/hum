import {
  type StartTranscodePrewarmInput,
  type TranscodePrewarmQuality,
  type TranscodePrewarmStatus,
  TranscodePrewarmStatusSchema,
} from "@hum/domain";
import { z } from "zod";

const TranscodePrewarmStatusEnvelopeSchema = z.strictObject({
  status: TranscodePrewarmStatusSchema,
});

export interface TranscodeCacheApiClientMethods {
  getTranscodeCacheStatus(
    quality?: TranscodePrewarmQuality,
    signal?: AbortSignal,
  ): Promise<TranscodePrewarmStatus>;
  startTranscodeCachePrewarm(input?: StartTranscodePrewarmInput): Promise<TranscodePrewarmStatus>;
  cancelTranscodeCachePrewarm(): Promise<TranscodePrewarmStatus>;
}

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;

export function createTranscodeCacheApiMethods(
  requestJson: RequestJsonFn,
): TranscodeCacheApiClientMethods {
  return {
    async getTranscodeCacheStatus(
      quality?: TranscodePrewarmQuality,
      signal?: AbortSignal,
    ): Promise<TranscodePrewarmStatus> {
      const suffix = quality !== undefined ? `?quality=${encodeURIComponent(quality)}` : "";
      const result = await requestJson(
        `/api/admin/transcode-cache/status${suffix}`,
        TranscodePrewarmStatusEnvelopeSchema,
        {
          method: "GET",
          ...(signal ? { signal } : {}),
        },
      );
      return result.status;
    },

    async startTranscodeCachePrewarm(
      input?: StartTranscodePrewarmInput,
    ): Promise<TranscodePrewarmStatus> {
      const body = input?.quality !== undefined ? { quality: input.quality } : {};
      const result = await requestJson(
        "/api/admin/transcode-cache/prewarm",
        TranscodePrewarmStatusEnvelopeSchema,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      return result.status;
    },

    async cancelTranscodeCachePrewarm(): Promise<TranscodePrewarmStatus> {
      const result = await requestJson(
        "/api/admin/transcode-cache/cancel",
        TranscodePrewarmStatusEnvelopeSchema,
        {
          method: "POST",
        },
      );
      return result.status;
    },
  };
}
