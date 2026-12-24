import {
  type AccountAuthStatus,
  AccountAuthStatusSchema,
  type AudioQualityTier,
  type AuthSessionResponse,
  AuthSessionResponseSchema,
  type ContentRating,
  type GenreSummary,
  type LoginInput,
  type Preference,
  type SortDirection,
  type StreamAudioVariant,
  type StreamMode,
  type StreamProfile,
  type Tag,
  TagSchema,
  type Track,
  type TrackListSortField,
  TrackListSortFieldSchema,
  TrackSchema,
  type TranscodeFormat,
  TranscodeFormatSchema,
} from "@hum/domain";
import { z } from "zod";
import {
  type AccountAndAdminApiClientMethods,
  type ChangePasswordResponse,
  type RevokeAccountSessionsResponse,
  createAccountAndAdminApiMethods,
} from "./admin-accounts-types.js";
import {
  type ArtistMediaApiClientMethods,
  type ArtistMediaOverrideFiles,
  type UpdateArtistMediaOverrideInput,
  createArtistMediaApiMethods,
} from "./artist-media-types.js";
import {
  type AlbumPageResponse,
  AlbumPageResponseSchema,
  type ArtistPageResponse,
  ArtistPageResponseSchema,
  type ArtistTopTracksResponse,
  ArtistTopTracksResponseSchema,
  GenresListResponseSchema,
  type GetArtistTopTracksParams,
  type ListAlbumsParams,
  type ListArtistsParams,
  buildArtistTopTracksQueryString,
  buildListAlbumsQueryString,
  buildListArtistsQueryString,
} from "./browse-types.js";
import { type DjApiClientMethods, createDjApiMethods } from "./dj-types.js";
import { type EqApiClientMethods, createEqApiMethods } from "./eq-types.js";
import {
  type FamilyModeApiClientMethods,
  type FamilyModeReviewParams,
  type SetTrackCleanVariantResponse,
  buildFamilyModeReviewQueryString,
  createFamilyModeApiMethods,
} from "./family-mode-types.js";
import {
  type FeedbackNotesApiClientMethods,
  type ListFeedbackNotesParams,
  createFeedbackNotesApiMethods,
} from "./feedback-notes-types.js";
import {
  type GetEditorialCollectionParams,
  type GetHomeFeedParams,
  type HomeApiClientMethods,
  buildGetEditorialCollectionQueryString,
  buildGetHomeFeedQueryString,
  createHomeApiMethods,
} from "./home-types.js";
import {
  type CreateLibraryRootInput,
  type LibraryAdminApiClientMethods,
  type UploadTrackResult,
  createLibraryAdminApiMethods,
} from "./library-admin-types.js";
import { type LyricsApiClientMethods, createLyricsApiMethods } from "./lyrics-types.js";
import {
  type MetadataCleanupApiClientMethods,
  createMetadataCleanupApiMethods,
} from "./metadata-cleanup-types.js";
import { type MetadataApiClientMethods, createMetadataApiMethods } from "./metadata-types.js";
import { type PlaylistApiClientMethods, createPlaylistApiMethods } from "./playlist-types.js";
import {
  type ProfileApiClientMethods,
  type ProfilesListResponse,
  type SelectProfileResponse,
  createProfileApiMethods,
} from "./profile-types.js";
import { type QueueApiClientMethods, createQueueApiMethods } from "./queue-types.js";
import { type RadioApiClientMethods, createRadioApiMethods } from "./radio-types.js";
import {
  type SearchApiClientMethods,
  type UniversalSearchParams,
  buildUniversalSearchQueryString,
  createSearchApiMethods,
} from "./search-types.js";
import {
  type SmartPlaylistApiClientMethods,
  createSmartPlaylistApiMethods,
} from "./smart-playlist-types.js";
import { type StatsApiClientMethods, createStatsApiMethods } from "./stats-types.js";
import {
  type TranscodeCacheApiClientMethods,
  createTranscodeCacheApiMethods,
} from "./transcode-cache-types.js";
import { type VibesApiClientMethods, createVibesApiMethods } from "./vibes-types.js";

