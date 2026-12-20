import {
  type AddPlaylistTracksResult,
  type CreatePlaylistInput,
  type PlaylistSummary,
  PlaylistSummarySchema,
  type Track,
  TrackSchema,
  type UpdatePlaylistInput,
} from "@hum/domain";
import { z } from "zod";

const PlaylistsListResponseSchema = z.strictObject({
  items: z.array(PlaylistSummarySchema),
});

const PlaylistEnvelopeSchema = z.strictObject({
  playlist: PlaylistSummarySchema,
});

export interface PlaylistDetailResponse {
  readonly playlist: PlaylistSummary;
  readonly items: readonly Track[];
  readonly totalCount: number;
}

const PlaylistDetailResponseSchema: z.ZodType<PlaylistDetailResponse> = z.strictObject({
  playlist: PlaylistSummarySchema,
  items: z.array(TrackSchema),
  totalCount: z.int().nonnegative(),
});

export interface AddPlaylistTracksResponse extends AddPlaylistTracksResult {
  readonly playlist: PlaylistSummary;
}

const AddPlaylistTracksResponseSchema: z.ZodType<AddPlaylistTracksResponse> = z.strictObject({
  addedCount: z.int().nonnegative(),
  skippedDuplicateIds: z.array(z.string().trim().min(1)),
  playlist: PlaylistSummarySchema,
});

export interface PlaylistApiClientMethods {
  listPlaylists(signal?: AbortSignal): Promise<readonly PlaylistSummary[]>;
  getPlaylist(id: string, signal?: AbortSignal): Promise<PlaylistDetailResponse>;
  createPlaylist(input: CreatePlaylistInput): Promise<PlaylistSummary>;
  updatePlaylist(id: string, patch: UpdatePlaylistInput): Promise<PlaylistSummary>;
  deletePlaylist(id: string): Promise<void>;
  addPlaylistTracks(
    playlistId: string,
    trackIds: readonly string[],
  ): Promise<AddPlaylistTracksResponse>;
  removePlaylistTrack(playlistId: string, trackId: string): Promise<PlaylistSummary>;
  reorderPlaylistTracks(
    playlistId: string,
    trackIds: readonly string[],
  ): Promise<PlaylistDetailResponse>;
  uploadPlaylistCover(playlistId: string, file: File): Promise<PlaylistSummary>;
}

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;
type RequestVoidFn = (path: string, init: RequestInit) => Promise<void>;

export function createPlaylistApiMethods(
  requestJson: RequestJsonFn,
  requestVoid: RequestVoidFn,
): PlaylistApiClientMethods {
  return {
    async listPlaylists(signal?: AbortSignal): Promise<readonly PlaylistSummary[]> {
      const result = await requestJson("/api/playlists", PlaylistsListResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
      return result.items;
    },

    getPlaylist(id: string, signal?: AbortSignal): Promise<PlaylistDetailResponse> {
      return requestJson(`/api/playlists/${encodeURIComponent(id)}`, PlaylistDetailResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    },

    async createPlaylist(input: CreatePlaylistInput): Promise<PlaylistSummary> {
      const result = await requestJson("/api/playlists", PlaylistEnvelopeSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      return result.playlist;
    },

    async updatePlaylist(id: string, patch: UpdatePlaylistInput): Promise<PlaylistSummary> {
      const result = await requestJson(
        `/api/playlists/${encodeURIComponent(id)}`,
        PlaylistEnvelopeSchema,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        },
      );
      return result.playlist;
    },

    deletePlaylist(id: string): Promise<void> {
      return requestVoid(`/api/playlists/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    },

    addPlaylistTracks(
      playlistId: string,
      trackIds: readonly string[],
    ): Promise<AddPlaylistTracksResponse> {
      return requestJson(
        `/api/playlists/${encodeURIComponent(playlistId)}/tracks`,
        AddPlaylistTracksResponseSchema,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ trackIds }),
        },
      );
    },

    async removePlaylistTrack(playlistId: string, trackId: string): Promise<PlaylistSummary> {
      const result = await requestJson(
        `/api/playlists/${encodeURIComponent(playlistId)}/tracks/${encodeURIComponent(trackId)}`,
        PlaylistEnvelopeSchema,
        {
          method: "DELETE",
        },
      );
      return result.playlist;
    },

    reorderPlaylistTracks(
      playlistId: string,
      trackIds: readonly string[],
    ): Promise<PlaylistDetailResponse> {
      return requestJson(
        `/api/playlists/${encodeURIComponent(playlistId)}/tracks/order`,
        PlaylistDetailResponseSchema,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ trackIds }),
        },
      );
    },

    async uploadPlaylistCover(playlistId: string, file: File): Promise<PlaylistSummary> {
      const formData = new FormData();
      formData.append("file", file);
      const result = await requestJson(
        `/api/playlists/${encodeURIComponent(playlistId)}/cover`,
        PlaylistEnvelopeSchema,
        {
          method: "POST",
          body: formData,
        },
      );
      return result.playlist;
    },
  };
}
