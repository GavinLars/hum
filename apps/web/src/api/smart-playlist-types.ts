import {
  type RuleGroup,
  type SmartPlaylist,
  SmartPlaylistSchema,
  type SortOrder,
  type Track,
  TrackSchema,
  type VibeId,
} from "@hum/domain";
import { z } from "zod";

const SmartPlaylistsListResponseSchema = z.strictObject({
  items: z.array(SmartPlaylistSchema),
});

const SmartPlaylistEnvelopeSchema = z.strictObject({
  smartPlaylist: SmartPlaylistSchema,
});

export interface SmartPlaylistPreviewResponse {
  readonly items: readonly Track[];
  readonly totalCount: number;
}

const SmartPlaylistPreviewResponseSchema: z.ZodType<SmartPlaylistPreviewResponse> = z.strictObject({
  items: z.array(TrackSchema),
  totalCount: z.int().nonnegative(),
});

export interface SmartPlaylistTracksResponse {
  readonly smartPlaylist: SmartPlaylist;
  readonly items: readonly Track[];
  readonly totalCount: number;
}

const SmartPlaylistTracksResponseSchema: z.ZodType<SmartPlaylistTracksResponse> = z.strictObject({
  smartPlaylist: SmartPlaylistSchema,
  items: z.array(TrackSchema),
  totalCount: z.int().nonnegative(),
});

export interface CreateSmartPlaylistInput {
  readonly name: string;
  readonly ruleGroup: RuleGroup;
  readonly sortOrder: SortOrder;
  readonly limit: number | null;
}

export interface UpdateSmartPlaylistInput {
  readonly name?: string | undefined;
  readonly ruleGroup?: RuleGroup | undefined;
  readonly sortOrder?: SortOrder | undefined;
  readonly limit?: number | null | undefined;
}

export interface PreviewSmartPlaylistInput {
  readonly ruleGroup: RuleGroup;
  readonly sortOrder: SortOrder;
  readonly limit: number | null;
  readonly includeMissing?: boolean | undefined;
  readonly vibeId?: VibeId | undefined;
}

export interface SmartPlaylistApiClientMethods {
  listSmartPlaylists(signal?: AbortSignal): Promise<readonly SmartPlaylist[]>;
  createSmartPlaylist(input: CreateSmartPlaylistInput): Promise<SmartPlaylist>;
  updateSmartPlaylist(id: string, patch: UpdateSmartPlaylistInput): Promise<SmartPlaylist>;
  deleteSmartPlaylist(id: string): Promise<void>;
  previewSmartPlaylist(
    input: PreviewSmartPlaylistInput,
    signal?: AbortSignal,
  ): Promise<SmartPlaylistPreviewResponse>;
  evaluateSmartPlaylistTracks(
    id: string,
    signal?: AbortSignal,
  ): Promise<SmartPlaylistTracksResponse>;
}

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;
type RequestVoidFn = (path: string, init: RequestInit) => Promise<void>;

export function createSmartPlaylistApiMethods(
  requestJson: RequestJsonFn,
  requestVoid: RequestVoidFn,
): SmartPlaylistApiClientMethods {
  return {
    async listSmartPlaylists(signal?: AbortSignal): Promise<readonly SmartPlaylist[]> {
      const result = await requestJson("/api/smart-playlists", SmartPlaylistsListResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
      return result.items;
    },

    async createSmartPlaylist(input: CreateSmartPlaylistInput): Promise<SmartPlaylist> {
      const result = await requestJson("/api/smart-playlists", SmartPlaylistEnvelopeSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      return result.smartPlaylist;
    },

    async updateSmartPlaylist(id: string, patch: UpdateSmartPlaylistInput): Promise<SmartPlaylist> {
      const result = await requestJson(
        `/api/smart-playlists/${encodeURIComponent(id)}`,
        SmartPlaylistEnvelopeSchema,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        },
      );
      return result.smartPlaylist;
    },

    deleteSmartPlaylist(id: string): Promise<void> {
      return requestVoid(`/api/smart-playlists/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    },

    previewSmartPlaylist(
      input: PreviewSmartPlaylistInput,
      signal?: AbortSignal,
    ): Promise<SmartPlaylistPreviewResponse> {
      return requestJson("/api/smart-playlists/preview", SmartPlaylistPreviewResponseSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        ...(signal ? { signal } : {}),
      });
    },

    evaluateSmartPlaylistTracks(
      id: string,
      signal?: AbortSignal,
    ): Promise<SmartPlaylistTracksResponse> {
      return requestJson(
        `/api/smart-playlists/${encodeURIComponent(id)}/tracks`,
        SmartPlaylistTracksResponseSchema,
        {
          method: "GET",
          ...(signal ? { signal } : {}),
        },
      );
    },
  };
}
