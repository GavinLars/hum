import { type HomeFeedResponse, HomeFeedResponseSchema } from "@hum/domain";
import type { z } from "zod";

export interface GetHomeFeedParams {
  readonly limit?: number | undefined;
  readonly hideLiveRecordings?: boolean | undefined;
  readonly familyMode?: boolean | undefined;
}

export function buildGetHomeFeedQueryString(params: GetHomeFeedParams = {}): string {
  const search = new URLSearchParams();
  if (params.limit !== undefined) {
    search.set("limit", String(params.limit));
  }
  if (params.hideLiveRecordings !== undefined) {
    search.set("hideLiveRecordings", String(params.hideLiveRecordings));
  }
  if (params.familyMode !== undefined) {
    search.set("familyMode", String(params.familyMode));
  }
  const serialized = search.toString();
  return serialized.length > 0 ? `?${serialized}` : "";
}

export interface HomeApiClientMethods {
  getHomeFeed(params?: GetHomeFeedParams, signal?: AbortSignal): Promise<HomeFeedResponse>;
}

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;

export function createHomeApiMethods(requestJson: RequestJsonFn): HomeApiClientMethods {
  return {
    getHomeFeed(params: GetHomeFeedParams = {}, signal?: AbortSignal): Promise<HomeFeedResponse> {
      const qs = buildGetHomeFeedQueryString(params);
      return requestJson(`/api/home${qs}`, HomeFeedResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    },
  };
}