export type { ChangePasswordResponse, RevokeAccountSessionsResponse };
export type { ArtistMediaOverrideFiles, UpdateArtistMediaOverrideInput };
export type {
  CreateListeningProfileInput,
  EstimateMissingAudioFeaturesRequestOptions,
  UpdateListeningProfileInput,
  UpsertTrackEqOverrideInput,
} from "./eq-types.js";
export {
  type FamilyModeReviewParams,
  type SetTrackCleanVariantResponse,
  buildFamilyModeReviewQueryString,
};
export type { ListFeedbackNotesParams };
export {
  type GetEditorialCollectionParams,
  type GetHomeFeedParams,
  buildGetEditorialCollectionQueryString,
  buildGetHomeFeedQueryString,
};
export type { CreateLibraryRootInput, UploadTrackResult };
export type { StartMetadataEnrichmentRequestOptions } from "./metadata-types.js";
export type {
  AddPlaylistTracksResponse,
  PlaylistDetailResponse,
} from "./playlist-types.js";
export type { ProfilesListResponse, SelectProfileResponse };
export { type UniversalSearchParams, buildUniversalSearchQueryString };
export type {
  CreateSmartPlaylistInput,
  PreviewSmartPlaylistInput,
  SmartPlaylistPreviewResponse,
  SmartPlaylistTracksResponse,
  UpdateSmartPlaylistInput,
} from "./smart-playlist-types.js";
export {
  type GetRecapParams,
  type RecapHistoryDaysResponse,
  type RecapHistoryEventsResponse,
  type RecordPlayEventOptions,
  type RecordPlayEventResponse,
  buildGetRecapQueryString,
} from "./stats-types.js";
export {
  type AlbumPageResponse,
  type ArtistPageResponse,
  type ArtistTopTracksResponse,
  type GetArtistTopTracksParams,
  type ListAlbumsParams,
  type ListArtistsParams,
  type TrackListSortField,
  TrackListSortFieldSchema,
  buildArtistTopTracksQueryString,
  buildListAlbumsQueryString,
  buildListArtistsQueryString,
};

export interface TrackPageResponse {
  readonly items: readonly Track[];
  readonly nextCursor: string | null;
  readonly totalCount: number;
}

const TrackPageResponseSchema: z.ZodType<TrackPageResponse> = z.strictObject({
  items: z.array(TrackSchema),
  nextCursor: z.string().nullable(),
  totalCount: z.int().nonnegative(),
});

export type AuthStatusResponse = AccountAuthStatus;
export type AuthLoginResponse = AuthSessionResponse;

const TrackEnvelopeSchema = z.strictObject({
  track: TrackSchema,
});

const TagsListResponseSchema = z.strictObject({
  items: z.array(TagSchema),
});

const ApiErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});

export class HumApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "HumApiError";
    this.status = status;
    this.code = code;
  }
}

export interface ListTracksParams {
  readonly q?: string | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
  readonly sortBy?: TrackListSortField | undefined;
  readonly sortDirection?: SortDirection | undefined;
  readonly preference?: Preference | undefined;
  readonly tag?: string | undefined;
  readonly genre?: string | undefined;
  readonly artist?: string | undefined;
  readonly album?: string | undefined;
  readonly libraryRootId?: string | undefined;
  readonly hideLiveRecordings?: boolean | undefined;
  readonly onlyHiddenLive?: boolean | undefined;
  readonly familyMode?: boolean | undefined;
  readonly contentRating?: ContentRating | undefined;
}

export interface TrackMetadataUpdate {
  readonly title?: string | undefined;
  readonly artist?: string | null | undefined;
  readonly album?: string | null | undefined;
  readonly albumArtist?: string | null | undefined;
  readonly discNumber?: number | null | undefined;
  readonly trackNumber?: number | null | undefined;
  readonly year?: number | null | undefined;
  readonly genres?: readonly string[] | undefined;
}

export interface StreamUrlOptions {
  readonly profile?: StreamProfile | undefined;
  readonly quality?: AudioQualityTier | undefined;
  readonly ios?: boolean | undefined;
  readonly maxBitrateKbps?: number | undefined;
  readonly format?: TranscodeFormat | undefined;
  readonly variant?: StreamAudioVariant | undefined;
  readonly mode?: StreamMode | undefined;
}

export interface ArtworkUrlOptions {
  readonly square?: boolean | undefined;
}

export type PrewarmTrackResponse =
  | {
      readonly status: "not_needed";
      readonly profile: "direct";
      readonly transcodeFormat: null;
      readonly targetBitrateKbps: null;
    }
  | {
      readonly status: "cached" | "warming";
      readonly profile: "transcoded";
      readonly transcodeFormat: TranscodeFormat;
      readonly targetBitrateKbps: number;
    };

