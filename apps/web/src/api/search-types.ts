import { type UniversalSearchResult, UniversalSearchResultSchema } from "@hum/domain";
import type { z } from "zod";

export interface UniversalSearchParams {
  readonly q: string;
  readonly limit?: number | undefined;
  readonly hideLiveRecordings?: boolean | undefined;
}

export function buildUniversalSearchQueryString(params: UniversalSearchParams): string {
  const search = new URLSearchParams();
  search.set("q", params.q.trim());
  if (params.limit !== undefined) {
    search.set("limit", String(params.limit));
  }
  if (params.hideLiveRecordings !== undefined) {
    search.set("hideLiveRecordings", String(params.hideLiveRecordings));
  }
  return `?${search.toString()}`;
}

export interface SearchApiClientMethods {
  search(params: UniversalSearchParams, signal?: AbortSignal): Promise<UniversalSearchResult>;
}

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;

export function createSearchApiMethods(requestJson: RequestJsonFn): SearchApiClientMethods {
  return {
    search(params: UniversalSearchParams, signal?: AbortSignal): Promise<UniversalSearchResult> {
      const qs = buildUniversalSearchQueryString(params);
      return requestJson(`/api/search${qs}`, UniversalSearchResultSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    },
  };
}