const PrewarmTrackResponseSchema: z.ZodType<PrewarmTrackResponse> = z.discriminatedUnion(
  "profile",
  [
    z.strictObject({
      status: z.literal("not_needed"),
      profile: z.literal("direct"),
      transcodeFormat: z.null(),
      targetBitrateKbps: z.null(),
    }),
    z.strictObject({
      status: z.enum(["cached", "warming"]),
      profile: z.literal("transcoded"),
      transcodeFormat: TranscodeFormatSchema,
      targetBitrateKbps: z.int().positive(),
    }),
  ],
);

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface HumApiClient
  extends AccountAndAdminApiClientMethods,
    ArtistMediaApiClientMethods,
    DjApiClientMethods,
    EqApiClientMethods,
    FamilyModeApiClientMethods,
    FeedbackNotesApiClientMethods,
    HomeApiClientMethods,
    LibraryAdminApiClientMethods,
    LyricsApiClientMethods,
    MetadataApiClientMethods,
    MetadataCleanupApiClientMethods,
    PlaylistApiClientMethods,
    ProfileApiClientMethods,
    QueueApiClientMethods,
    RadioApiClientMethods,
    SearchApiClientMethods,
    SmartPlaylistApiClientMethods,
    StatsApiClientMethods,
    TranscodeCacheApiClientMethods,
    VibesApiClientMethods {
  getAuthStatus(signal?: AbortSignal): Promise<AuthStatusResponse>;
  login(input: LoginInput): Promise<AuthLoginResponse>;
  logout(): Promise<AuthStatusResponse>;
  listTracks(params?: ListTracksParams, signal?: AbortSignal): Promise<TrackPageResponse>;
  listAlbums(params?: ListAlbumsParams, signal?: AbortSignal): Promise<AlbumPageResponse>;
  listArtists(params?: ListArtistsParams, signal?: AbortSignal): Promise<ArtistPageResponse>;
  getArtistTopTracks(
    params: GetArtistTopTracksParams,
    signal?: AbortSignal,
  ): Promise<ArtistTopTracksResponse>;
  listGenres(signal?: AbortSignal): Promise<readonly GenreSummary[]>;
  setTrackPreference(trackId: string, preference: Preference): Promise<Track>;
  updateTrackMetadata(trackId: string, patch: TrackMetadataUpdate): Promise<Track>;
  attachTrackTag(trackId: string, tagName: string): Promise<Track>;
  detachTrackTag(trackId: string, tagName: string): Promise<Track>;
  recordTrackPlay(trackId: string): Promise<Track>;
  prewarmTrack(
    trackId: string,
    options?: StreamUrlOptions,
    signal?: AbortSignal,
  ): Promise<PrewarmTrackResponse>;
  listTags(signal?: AbortSignal): Promise<readonly Tag[]>;
  getTrackStreamUrl(trackId: string, options?: StreamUrlOptions): string;
  getArtworkUrl(artworkHash: string, options?: ArtworkUrlOptions): string;
}

async function readErrorResponse(response: Response): Promise<HumApiError> {
  try {
    const raw: unknown = await response.json();
    const parsed = ApiErrorEnvelopeSchema.safeParse(raw);
    if (parsed.success) {
      return new HumApiError(response.status, parsed.data.error.code, parsed.data.error.message);
    }
  } catch {
    // Ignore non-JSON error payloads and fall back to status text.
  }
  return new HumApiError(
    response.status,
    response.status === 401 ? "UNAUTHORIZED" : "HTTP_ERROR",
    response.statusText || `Request failed with status ${response.status}`,
  );
}

async function parseJsonResponse<T>(
  response: Response,
  schema: z.ZodType<T>,
  endpoint: string,
): Promise<T> {
  if (!response.ok) {
    throw await readErrorResponse(response);
  }
  const raw: unknown = await response.json();
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issueSummary = parsed.error.issues.map((issue) => issue.message).join("; ");
    throw new HumApiError(
      502,
      "INVALID_RESPONSE",
      `Unexpected response from ${endpoint}: ${issueSummary}`,
    );
  }
  return parsed.data;
}

export function buildListTracksQueryString(params: ListTracksParams = {}): string {
  const search = new URLSearchParams();
  if (params.q !== undefined && params.q.trim().length > 0) {
    search.set("q", params.q.trim());
  }
  if (params.limit !== undefined) {
    search.set("limit", String(params.limit));
  }
  if (params.cursor !== undefined && params.cursor.length > 0) {
    search.set("cursor", params.cursor);
  }
  if (params.sortBy !== undefined) {
    search.set("sortBy", params.sortBy);
  }
  if (params.sortDirection !== undefined) {
    search.set("sortDirection", params.sortDirection);
  }
  if (params.preference !== undefined) {
    search.set("preference", params.preference);
  }
  if (params.tag !== undefined && params.tag.trim().length > 0) {
    search.set("tag", params.tag.trim());
  }
  if (params.genre !== undefined && params.genre.trim().length > 0) {
    search.set("genre", params.genre.trim());
  }
  if (params.artist !== undefined && params.artist.trim().length > 0) {
    search.set("artist", params.artist.trim());
  }
  if (params.album !== undefined && params.album.trim().length > 0) {
    search.set("album", params.album.trim());
  }
  if (params.libraryRootId !== undefined && params.libraryRootId.trim().length > 0) {
    search.set("libraryRootId", params.libraryRootId.trim());
  }
  if (params.hideLiveRecordings !== undefined) {
    search.set("hideLiveRecordings", String(params.hideLiveRecordings));
  }
  if (params.onlyHiddenLive !== undefined) {
    search.set("onlyHiddenLive", String(params.onlyHiddenLive));
  }
  if (params.familyMode !== undefined) {
    search.set("familyMode", String(params.familyMode));
  }
  if (params.contentRating !== undefined) {
    search.set("contentRating", params.contentRating);
  }
  const query = search.toString();
  return query.length > 0 ? `?${query}` : "";
}

function buildStreamOptionsQueryString(streamOptions: StreamUrlOptions = {}): string {
  const params = new URLSearchParams();
  if (streamOptions.profile !== undefined) {
    params.set("profile", streamOptions.profile);
  }
  if (streamOptions.quality !== undefined) {
    params.set("quality", streamOptions.quality);
  }
  if (streamOptions.ios !== undefined) {
    params.set("ios", streamOptions.ios ? "1" : "0");
  }
  if (streamOptions.maxBitrateKbps !== undefined) {
    params.set("maxBitrateKbps", String(streamOptions.maxBitrateKbps));
  }
  if (streamOptions.format !== undefined) {
    params.set("format", streamOptions.format);
  }
  if (streamOptions.variant !== undefined) {
    params.set("variant", streamOptions.variant);
  }
  if (streamOptions.mode !== undefined) {
    params.set("mode", streamOptions.mode);
  }
  const qs = params.toString();
  return qs.length > 0 ? `?${qs}` : "";
}

export function createHumApiClient(
  options: {
    readonly baseUrl?: string | undefined;
    readonly fetchImpl?: FetchLike | undefined;
  } = {},
): HumApiClient {
  const baseUrl = (options.baseUrl ?? "").replace(/\/+$/, "");
  const fetchFn: FetchLike = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  async function requestJson<T>(
    path: string,
    schema: z.ZodType<T>,
    init: RequestInit = {},
  ): Promise<T> {
    const response = await fetchFn(`${baseUrl}${path}`, {
      credentials: "same-origin",
      ...init,
    });
    return parseJsonResponse(response, schema, path);
  }

  async function requestVoid(path: string, init: RequestInit): Promise<void> {
    const response = await fetchFn(`${baseUrl}${path}`, {
      credentials: "same-origin",
      ...init,
    });
    if (!response.ok) {
      throw await readErrorResponse(response);
    }
  }

  return {
    ...createAccountAndAdminApiMethods(requestJson, requestVoid),
    ...createArtistMediaApiMethods(requestJson),
    ...createDjApiMethods(requestJson),
    ...createEqApiMethods(requestJson, requestVoid),
    ...createFamilyModeApiMethods(requestJson),
    ...createFeedbackNotesApiMethods(requestJson),
    ...createHomeApiMethods(requestJson),
    ...createLibraryAdminApiMethods(requestJson, requestVoid),
    ...createLyricsApiMethods(requestJson),
    ...createMetadataApiMethods(requestJson),
    ...createMetadataCleanupApiMethods(requestJson),
    ...createPlaylistApiMethods(requestJson, requestVoid),
    ...createProfileApiMethods(requestJson, requestVoid),
    ...createQueueApiMethods(requestJson),
    ...createRadioApiMethods(requestJson),
    ...createSearchApiMethods(requestJson),
    ...createSmartPlaylistApiMethods(requestJson, requestVoid),
    ...createStatsApiMethods(requestJson),
    ...createTranscodeCacheApiMethods(requestJson),
    ...createVibesApiMethods(requestJson),
    getAuthStatus(signal?: AbortSignal): Promise<AuthStatusResponse> {
      return requestJson("/api/auth/status", AccountAuthStatusSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    },

    login(input: LoginInput): Promise<AuthLoginResponse> {
      return requestJson("/api/auth/login", AuthSessionResponseSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
    },

    logout(): Promise<AuthStatusResponse> {
      return requestJson("/api/auth/logout", AccountAuthStatusSchema, {
        method: "POST",
      });
    },

    listTracks(params: ListTracksParams = {}, signal?: AbortSignal): Promise<TrackPageResponse> {
      const qs = buildListTracksQueryString(params);
      return requestJson(`/api/tracks${qs}`, TrackPageResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    },

    listAlbums(params: ListAlbumsParams = {}, signal?: AbortSignal): Promise<AlbumPageResponse> {
      const qs = buildListAlbumsQueryString(params);
      return requestJson(`/api/albums${qs}`, AlbumPageResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    },

    listArtists(params: ListArtistsParams = {}, signal?: AbortSignal): Promise<ArtistPageResponse> {
      const qs = buildListArtistsQueryString(params);
      return requestJson(`/api/artists${qs}`, ArtistPageResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    },

    getArtistTopTracks(
      params: GetArtistTopTracksParams,
      signal?: AbortSignal,
    ): Promise<ArtistTopTracksResponse> {
      const qs = buildArtistTopTracksQueryString(params);
      return requestJson(`/api/artists/top-tracks${qs}`, ArtistTopTracksResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    },

    async listGenres(signal?: AbortSignal): Promise<readonly GenreSummary[]> {
      const result = await requestJson("/api/genres", GenresListResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
      return result.items;
    },

    async setTrackPreference(trackId: string, preference: Preference): Promise<Track> {
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/preference`,
        TrackEnvelopeSchema,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ preference }),
        },
      );
      return result.track;
    },

    async updateTrackMetadata(trackId: string, patch: TrackMetadataUpdate): Promise<Track> {
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/metadata`,
        TrackEnvelopeSchema,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        },
      );
      return result.track;
    },

    async attachTrackTag(trackId: string, tagName: string): Promise<Track> {
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/tags`,
        TrackEnvelopeSchema,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: tagName }),
        },
      );
      return result.track;
    },

    async detachTrackTag(trackId: string, tagName: string): Promise<Track> {
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/tags/${encodeURIComponent(tagName)}`,
        TrackEnvelopeSchema,
        {
          method: "DELETE",
        },
      );
      return result.track;
    },

    async recordTrackPlay(trackId: string): Promise<Track> {
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/play`,
        TrackEnvelopeSchema,
        {
          method: "POST",
        },
      );
      return result.track;
    },

    prewarmTrack(
      trackId: string,
      streamOptions: StreamUrlOptions = {},
      signal?: AbortSignal,
    ): Promise<PrewarmTrackResponse> {
      const suffix = buildStreamOptionsQueryString(streamOptions);
      return requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/prewarm${suffix}`,
        PrewarmTrackResponseSchema,
        {
          method: "POST",
          ...(signal ? { signal } : {}),
        },
      );
    },

    async listTags(signal?: AbortSignal): Promise<readonly Tag[]> {
      const result = await requestJson("/api/tags", TagsListResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
      return result.items;
    },

    getTrackStreamUrl(trackId: string, streamOptions: StreamUrlOptions = {}): string {
      const suffix = buildStreamOptionsQueryString(streamOptions);
      return `${baseUrl}/api/tracks/${encodeURIComponent(trackId)}/stream${suffix}`;
    },

    getArtworkUrl(artworkHash: string, artworkOptions?: ArtworkUrlOptions): string {
      const suffix = artworkOptions?.square ? "?square=1" : "";
      return `${baseUrl}/api/artwork/${encodeURIComponent(artworkHash)}${suffix}`;
    },
  };
}

export const defaultApiClient: HumApiClient = createHumApiClient();
